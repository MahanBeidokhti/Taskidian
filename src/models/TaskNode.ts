export type BulletMarker = "-" | "*" | "+";

export interface TaskComment {
  /** Raw text content of the comment with the configured prefix stripped. */
  text: string;
  /** Original 0-based line index in the file (-1 for newly created comments). */
  lineIndex: number;
  /** Original indentation string before the comment prefix. */
  rawIndent: string;
}

export interface TaskNode {
  /** Deterministic structural ID (e.g. "0/2/1") stable across tree operations. */
  id: string;
  /** Display title with inline time metadata stripped (tags preserved). */
  title: string;
  /** Whether the line uses a Markdown checkbox (- [ ] / - [x]) vs a plain bullet. */
  isCheckbox: boolean;
  /** Completion status (always false for plain bullets unless toggled to checkbox). */
  completed: boolean;
  /** Bullet character used in Markdown (-, *, +). */
  bullet: BulletMarker;
  /** Visual indentation depth in columns (tabs expanded to 4 spaces). */
  indentColumns: number;
  /** Original indentation string from source Markdown. */
  rawIndent: string;
  /** Original 0-based line index in the source file (-1 if newly added). */
  lineIndex: number;
  /** Inline hashtags extracted from the title (e.g. ["#academicPentestGPTReview"]). */
  tags: string[];
  /** Nested comment lines belonging to this task. */
  comments: TaskComment[];
  /** Raw total seconds parsed from Markdown before bottom-up reconciliation. */
  parsedTotalSeconds: number;
  /** Time logged directly on this task (excluding children). */
  ownSeconds: number;
  /** Rolled-up total seconds: ownSeconds + sum(children.totalSeconds). */
  totalSeconds: number;
  /** Child subtasks. */
  children: TaskNode[];
  /** Parent task ID, or null for root tasks. */
  parentId: string | null;
}

export interface ParsedTaskTree {
  /** Root-level tasks under the target heading. */
  roots: TaskNode[];
  /** Whether the target heading was found in the file. */
  headingFound: boolean;
  /** 0-based line index of the matched target heading (-1 if not found). */
  headingLineIndex: number;
  /**
   * Inclusive 0-based start line index of the parsed task list range.
   * When heading is found with no tasks yet, equals listEndLineIndex (insertion point).
   */
  listStartLineIndex: number;
  /**
   * Exclusive 0-based end line index of the parsed task list range.
   * Lines outside [listStartLineIndex, listEndLineIndex) are preserved byte-for-byte.
   */
  listEndLineIndex: number;
  /** True if any parent's parsedTotalSeconds was smaller than sum(children.totalSeconds) and auto-healed. */
  wasAutoHealed: boolean;
  /** Detected indentation unit for serializing new/edited lines (e.g. "\t" or "  "). */
  indentUnit: string;
  /** Detected line ending ("\r\n" or "\n"). */
  eol: "\r\n" | "\n";
}

export interface DescendantStats {
  total: number;
  completed: number;
}

/**
 * Formats seconds into HH:MM:SS (supports >99 hours cleanly).
 */
export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const hh = String(hours).padStart(2, "0");
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

/**
 * Formats seconds into a compact human-readable label (e.g. "1h 24m", "12m 30s", "45s").
 */
export function formatCompactDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  if (safe === 0) return "0s";
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  if (minutes > 0) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  return `${seconds}s`;
}

/**
 * Bottom-up roll-up invariant:
 * totalSeconds = ownSeconds + sum(children.totalSeconds)
 */
export function recalculateTreeTotals(roots: TaskNode[]): void {
  const visit = (node: TaskNode): number => {
    let childrenSum = 0;
    for (const child of node.children) {
      childrenSum += visit(child);
    }
    node.ownSeconds = Math.max(0, Math.floor(node.ownSeconds));
    node.totalSeconds = node.ownSeconds + childrenSum;
    return node.totalSeconds;
  };
  for (const root of roots) {
    visit(root);
  }
}

/**
 * Reassigns deterministic structural IDs ("0", "0/1", "0/1/0") and parentId pointers.
 */
export function assignStructuralIds(roots: TaskNode[]): void {
  const walk = (nodes: TaskNode[], parentId: string | null): void => {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      node.parentId = parentId;
      node.id = parentId === null ? String(i) : `${parentId}/${i}`;
      walk(node.children, node.id);
    }
  };
  walk(roots, null);
}

/**
 * Finds a node by its structural ID.
 */
export function findNodeById(roots: TaskNode[], id: string): TaskNode | null {
  for (const root of roots) {
    if (root.id === id) return root;
    const found = findNodeById(root.children, id);
    if (found) return found;
  }
  return null;
}

/**
 * Returns the ancestor chain from root down to the direct parent of the target node (excluding target).
 */
export function getAncestorChain(roots: TaskNode[], targetId: string): TaskNode[] {
  const path: TaskNode[] = [];
  const search = (nodes: TaskNode[]): boolean => {
    for (const node of nodes) {
      if (node.id === targetId) {
        return true;
      }
      path.push(node);
      if (search(node.children)) {
        return true;
      }
      path.pop();
    }
    return false;
  };
  search(roots);
  return path;
}

/**
 * Returns the sibling array containing targetId, plus the index of targetId within it.
 */
export function getSiblingsOf(
  roots: TaskNode[],
  targetId: string
): { siblings: TaskNode[]; index: number } | null {
  const directIdx = roots.findIndex((n) => n.id === targetId);
  if (directIdx !== -1) {
    return { siblings: roots, index: directIdx };
  }
  for (const root of roots) {
    const found = getSiblingsOf(root.children, targetId);
    if (found) return found;
  }
  return null;
}

/**
 * Flattens all tasks in pre-order depth-first sequence along with their depth and breadcrumb path.
 */
export interface FlattenedTask {
  node: TaskNode;
  depth: number;
  breadcrumb: string[];
}

export function flattenTree(roots: TaskNode[]): FlattenedTask[] {
  const result: FlattenedTask[] = [];
  const walk = (nodes: TaskNode[], depth: number, trail: string[]): void => {
    for (const node of nodes) {
      result.push({ node, depth, breadcrumb: [...trail] });
      walk(node.children, depth + 1, [...trail, node.title]);
    }
  };
  walk(roots, 0, []);
  return result;
}

/**
 * Computes descendant counts (excluding the node itself).
 */
export function getDescendantStats(node: TaskNode): DescendantStats {
  let total = 0;
  let completed = 0;
  const walk = (children: TaskNode[]): void => {
    for (const child of children) {
      total += 1;
      if (child.completed) completed += 1;
      walk(child.children);
    }
  };
  walk(node.children);
  return { total, completed };
}
