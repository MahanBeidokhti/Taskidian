import {
  ParsedTaskTree,
  TaskNode,
  formatDuration,
  recalculateTreeTotals,
} from "../../models/TaskNode";

export interface WriteOptions {
  commentPrefix: string;
  indentUnit: string;
}

export class MarkdownTreeWriter {
  /**
   * Serializes a task tree into Markdown lines.
   * Guarantees every line writes its rolled-up totalSeconds via [⏱️ HH:MM:SS].
   */
  public serialize(roots: TaskNode[], options: WriteOptions): string[] {
    recalculateTreeTotals(roots);

    const lines: string[] = [];
    const indentUnit = options.indentUnit || "  ";
    const commentPrefix = options.commentPrefix.endsWith(" ")
      ? options.commentPrefix
      : `${options.commentPrefix} `;

    const emitNode = (node: TaskNode, depth: number): void => {
      const indent = indentUnit.repeat(depth);
      const checkboxPart = node.isCheckbox
        ? node.completed
          ? "[x] "
          : "[ ] "
        : "";
      const timePart =
        node.totalSeconds > 0 ? ` [⏱️ ${formatDuration(node.totalSeconds)}]` : "";

      lines.push(`${indent}${node.bullet} ${checkboxPart}${node.title}${timePart}`);

      const commentIndent = indentUnit.repeat(depth + 1);
      for (const comment of node.comments) {
        const trimmed = comment.text.trim();
        if (trimmed.length > 0) {
          lines.push(`${commentIndent}${commentPrefix}${trimmed}`);
        }
      }

      for (const child of node.children) {
        emitNode(child, depth + 1);
      }
    };

    for (const root of roots) {
      emitNode(root, 0);
    }

    return lines;
  }

  /**
   * Atomically replaces ONLY [listStartLineIndex, listEndLineIndex) inside originalContent,
   * preserving all surrounding content and line endings byte-for-byte.
   */
  public spliceIntoContent(
    originalContent: string,
    parsed: ParsedTaskTree,
    options: Pick<WriteOptions, "commentPrefix">
  ): string {
    if (!parsed.headingFound || parsed.listStartLineIndex < 0) {
      return originalContent;
    }

    const lines = originalContent.split(/\r?\n/);
    const serialized = this.serialize(parsed.roots, {
      commentPrefix: options.commentPrefix,
      indentUnit: parsed.indentUnit,
    });

    const before = lines.slice(0, parsed.listStartLineIndex);
    const after = lines.slice(parsed.listEndLineIndex);
    const combined = [...before, ...serialized, ...after];

    return combined.join(parsed.eol);
  }
}
