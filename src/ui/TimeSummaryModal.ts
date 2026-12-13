import { App, Modal } from "obsidian";
import { TaskNode, TaskTreeUtils } from "../models/TaskNode";
import { ITimeTrackerService } from "../services/timer/ITimeTrackerService";

export class TimeSummaryModal extends Modal {
  private readonly fileName: string;
  private readonly roots: TaskNode[];
  private readonly timerService: ITimeTrackerService;

  constructor(
    app: App,
    fileName: string,
    roots: TaskNode[],
    timerService: ITimeTrackerService
  ) {
    super(app);
    this.fileName = fileName;
    this.roots = roots;
    this.timerService = timerService;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ptf-summary-modal");

    contentEl.createEl("h2", { text: "Today's Time Summary" });
    contentEl.createEl("p", {
      text: `Source note: ${this.fileName}`,
      cls: "ptf-summary-subtitle",
    });

    const grandTotalSeconds = this.roots.reduce(
      (sum, root) => sum + this.timerService.getDisplayTotalSeconds(root),
      0
    );

    const totalBanner = contentEl.createDiv({ cls: "ptf-summary-total-banner" });
    totalBanner.createSpan({ text: "Total Tracked Time", cls: "ptf-summary-total-label" });
    totalBanner.createSpan({
      text: TaskTreeUtils.formatDurationHMS(grandTotalSeconds),
      cls: "ptf-summary-total-value",
    });

    if (this.roots.length === 0) {
      contentEl.createEl("p", {
        text: "No tasks found under the target heading.",
        cls: "ptf-empty-text",
      });
      return;
    }

    const listContainer = contentEl.createDiv({ cls: "ptf-summary-tree" });
    for (const root of this.roots) {
      this.renderNodeRow(listContainer, root, 0);
    }
  }

  private renderNodeRow(container: HTMLElement, node: TaskNode, depth: number): void {
    const totalSec = this.timerService.getDisplayTotalSeconds(node);
    const ownSec = this.timerService.getDisplayOwnSeconds(node);

    const row = container.createDiv({
      cls: `ptf-summary-row ${depth === 0 ? "is-root" : ""}`,
    });
    row.style.paddingLeft = `${depth * 20 + 10}px`;

    const left = row.createDiv({ cls: "ptf-summary-row-left" });
    if (node.completed) {
      left.addClass("is-completed");
    }
    const nameEl = left.createSpan({ text: node.text, cls: "ptf-summary-task-name" });
    nameEl.setAttribute("dir", "auto");

    const right = row.createDiv({ cls: "ptf-summary-row-right" });
    if (node.children.length > 0 && ownSec > 0 && ownSec !== totalSec) {
      right.createSpan({
        text: `Direct ${TaskTreeUtils.formatDurationHMS(ownSec)}`,
        cls: "ptf-summary-own-badge",
      });
    }
    right.createSpan({
      text: TaskTreeUtils.formatDurationHMS(totalSec),
      cls: `ptf-summary-time-badge ${totalSec > 0 ? "has-time" : ""}`,
    });

    for (const child of node.children) {
      this.renderNodeRow(container, child, depth + 1);
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
