import { ProjectTaskFocusSettings } from "../../models/PluginSettings";
import { ParsedTaskTree, TaskNode, TaskTreeUtils } from "../../models/TaskNode";

interface IndentStackEntry {
  indentWidth: number;
  node: TaskNode;
}

const HEADING_REGEX = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const HORIZONTAL_RULE_REGEX = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const LIST_ITEM_REGEX = /^([ \t]*)([-*+])\s+(?:\[([ xX])\]\s+)?(.*)$/;
const EMOJI_TIME_REGEX = /\[⏱\uFE0F?\s*(\d{1,3}):(\d{2}):(\d{2})\]/g;
const DATAVIEW_TIME_REGEX = /\[time::\s*([^\]]+)\]/gi;

export class MarkdownTreeParser {
  parse(content: string, settings: ProjectTaskFocusSettings): ParsedTaskTree {
    const lines = content.split(/\r?\n/);
    const normalizedTarget = this.normalizeHeadingText(settings.targetHeading);

    let headingLineIndex = -1;
    let headingLevel = 0;

    let scanStart = 0;
    if (lines.length > 0 && lines[0].trim() === "---") {
      for (let i = 1; i < lines.length; i++) {
        if (lines[i].trim() === "---") {
          scanStart = i + 1;
          break;
        }
      }
    }

    for (let i = scanStart; i < lines.length; i++) {
      const line = lines[i];
      const headingMatch = HEADING_REGEX.exec(line);
      if (headingMatch) {
        const text = this.normalizeHeadingText(headingMatch[2]);
        if (text === normalizedTarget) {
          headingLineIndex = i;
          headingLevel = headingMatch[1].length;
          break;
        }
      } else if (this.normalizeHeadingText(line) === normalizedTarget) {
        headingLineIndex = i;
        headingLevel = 0;
        break;
      }
    }

    if (headingLineIndex === -1) {
      return {
        foundHeading: false,
        headingLineIndex: -1,
        listStartLineIndex: -1,
        listEndLineIndex: -1,
        detectedIndentUnit: "  ",
        roots: [],
      };
    }

    const sectionEndIndex = this.findSectionEndIndex(lines, headingLineIndex, headingLevel);
    const roots: TaskNode[] = [];
    const stack: IndentStackEntry[] = [];

    let listStartLineIndex = -1;
    let listEndLineIndex = -1;
    let detectedIndentUnit = "";

    for (let i = headingLineIndex + 1; i < sectionEndIndex; i++) {
      const line = lines[i];
      const trimmed = line.trim();

      if (trimmed.length === 0) {
        continue;
      }

      if (HORIZONTAL_RULE_REGEX.test(line)) {
        break;
      }

      const commentParsed = this.tryParseCommentLine(line, settings.commentPrefix, stack);
      if (commentParsed !== null) {
        const currentTask = stack[stack.length - 1].node;
        currentTask.comments.push(commentParsed);
        listEndLineIndex = i + 1;
        continue;
      }

      const listMatch = LIST_ITEM_REGEX.exec(line);
      if (listMatch) {
        const rawIndent = listMatch[1];
        const bulletMarker = listMatch[2] as "-" | "*" | "+";
        const checkboxState = listMatch[3];
        const rawContent = listMatch[4];

        if (listStartLineIndex === -1) {
          listStartLineIndex = i;
        }
        listEndLineIndex = i + 1;

        if (!detectedIndentUnit && rawIndent.length > 0) {
          detectedIndentUnit = rawIndent.includes("\t") ? "\t" : rawIndent;
        }

        const indentWidth = this.computeIndentWidth(rawIndent);
        while (stack.length > 0 && stack[stack.length - 1].indentWidth >= indentWidth) {
          stack.pop();
        }

        const parent = stack.length > 0 ? stack[stack.length - 1].node : null;
        const { cleanText, parsedSeconds } = this.extractTimeMetadata(rawContent);

        const node: TaskNode = {
          id: "",
          text: cleanText,
          completed: checkboxState ? checkboxState.toLowerCase() === "x" : false,
          isCheckbox: checkboxState !== undefined,
          ownSeconds: parsedSeconds,
          totalSeconds: parsedSeconds,
          comments: [],
          children: [],
          parent,
          rawIndent,
          bulletMarker,
        };

        if (parent) {
          parent.children.push(node);
        } else {
          roots.push(node);
        }

        stack.push({ indentWidth, node });
      } else if (stack.length > 0) {
        const currentEntry = stack[stack.length - 1];
        const lineIndentWidth = this.computeIndentWidth(this.leadingWhitespace(line));
        if (lineIndentWidth > currentEntry.indentWidth) {
          currentEntry.node.comments.push(trimmed);
          listEndLineIndex = i + 1;
        } else {
          break;
        }
      }
    }

    if (listStartLineIndex === -1) {
      listStartLineIndex = headingLineIndex + 1;
      listEndLineIndex = headingLineIndex + 1;
    }

    TaskTreeUtils.assignIds(roots);
    this.reconcileHierarchyTimes(roots);

    return {
      foundHeading: true,
      headingLineIndex,
      listStartLineIndex,
      listEndLineIndex,
      detectedIndentUnit: detectedIndentUnit || "  ",
      roots,
    };
  }

