import { ProjectTaskFocusSettings } from "../../models/PluginSettings";
import { ParsedTaskTree, TaskNode, TaskTreeUtils } from "../../models/TaskNode";

export class MarkdownTreeWriter {
  serializeTree(
    roots: TaskNode[],
    indentUnit: string,
    settings: ProjectTaskFocusSettings
  ): string[] {
    this.ensureRollups(roots);
    const lines: string[] = [];

    const writeNode = (node: TaskNode, parentIndent: string, isRoot: boolean): void => {
      const indent = node.rawIndent || (isRoot ? "" : `${parentIndent}${indentUnit}`);
      const checkboxPart = node.isCheckbox ? (node.completed ? "[x] " : "[ ] ") : "";
      const timePart =
        node.totalSeconds > 0 ? ` ${this.formatTimeTag(node.totalSeconds, settings)}` : "";

      lines.push(`${indent}${node.bulletMarker} ${checkboxPart}${node.text}${timePart}`);

      const childIndent = `${indent}${indentUnit}`;
      for (const comment of node.comments) {
        const prefix = settings.commentPrefix;
        lines.push(`${childIndent}${prefix}${comment}`);
      }

      for (const child of node.children) {
        writeNode(child, indent, false);
      }
    };

    for (const root of roots) {
      writeNode(root, "", true);
    }

    return lines;
  }

  applyTreeToContent(
    originalContent: string,
    parsed: ParsedTaskTree,
    updatedRoots: TaskNode[],
    settings: ProjectTaskFocusSettings
  ): string {
    if (!parsed.foundHeading) {
      throw new Error(`Target heading "${settings.targetHeading}" not found.`);
    }

    const lineEnding = originalContent.includes("\r\n") ? "\r\n" : "\n";
    const lines = originalContent.split(/\r?\n/);

    const serializedLines = this.serializeTree(
      updatedRoots,
      parsed.detectedIndentUnit,
      settings
    );

    const before = lines.slice(0, parsed.listStartLineIndex);
    const after = lines.slice(parsed.listEndLineIndex);

    return [...before, ...serializedLines, ...after].join(lineEnding);
  }

  private ensureRollups(roots: TaskNode[]): void {
    const compute = (node: TaskNode): number => {
      let childrenTotal = 0;
      for (const child of node.children) {
        childrenTotal += compute(child);
      }
      node.totalSeconds = node.ownSeconds + childrenTotal;
      return node.totalSeconds;
    };

    for (const root of roots) {
      compute(root);
    }
  }

  private formatTimeTag(seconds: number, settings: ProjectTaskFocusSettings): string {
    if (settings.timeFormat === "dataview") {
      return `[time:: ${TaskTreeUtils.formatDurationCompact(seconds)}]`;
    }
    return `[⏱️ ${TaskTreeUtils.formatDurationHMS(seconds)}]`;
  }
}
