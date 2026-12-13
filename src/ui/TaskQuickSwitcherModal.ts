import { App, FuzzySuggestModal } from "obsidian";
import { TaskNode, TaskTreeUtils } from "../models/TaskNode";

export class TaskQuickSwitcherModal extends FuzzySuggestModal<TaskNode> {
  private readonly tasks: TaskNode[];
  private readonly onSelect: (task: TaskNode) => void;

  constructor(app: App, roots: TaskNode[], onSelect: (task: TaskNode) => void) {
    super(app);
    this.tasks = TaskTreeUtils.flatten(roots);
    this.onSelect = onSelect;
    this.setPlaceholder("Jump to any project or subtask...");
  }

  getItems(): TaskNode[] {
    return this.tasks;
  }

  getItemText(item: TaskNode): string {
    const path = TaskTreeUtils.getTextPath(item);
    const statusPrefix = item.completed ? "[✓] " : "";
    return `${statusPrefix}${path.join(" › ")}`;
  }

  onChooseItem(item: TaskNode): void {
    this.onSelect(item);
  }
}
