import { App, Modal, TFile, setIcon } from "obsidian";
import {
  TaskNode,
  formatCompactDuration,
  formatDuration,
} from "../models/TaskNode";
import {
  DateRangePreset,
  ITimeAnalyticsService,
  MultiFileAnalyticsReport,
  SingleNoteAnalyticsReport,
} from "../services/analytics/ITimeAnalyticsService";

type AnalyticsTab = "single" | "multi";

export interface TimeSummaryModalOptions {
  analyticsService: ITimeAnalyticsService;
  activeFile: TFile | null;
  activeRoots: TaskNode[];
  onNavigateToTask: (file: TFile, taskId: string) => void;
}

export class TimeSummaryModal extends Modal {
  private readonly options: TimeSummaryModalOptions;
  private activeTab: AnalyticsTab = "single";
  private selectedPreset: DateRangePreset = "7d";
  private fromDate: string;
  private toDate: string;
  private filterText = "";
  private multiReport: MultiFileAnalyticsReport | null = null;
  private isLoadingMulti = false;

  private bodyEl: HTMLElement | null = null;
  private resizeHandleEl: HTMLElement | null = null;
  private removeResizeListeners: (() => void) | null = null;

  constructor(app: App, options: TimeSummaryModalOptions) {
    super(app);
    this.options = options;
    const initial = options.analyticsService.resolvePresetRange("7d");
    this.fromDate = initial.fromDate;
    this.toDate = initial.toDate;
  }

  public onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.addClass("ptf-analytics-modal-shell");
    contentEl.empty();
    contentEl.addClass("ptf-analytics-modal");

    const header = contentEl.createDiv({ cls: "ptf-modal-header" });
    const titleWrap = header.createDiv({ cls: "ptf-modal-title-wrap" });
    const iconSpan = titleWrap.createSpan({ cls: "ptf-modal-icon" });
    setIcon(iconSpan, "bar-chart-2");
    titleWrap.createEl("h2", { text: "Time Analytics & Query" });

    const tabBar = contentEl.createDiv({ cls: "ptf-tab-bar" });
    const singleBtn = tabBar.createEl("button", {
      cls: "ptf-tab-btn",
      text: "Active Note",
    });
    const multiBtn = tabBar.createEl("button", {
      cls: "ptf-tab-btn",
      text: "Multi-File Query",
    });

    const syncTabState = (): void => {
      singleBtn.toggleClass("is-active", this.activeTab === "single");
      multiBtn.toggleClass("is-active", this.activeTab === "multi");
    };

    singleBtn.addEventListener("click", () => {
      this.activeTab = "single";
      syncTabState();
      this.renderBody();
    });

    multiBtn.addEventListener("click", () => {
      this.activeTab = "multi";
      syncTabState();
      if (!this.multiReport && !this.isLoadingMulti) {
        void this.executeMultiFileQuery();
      } else {
        this.renderBody();
      }
    });

    syncTabState();
    this.bodyEl = contentEl.createDiv({ cls: "ptf-modal-body" });
    this.renderBody();

