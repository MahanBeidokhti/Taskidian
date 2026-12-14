import { App, FuzzyMatch, FuzzySuggestModal } from "obsidian";
import { FlattenedTask, formatCompactDuration } from "../models/TaskNode";

export class TaskQuickSwitcherModal extends FuzzySuggestModal<FlattenedTask> {
  private readonly items: FlattenedTask[];
  private readonly onSelect: (item: FlattenedTask) => void;

  constructor(
    app: App,
    items: FlattenedTask[],
    onSelect: (item: FlattenedTask) => void
  ) {
    super(app);
    this.items = items;
    this.onSelect = onSelect;
    this.setPlaceholder("Jump to any project or subtask...");
  }

  public getItems(): FlattenedTask[] {
    return this.items;
  }

  public getItemText(item: FlattenedTask): string {
    const trail = item.breadcrumb.length > 0 ? `${item.breadcrumb.join(" / ")} / ` : "";
    return `${trail}${item.node.title}`;
  }

  public renderSuggestion(match: FuzzyMatch<FlattenedTask>, el: HTMLElement): void {
    const item = match.item;
    el.addClass("ptf-switcher-item");

    const row = el.createDiv({ cls: "ptf-switcher-row" });

    const left = row.createDiv({ cls: "ptf-switcher-main" });
    if (item.breadcrumb.length > 0) {
      const crumb = left.createDiv({
        cls: "ptf-switcher-crumb",
        text: item.breadcrumb.join(" › "),
      });
      crumb.setAttr("dir", "auto");
    }

    const titleEl = left.createDiv({ cls: "ptf-switcher-title" });
    titleEl.setAttr("dir", "auto");
    const statusPrefix = item.node.isCheckbox
      ? item.node.completed
        ? "✓ "
        : "○ "
      : "• ";
    titleEl.setText(`${statusPrefix}${item.node.title}`);
    if (item.node.completed) {
      titleEl.addClass("is-completed");
    }

    if (item.node.totalSeconds > 0) {
      row.createSpan({
        cls: "ptf-switcher-time",
        text: formatCompactDuration(item.node.totalSeconds),
      });
    }
  }

  public onChooseItem(item: FlattenedTask): void {
    this.onSelect(item);
  }
}