  /**
   * Reconciles parsed Markdown time tags (which represent rolled-up totalSeconds)
   * with children sums so ownSeconds is derived without double-counting, and every
   * parent's totalSeconds is guaranteed to be at least the sum of its children.
   */
  private reconcileHierarchyTimes(roots: TaskNode[]): void {
    const walk = (node: TaskNode): number => {
      let childrenSum = 0;
      for (const child of node.children) {
        childrenSum += walk(child);
      }

      const parsedTotal = node.totalSeconds;
      if (node.children.length === 0) {
        node.ownSeconds = parsedTotal;
        node.totalSeconds = parsedTotal;
      } else if (parsedTotal >= childrenSum) {
        node.ownSeconds = parsedTotal - childrenSum;
        node.totalSeconds = parsedTotal;
      } else {
        node.ownSeconds = 0;
        node.totalSeconds = childrenSum;
      }
      return node.totalSeconds;
    };

    for (const root of roots) {
      walk(root);
    }
  }

  private normalizeHeadingText(raw: string): string {
    return raw
      .replace(/^#{1,6}\s+/, "")
      .replace(/\uFE0F/g, "")
      .trim();
  }

  private findSectionEndIndex(
    lines: string[],
    headingLineIndex: number,
    headingLevel: number
  ): number {
    let seenListItem = false;

    for (let i = headingLineIndex + 1; i < lines.length; i++) {
      const line = lines[i];

      if (HORIZONTAL_RULE_REGEX.test(line)) {
        return i;
      }

      const headingMatch = HEADING_REGEX.exec(line);
      if (headingMatch) {
        const nextLevel = headingMatch[1].length;
        if (headingLevel === 0 || nextLevel <= headingLevel) {
          return i;
        }
      }

      if (LIST_ITEM_REGEX.test(line)) {
        seenListItem = true;
      } else if (seenListItem) {
        const trimmed = line.trim();
        if (trimmed.length > 0 && this.leadingWhitespace(line).length === 0) {
          return i;
        }
      }
    }

    return lines.length;
  }

  private tryParseCommentLine(
    line: string,
    commentPrefix: string,
    stack: IndentStackEntry[]
  ): string | null {
    if (stack.length === 0) {
      return null;
    }
    const currentEntry = stack[stack.length - 1];
    const leading = this.leadingWhitespace(line);
    const indentWidth = this.computeIndentWidth(leading);

    if (indentWidth <= currentEntry.indentWidth) {
      return null;
    }

    const rest = line.slice(leading.length);
    const normalizedPrefix = commentPrefix.trimEnd();

    if (normalizedPrefix.length > 0 && rest.startsWith(normalizedPrefix)) {
      return rest.slice(normalizedPrefix.length).trim();
    }

    if (rest.startsWith(">")) {
      return rest.slice(1).trim();
    }

    return null;
  }

  private extractTimeMetadata(rawText: string): { cleanText: string; parsedSeconds: number } {
    let totalSeconds = 0;
    let workingText = rawText;

    workingText = workingText.replace(
      EMOJI_TIME_REGEX,
      (_match, h: string, m: string, s: string) => {
        totalSeconds += parseInt(h, 10) * 3600 + parseInt(m, 10) * 60 + parseInt(s, 10);
        return "";
      }
    );

    workingText = workingText.replace(DATAVIEW_TIME_REGEX, (_match, expr: string) => {
      totalSeconds += this.parseDurationExpression(expr);
      return "";
    });

    const cleanText = workingText.replace(/\s{2,}/g, " ").trim();
    return { cleanText, parsedSeconds: totalSeconds };
  }

  private parseDurationExpression(expr: string): number {
    const trimmed = expr.trim();
    const hmsMatch = /^(\d{1,3}):(\d{2}):(\d{2})$/.exec(trimmed);
    if (hmsMatch) {
      return (
        parseInt(hmsMatch[1], 10) * 3600 +
        parseInt(hmsMatch[2], 10) * 60 +
        parseInt(hmsMatch[3], 10)
      );
    }

    let seconds = 0;
    const hMatch = /(\d+)\s*h/i.exec(trimmed);
    const mMatch = /(\d+)\s*m/i.exec(trimmed);
    const sMatch = /(\d+)\s*s/i.exec(trimmed);

    if (hMatch) seconds += parseInt(hMatch[1], 10) * 3600;
    if (mMatch) seconds += parseInt(mMatch[1], 10) * 60;
    if (sMatch) seconds += parseInt(sMatch[1], 10);

    return seconds;
  }

  private leadingWhitespace(line: string): string {
    const match = /^([ \t]*)/.exec(line);
    return match ? match[1] : "";
  }

  private computeIndentWidth(indent: string): number {
    let width = 0;
    for (const ch of indent) {
      width += ch === "\t" ? 4 : 1;
    }
    return width;
  }
}