    this.attachResizeHandle(modalEl);
  }

  public onClose(): void {
    if (this.removeResizeListeners) {
      this.removeResizeListeners();
      this.removeResizeListeners = null;
    }
    if (this.resizeHandleEl) {
      this.resizeHandleEl.remove();
      this.resizeHandleEl = null;
    }
    this.modalEl.removeClass("ptf-analytics-modal-shell");
    this.contentEl.empty();
  }

  private attachResizeHandle(modalEl: HTMLElement): void {
    if (this.resizeHandleEl) {
      this.resizeHandleEl.remove();
    }
    const handle = modalEl.createDiv({
      cls: "ptf-modal-resize-handle",
      attr: { "aria-label": "Resize window", title: "Drag to resize" },
    });
    this.resizeHandleEl = handle;

    let startX = 0;
    let startY = 0;
    let startW = 0;
    let startH = 0;
    let dragging = false;

    const onPointerMove = (e: PointerEvent): void => {
      if (!dragging) return;
      const maxW = Math.floor(window.innerWidth * 0.96);
      const maxH = Math.floor(window.innerHeight * 0.94);
      const nextW = Math.min(maxW, Math.max(400, startW + (e.clientX - startX)));
      const nextH = Math.min(maxH, Math.max(320, startH + (e.clientY - startY)));
      modalEl.style.width = `${nextW}px`;
      modalEl.style.height = `${nextH}px`;
    };

    const onPointerUp = (): void => {
      if (!dragging) return;
      dragging = false;
      modalEl.removeClass("is-resizing");
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };

    const onPointerDown = (e: PointerEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      const rect = modalEl.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      startW = rect.width;
      startH = rect.height;
      dragging = true;
      modalEl.addClass("is-resizing");
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
    };

    handle.addEventListener("pointerdown", onPointerDown);
    this.removeResizeListeners = () => {
      handle.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }

  private renderBody(): void {
    if (!this.bodyEl) return;
    this.bodyEl.empty();

    if (this.activeTab === "single") {
      this.renderSingleNoteTab(this.bodyEl);
    } else {
      this.renderMultiFileTab(this.bodyEl);
    }
  }

  private renderSingleNoteTab(container: HTMLElement): void {
    const { activeFile, activeRoots, analyticsService } = this.options;
    if (!activeFile) {
      container.createDiv({
        cls: "ptf-empty-state",
        text: "No active daily note is currently loaded.",
      });
      return;
    }

    const report: SingleNoteAnalyticsReport = analyticsService.buildSingleNoteReport(
      activeFile.basename,
      activeRoots
    );

    const kpiRow = container.createDiv({ cls: "ptf-kpi-row" });
    this.renderKpiCard(kpiRow, "Active Note", report.fileName);
    this.renderKpiCard(kpiRow, "Grand Total", formatDuration(report.grandTotalSeconds), true);
    this.renderKpiCard(kpiRow, "Top Projects", String(report.roots.length));

    if (report.roots.length === 0) {
      container.createDiv({
        cls: "ptf-empty-state",
        text: "No tasks found under the configured heading in this note.",
      });
      return;
    }

    const treeContainer = container.createDiv({ cls: "ptf-analytics-tree" });
    const renderNodes = (nodes: TaskNode[], depth: number): void => {
      for (const node of nodes) {
        const row = treeContainer.createDiv({ cls: "ptf-analytics-tree-row" });
        row.style.setProperty("--ptf-depth", String(depth));

        row.addEventListener("click", () => {
          this.close();
          this.options.onNavigateToTask(activeFile, node.id);
        });

        const left = row.createDiv({ cls: "ptf-analytics-node-left" });
        const titleEl = left.createSpan({
          cls: "ptf-analytics-node-title",
          text: node.title,
        });
        titleEl.setAttr("dir", "auto");
        if (node.completed) {
          titleEl.addClass("is-completed");
        }

        const right = row.createDiv({ cls: "ptf-analytics-node-right" });
        const childrenSum = node.totalSeconds - node.ownSeconds;

        if (node.children.length > 0) {
          if (node.ownSeconds > 0) {
            right.createSpan({
              cls: "ptf-badge ptf-badge-direct",
              text: `direct ${formatCompactDuration(node.ownSeconds)}`,
            });
          }
          if (childrenSum > 0) {
            right.createSpan({
              cls: "ptf-badge ptf-badge-nested",
              text: `nested ${formatCompactDuration(childrenSum)}`,
            });
          }
        }

        right.createSpan({
          cls: "ptf-analytics-duration",
          text: formatDuration(node.totalSeconds),
        });

        if (node.children.length > 0) {
          renderNodes(node.children, depth + 1);
        }
      }
    };

    renderNodes(report.roots, 0);
  }

  private renderMultiFileTab(container: HTMLElement): void {
    const controls = container.createDiv({ cls: "ptf-query-controls" });

    // Preset bar
    const presetBar = controls.createDiv({ cls: "ptf-preset-bar" });
    const presets: Array<{ id: DateRangePreset; label: string }> = [
      { id: "today", label: "Today" },
      { id: "7d", label: "Last 7 Days" },
      { id: "30d", label: "Last 30 Days" },
      { id: "custom", label: "Custom Range" },
    ];

    for (const preset of presets) {
      const btn = presetBar.createEl("button", {
        cls: "ptf-preset-btn",
        text: preset.label,
      });
      if (this.selectedPreset === preset.id) {
        btn.addClass("is-active");
      }
      btn.addEventListener("click", () => {
        this.selectedPreset = preset.id;
        if (preset.id !== "custom") {
          const resolved = this.options.analyticsService.resolvePresetRange(preset.id);
          this.fromDate = resolved.fromDate;
          this.toDate = resolved.toDate;
          void this.executeMultiFileQuery();
        } else {
          this.renderBody();
        }
      });
    }

    // Custom date inputs + Search/Tag filter row
    const filterRow = controls.createDiv({ cls: "ptf-filter-row" });

    const fromInput = filterRow.createEl("input", {
      cls: "ptf-date-input",
      type: "date",
      value: this.fromDate,
    });
    fromInput.setAttr("aria-label", "Start date");
    fromInput.addEventListener("change", () => {
      this.fromDate = fromInput.value;
      this.selectedPreset = "custom";
    });

    filterRow.createSpan({ cls: "ptf-date-sep", text: "→" });

    const toInput = filterRow.createEl("input", {
      cls: "ptf-date-input",
      type: "date",
      value: this.toDate,
    });
    toInput.setAttr("aria-label", "End date");
    toInput.addEventListener("change", () => {
      this.toDate = toInput.value;
      this.selectedPreset = "custom";
    });

    const searchInput = filterRow.createEl("input", {
      cls: "ptf-search-input",
      type: "text",
      placeholder: "Filter by keyword or #tag (e.g. PentestGPT, #academic...)",
      value: this.filterText,
    });
    searchInput.setAttr("dir", "auto");
    searchInput.addEventListener("input", () => {
      this.filterText = searchInput.value;
    });
    searchInput.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void this.executeMultiFileQuery();
      }
    });

    const runBtn = filterRow.createEl("button", {
      cls: "mod-cta ptf-run-query-btn",
      text: "Run Query",
    });
    runBtn.addEventListener("click", () => {
      void this.executeMultiFileQuery();
    });

    // Results area
    const resultsWrap = container.createDiv({ cls: "ptf-query-results" });

    if (this.isLoadingMulti) {
      resultsWrap.createDiv({
        cls: "ptf-empty-state",
        text: "Scanning vault notes...",
      });
      return;
    }

    if (!this.multiReport) {
      resultsWrap.createDiv({
        cls: "ptf-empty-state",
        text: "Select a preset or date range and click Run Query.",
      });
      return;
    }

    const report = this.multiReport;

    const kpiRow = resultsWrap.createDiv({ cls: "ptf-kpi-row" });
    this.renderKpiCard(kpiRow, "Period Total", formatDuration(report.totalSeconds), true);
    this.renderKpiCard(kpiRow, "Active Days", String(report.dailyBuckets.length));
    this.renderKpiCard(kpiRow, "Matched Tasks", String(report.matchedOccurrencesCount));

    if (report.dailyBuckets.length === 0) {
      resultsWrap.createDiv({
        cls: "ptf-empty-state",
        text: `No matching tracked tasks found between ${report.query.fromDate} and ${report.query.toDate}.`,
      });
      return;
    }

    // Per-day visual breakdown bars
    const maxDaySeconds = Math.max(
      1,
      ...report.dailyBuckets.map((b) => b.totalSeconds)
    );

    const breakdownSection = resultsWrap.createDiv({ cls: "ptf-daily-breakdown" });
    breakdownSection.createEl("h4", { text: "Per-Day Breakdown" });

    for (const bucket of report.dailyBuckets) {
      const dayCard = breakdownSection.createDiv({ cls: "ptf-day-bucket" });

      const barHeader = dayCard.createDiv({ cls: "ptf-day-bar-header" });
      barHeader.createSpan({ cls: "ptf-day-date", text: bucket.dateStr });
      barHeader.createSpan({
        cls: "ptf-day-total",
        text: formatDuration(bucket.totalSeconds),
      });

      const barTrack = dayCard.createDiv({ cls: "ptf-day-bar-track" });
      const barFill = barTrack.createDiv({ cls: "ptf-day-bar-fill" });
      const pct = Math.min(100, Math.round((bucket.totalSeconds / maxDaySeconds) * 100));
      barFill.style.width = `${pct}%`;

      const occList = dayCard.createDiv({ cls: "ptf-day-occurrences" });
      for (const occ of bucket.occurrences) {
        const occRow = occList.createDiv({ cls: "ptf-occ-row" });
        occRow.addEventListener("click", () => {
          this.close();
          this.options.onNavigateToTask(occ.file, occ.taskId);
        });

        const occLeft = occRow.createDiv({ cls: "ptf-occ-left" });
        if (occ.breadcrumb.length > 0) {
          const crumb = occLeft.createSpan({
            cls: "ptf-occ-crumb",
            text: `${occ.breadcrumb.join(" › ")} › `,
          });
          crumb.setAttr("dir", "auto");
        }
        const titleEl = occLeft.createSpan({
          cls: "ptf-occ-title",
          text: occ.title,
        });
        titleEl.setAttr("dir", "auto");
        if (occ.completed) {
          titleEl.addClass("is-completed");
        }

        occRow.createSpan({
          cls: "ptf-occ-time",
          text: formatDuration(occ.totalSeconds),
        });
      }
    }
  }

  private renderKpiCard(
    parent: HTMLElement,
    label: string,
    value: string,
    accent = false
  ): void {
    const card = parent.createDiv({ cls: "ptf-kpi-card" });
    if (accent) card.addClass("is-accent");
    card.createDiv({ cls: "ptf-kpi-label", text: label });
    card.createDiv({ cls: "ptf-kpi-value", text: value });
  }

  private async executeMultiFileQuery(): Promise<void> {
    this.isLoadingMulti = true;
    this.renderBody();

    try {
      const from = this.fromDate <= this.toDate ? this.fromDate : this.toDate;
      const to = this.fromDate <= this.toDate ? this.toDate : this.fromDate;
      this.multiReport = await this.options.analyticsService.runMultiFileQuery({
        fromDate: from,
        toDate: to,
        filterText: this.filterText,
      });
    } finally {
      this.isLoadingMulti = false;
      this.renderBody();
    }
  }
}
