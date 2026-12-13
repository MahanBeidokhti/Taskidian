export interface TaskNode {
  id: string;
  text: string;
  completed: boolean;
  isCheckbox: boolean;
  ownSeconds: number;
  totalSeconds: number;
  comments: string[];
  children: TaskNode[];
  parent: TaskNode | null;
  rawIndent: string;
  bulletMarker: "-" | "*" | "+";
}

export interface ParsedTaskTree {
  foundHeading: boolean;
  headingLineIndex: number;
  listStartLineIndex: number;
  listEndLineIndex: number;
  detectedIndentUnit: string;
  roots: TaskNode[];
}

export class TaskTreeUtils {
  static findById(roots: TaskNode[], id: string): TaskNode | null {
    for (const root of roots) {
      if (root.id === id) {
        return root;
      }
      const found = TaskTreeUtils.findById(root.children, id);
      if (found) {
        return found;
      }
    }
    return null;
  }

  static findByTextPath(roots: TaskNode[], textPath: string[]): TaskNode | null {
    if (textPath.length === 0) {
      return null;
    }
    let currentList = roots;
    let matched: TaskNode | null = null;
    for (const segment of textPath) {
      const candidate = currentList.find((node) => node.text === segment);
      if (!candidate) {
        return null;
      }
      matched = candidate;
      currentList = candidate.children;
    }
    return matched;
  }

  static getAncestors(node: TaskNode): TaskNode[] {
    const ancestors: TaskNode[] = [];
    let current: TaskNode | null = node.parent;
    while (current !== null) {
      ancestors.unshift(current);
      current = current.parent;
    }
    return ancestors;
  }

  static getTextPath(node: TaskNode): string[] {
    const path = TaskTreeUtils.getAncestors(node).map((n) => n.text);
    path.push(node.text);
    return path;
  }

  static getSiblings(node: TaskNode, roots: TaskNode[]): TaskNode[] {
    return node.parent ? node.parent.children : roots;
  }

  static countDescendants(node: TaskNode): { total: number; completed: number } {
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

  static flatten(roots: TaskNode[]): TaskNode[] {
    const result: TaskNode[] = [];
    const walk = (nodes: TaskNode[]): void => {
      for (const node of nodes) {
        result.push(node);
        walk(node.children);
      }
    };
    walk(roots);
    return result;
  }

  static assignIds(roots: TaskNode[], prefix = "task"): void {
    roots.forEach((node, index) => {
      node.id = `${prefix}-${index}`;
      TaskTreeUtils.assignIds(node.children, node.id);
    });
  }

  static formatDurationHMS(totalSeconds: number): string {
    const clamped = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(clamped / 3600);
    const minutes = Math.floor((clamped % 3600) / 60);
    const seconds = clamped % 60;
    const pad = (n: number): string => n.toString().padStart(2, "0");
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }

  static formatDurationCompact(totalSeconds: number): string {
    const clamped = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(clamped / 3600);
    const minutes = Math.floor((clamped % 3600) / 60);
    const seconds = clamped % 60;
    const parts: string[] = [];
    if (hours > 0) parts.push(`${hours}h`);
    if (minutes > 0) parts.push(`${minutes}m`);
    if (seconds > 0 || parts.length === 0) parts.push(`${seconds}s`);
    return parts.join(" ");
  }
}
