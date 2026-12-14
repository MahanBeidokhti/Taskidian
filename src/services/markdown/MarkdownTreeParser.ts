import {
  BulletMarker,
  ParsedTaskTree,
  TaskNode,
  assignStructuralIds,
} from "../../models/TaskNode";

export interface ParseOptions {
  targetHeading: string;
  commentPrefix: string;
}

const FRONTMATTER_OPEN_RE = /^\uFEFF?---\s*$/;
const FRONTMATTER_CLOSE_RE = /^(?:---|\.\.\.)\s*$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
const HORIZONTAL_RULE_RE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const ATX_HEADING_RE = /^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const LIST_ITEM_RE = /^([ \t]*)([-*+])\s+(?:\[([ xX])\]\s+)?(.*)$/;
const EMOJI_TIME_RE = /\[⏱️?\s*(\d{1,4}):(\d{2}):(\d{2})\]/g;
const DATAVIEW_TIME_RE = /\[time::\s*([^\]]+)\]/gi;
const INLINE_TAG_RE = /(?:^|\s)(#[\p{L}\p{N}_\-/]+)/gu;

const TAB_WIDTH = 4;

export class MarkdownTreeParser {
  public parse(content: string, options: ParseOptions): ParsedTaskTree {
    const eol: "\r\n" | "\n" = content.includes("\r\n") ? "\r\n" : "\n";
    const lines = content.split(/\r?\n/);

    // 1. Skip YAML frontmatter strictly at the top of the file.
    let scanStart = 0;
    if (lines.length > 0 && FRONTMATTER_OPEN_RE.test(lines[0])) {
      for (let i = 1; i < lines.length; i++) {
        if (FRONTMATTER_CLOSE_RE.test(lines[i])) {
          scanStart = i + 1;
          break;
        }
      }
    }

    // 2. Locate target heading (plain text or Markdown # heading), skipping fenced code blocks.
    const normalizedTarget = this.normalizeTargetHeading(options.targetHeading);
    let headingLineIndex = -1;
    let headingLevel = 0;
    let inFence = false;
    let fenceMarkerChar = "";
    let fenceMarkerLen = 0;

    for (let i = scanStart; i < lines.length; i++) {
      const line = lines[i];
      const fenceMatch = FENCE_RE.exec(line);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!inFence) {
          inFence = true;
          fenceMarkerChar = marker[0];
          fenceMarkerLen = marker.length;
        } else if (marker[0] === fenceMarkerChar && marker.length >= fenceMarkerLen) {
          inFence = false;
          fenceMarkerChar = "";
          fenceMarkerLen = 0;
        }
        continue;
      }
      if (inFence) continue;

      const atxMatch = ATX_HEADING_RE.exec(line);
      if (atxMatch) {
        const text = (atxMatch[2] ?? "").trim();
        if (text === normalizedTarget) {
          headingLineIndex = i;
          headingLevel = atxMatch[1].length;
          break;
        }
        continue;
      }

      if (line.trim() === normalizedTarget) {
        headingLineIndex = i;
        headingLevel = 0;
        break;
      }
    }

    if (headingLineIndex === -1) {
      return {
        roots: [],
        headingFound: false,
        headingLineIndex: -1,
        listStartLineIndex: -1,
        listEndLineIndex: -1,
        wasAutoHealed: false,
        indentUnit: "  ",
        eol,
      };
    }

    // 3. Parse nested Markdown list strictly within section boundaries.
    const roots: TaskNode[] = [];
    const stack: TaskNode[] = [];
    let lastTask: TaskNode | null = null;
    let listStarted = false;
    let listStartLineIndex = headingLineIndex + 1;
    let lastIncludedLineIndex = headingLineIndex;
    const detectedIndentUnit = { value: "" };
    const commentPrefixTrimmed = (options.commentPrefix || "> ").trim();

    for (let i = headingLineIndex + 1; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();

      // Blank lines: permitted between heading & list, or between list items,
      // but never extend listEndLineIndex past trailing blank lines before a boundary.
      if (trimmed.length === 0) {
        continue;
      }

      // Check horizontal rules FIRST so '---' or '***' is never mistaken for a bullet.
      if (HORIZONTAL_RULE_RE.test(line)) {
        break;
      }

      // Check ATX headings: stop at next heading of same/higher level (or any heading once list started).
      const headingMatch = ATX_HEADING_RE.exec(line);
      if (headingMatch) {
        const level = headingMatch[1].length;
        if (listStarted || headingLevel === 0 || level <= headingLevel) {
          break;
        }
        // Even a deeper subheading before the list starts is a non-list boundary.
        break;
      }

      // Check list item line.
      const listMatch = LIST_ITEM_RE.exec(line);
      if (listMatch) {
        const rawIndent = listMatch[1];
        const bullet = listMatch[2] as BulletMarker;
        const checkboxState = listMatch[3];
        const rawBody = listMatch[4];
        const indentColumns = this.measureIndentColumns(rawIndent);

        if (!listStarted) {
          listStarted = true;
          listStartLineIndex = i;
        }

        if (detectedIndentUnit.value === "" && rawIndent.length > 0) {
          detectedIndentUnit.value = rawIndent.includes("\t") ? "\t" : rawIndent;
        }

        const { cleanTitle, parsedSeconds, tags } = this.parseInlineMetadata(rawBody);
        const node: TaskNode = {
          id: "",
          title: cleanTitle,
          isCheckbox: checkboxState !== undefined,
          completed: checkboxState === "x" || checkboxState === "X",
          bullet,
          indentColumns,
          rawIndent,
          lineIndex: i,
          tags,
          comments: [],
          parsedTotalSeconds: parsedSeconds,
          ownSeconds: 0,
          totalSeconds: 0,
          children: [],
          parentId: null,
        };

        while (stack.length > 0 && stack[stack.length - 1].indentColumns >= indentColumns) {
          stack.pop();
        }

        if (stack.length === 0) {
          roots.push(node);
        } else {
          stack[stack.length - 1].children.push(node);
        }
        stack.push(node);
        lastTask = node;
        lastIncludedLineIndex = i;
        continue;
      }

      // If list has not started yet, any non-blank non-list line terminates scanning.
      if (!listStarted) {
        break;
      }

      // Indented nested comment belonging to the preceding task.
      const rawIndentMatch = /^([ \t]*)/.exec(line);
      const rawIndent = rawIndentMatch ? rawIndentMatch[1] : "";
      const indentColumns = this.measureIndentColumns(rawIndent);

      if (
        lastTask !== null &&
        indentColumns > 0 &&
        commentPrefixTrimmed.length > 0 &&
        trimmed.startsWith(commentPrefixTrimmed)
      ) {
        const commentText = trimmed.slice(commentPrefixTrimmed.length).trim();
        lastTask.comments.push({
          text: commentText,
          lineIndex: i,
          rawIndent,
        });
        lastIncludedLineIndex = i;
        continue;
      }

      // Any unindented non-list line (or unrecognized non-list line) terminates parsing immediately.
      break;
    }

    const finalStart = listStarted ? listStartLineIndex : headingLineIndex + 1;
    const finalEnd = listStarted ? lastIncludedLineIndex + 1 : headingLineIndex + 1;

    assignStructuralIds(roots);
    const wasAutoHealed = this.reconcileTimesBottomUp(roots);

    return {
      roots,
      headingFound: true,
      headingLineIndex,
      listStartLineIndex: finalStart,
      listEndLineIndex: finalEnd,
      wasAutoHealed,
      indentUnit: detectedIndentUnit.value || "  ",
      eol,
    };
  }

  private normalizeTargetHeading(rawHeading: string): string {
    return rawHeading.trim().replace(/^#{1,6}\s+/, "").trim();
  }

  private measureIndentColumns(rawIndent: string): number {
    let cols = 0;
    for (let i = 0; i < rawIndent.length; i++) {
      cols += rawIndent[i] === "\t" ? TAB_WIDTH : 1;
    }
    return cols;
  }

  private parseInlineMetadata(rawBody: string): {
    cleanTitle: string;
    parsedSeconds: number;
    tags: string[];
  } {
    let parsedSeconds = 0;
    let foundEmojiTime = false;

    let working = rawBody.replace(
      EMOJI_TIME_RE,
      (_match: string, hh: string, mm: string, ss: string) => {
        foundEmojiTime = true;
        parsedSeconds =
          parseInt(hh, 10) * 3600 + parseInt(mm, 10) * 60 + parseInt(ss, 10);
        return "";
      }
    );

    working = working.replace(DATAVIEW_TIME_RE, (_match: string, value: string) => {
      if (!foundEmojiTime) {
        parsedSeconds = this.parseDataviewTimeValue(value);
      }
      return "";
    });

    const cleanTitle = working.replace(/\s{2,}/g, " ").trim();

    const tags: string[] = [];
    const seen = new Set<string>();
    INLINE_TAG_RE.lastIndex = 0;
    let tagMatch = INLINE_TAG_RE.exec(cleanTitle);
    while (tagMatch !== null) {
      const tag = tagMatch[1];
      if (!seen.has(tag)) {
        seen.add(tag);
        tags.push(tag);
      }
      tagMatch = INLINE_TAG_RE.exec(cleanTitle);
    }

    return { cleanTitle, parsedSeconds, tags };
  }

  private parseDataviewTimeValue(raw: string): number {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed.length === 0) return 0;

    // HH:MM:SS or MM:SS
    const colonMatch = /^(\d{1,4}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
    if (colonMatch) {
      if (colonMatch[3] !== undefined) {
        return (
          parseInt(colonMatch[1], 10) * 3600 +
          parseInt(colonMatch[2], 10) * 60 +
          parseInt(colonMatch[3], 10)
        );
      }
      return parseInt(colonMatch[1], 10) * 60 + parseInt(colonMatch[2], 10);
    }

    // Compound durations: "1h 30m 15s", "45m", "1.5h", "90s"
    let total = 0;
    let matchedAny = false;
    const unitRe = /(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds)\b/g;
    let m = unitRe.exec(trimmed);
    while (m !== null) {
      matchedAny = true;
      const amount = parseFloat(m[1]);
      const unit = m[2][0];
      if (unit === "h") total += Math.round(amount * 3600);
      else if (unit === "m") total += Math.round(amount * 60);
      else if (unit === "s") total += Math.round(amount);
      m = unitRe.exec(trimmed);
    }
    if (matchedAny) {
      return Math.max(0, total);
    }

    // Bare number defaults to minutes (e.g. [time:: 25])
    const bareNumber = parseFloat(trimmed);
    if (!Number.isNaN(bareNumber) && bareNumber >= 0) {
      return Math.round(bareNumber * 60);
    }

    return 0;
  }

  /**
   * Bottom-up Parse Rule:
   * ownSeconds = max(0, parsedTotal - sum(children.totalSeconds))
   * totalSeconds = ownSeconds + sum(children.totalSeconds)
   * If parsedTotal < sum(children.totalSeconds), auto-heals parent totalSeconds to childrenSum.
   */
  private reconcileTimesBottomUp(roots: TaskNode[]): boolean {
    let wasAutoHealed = false;

    const visit = (node: TaskNode): number => {
      let childrenSum = 0;
      for (const child of node.children) {
        childrenSum += visit(child);
      }

      if (node.parsedTotalSeconds < childrenSum) {
        wasAutoHealed = true;
      }

      node.ownSeconds = Math.max(0, node.parsedTotalSeconds - childrenSum);
      node.totalSeconds = node.ownSeconds + childrenSum;
      return node.totalSeconds;
    };

    for (const root of roots) {
      visit(root);
    }
    return wasAutoHealed;
  }
}
