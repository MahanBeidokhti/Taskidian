import { ItemView, Notice, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { PluginSettings } from "../models/PluginSettings";
import {
  ParsedTaskTree,
  TaskNode,
  findNodeById,
  flattenTree,
  formatCompactDuration,
  formatDuration,
  getAncestorChain,
  getDescendantStats,
  getSiblingsOf,
} from "../models/TaskNode";
import { ITimeAnalyticsService } from "../services/analytics/ITimeAnalyticsService";
import { ITaskRepository } from "../services/repository/ITaskRepository";
import {
  ActiveTimerSnapshot,
  ITimeTrackerService,
} from "../services/timer/ITimeTrackerService";
import { TaskQuickSwitcherModal } from "./TaskQuickSwitcherModal";
import { TimeSummaryModal } from "./TimeSummaryModal";

export const VIEW_TYPE_PROJECT_TASK_FOCUS = "project-task-focus-view";

type MotionDirection = "none" | "drill-down" | "zoom-up" | "slide-next" | "slide-prev";

export interface TaskFocusViewDeps {
  repository: ITaskRepository;
  timeTracker: ITimeTrackerService;
  analyticsService: ITimeAnalyticsService;
  getSettings: () => PluginSettings;
}

export class TaskFocusView extends ItemView {
  private readonly deps: TaskFocusViewDeps;

  private activeFile: TFile | null = null;
  private parsedTree: ParsedTaskTree | null = null;
  private focusedTaskId: string | null = null;
  private isDrawerOpen = false;
  private isNotesExpanded = false;
  private editingCommentIndex: number | null = null;
  private pendingMotion: MotionDirection = "none";
  private timerSwitchSeq = 0;

  private unsubscribeTimer: (() => void) | null = null;
  private heroTimerTotalEl: HTMLElement | null = null;
  private heroTimerDirectEl: HTMLElement | null = null;
  private heroTimerHintEl: HTMLElement | null = null;
  private heroTimerPillEl: HTMLElement | null = null;

  constructor(leaf: WorkspaceLeaf, deps: TaskFocusViewDeps) {
    super(leaf);
    this.deps = deps;
  }

  public getViewType(): string {
    return VIEW_TYPE_PROJECT_TASK_FOCUS;
  }

  public getDisplayText(): string {
    return "Project Task Focus";
  }

  public getIcon(): string {
    return "target";
  }

  public async onOpen(): Promise<void> {
    this.contentEl.addClass("ptf-view-root");
    this.contentEl.setAttr("tabindex", "0");

    this.registerDomEvent(this.contentEl, "keydown", (e: KeyboardEvent) => {
      this.handleKeydown(e);
    });

    this.unsubscribeTimer = this.deps.timeTracker.subscribe((snapshot) => {
      this.updateLiveTimerDisplay(snapshot);
    });

    const currentFile = this.app.workspace.getActiveFile();
    if (currentFile instanceof TFile && currentFile.extension === "md") {
      await this.loadFile(currentFile);
    } else {
      this.render();
    }
  }

  public async onClose(): Promise<void> {
    if (this.unsubscribeTimer) {
      this.unsubscribeTimer();
      this.unsubscribeTimer = null;
    }
    this.contentEl.empty();
  }

  public getActiveFile(): TFile | null {
    return this.activeFile;
  }

  public getParsedRoots(): TaskNode[] {
    return this.parsedTree?.roots ?? [];
  }

  public async loadFile(
    file: TFile,
    focusTaskId?: string,
    triggerTimerFollow = false
  ): Promise<void> {
    this.activeFile = file;
    this.parsedTree = await this.deps.repository.loadTaskTree(file);
    this.editingCommentIndex = null;

    if (focusTaskId && findNodeById(this.parsedTree.roots, focusTaskId)) {
      this.focusedTaskId = focusTaskId;
    } else if (
      this.focusedTaskId &&
      findNodeById(this.parsedTree.roots, this.focusedTaskId)
    ) {
      // Preserve current focus if still present
    } else {
      this.focusedTaskId = this.parsedTree.roots[0]?.id ?? null;
    }

    this.pendingMotion = "none";
    this.render();

    if (triggerTimerFollow && this.focusedTaskId) {
      const targetNode = findNodeById(this.parsedTree.roots, this.focusedTaskId);
      if (targetNode) {
        this.maybeFollowRunningTimer(file, targetNode);
      }
    }
  }

  public async refreshActiveFile(): Promise<void> {
    if (!this.activeFile) return;
    await this.loadFile(this.activeFile, this.focusedTaskId ?? undefined);
  }

  public openQuickSwitcher(): void {
    if (!this.parsedTree || this.parsedTree.roots.length === 0) {
      new Notice("No tasks available in the active note.");
      return;
    }
    const flattened = flattenTree(this.parsedTree.roots);
    new TaskQuickSwitcherModal(this.app, flattened, (selected) => {
      this.focusTask(selected.node.id, "drill-down");
    }).open();
  }

  public openAnalyticsModal(): void {
    new TimeSummaryModal(this.app, {
      analyticsService: this.deps.analyticsService,
      activeFile: this.activeFile,
      activeRoots: this.parsedTree?.roots ?? [],
      onNavigateToTask: (file, taskId) => {
        void this.loadFile(file, taskId, true);
      },
    }).open();
  }

  public async toggleFocusedTimer(): Promise<void> {
    if (!this.activeFile || !this.parsedTree || !this.focusedTaskId) return;
    const node = findNodeById(this.parsedTree.roots, this.focusedTaskId);
    if (!node) return;
    await this.deps.timeTracker.toggle(this.activeFile, node.id, node.title);
    await this.refreshActiveFile();
  }

  private focusTask(taskId: string, motion: MotionDirection): void {
    this.focusedTaskId = taskId;
    this.editingCommentIndex = null;
    this.pendingMotion = motion;
    this.render();

    if (this.activeFile && this.parsedTree) {
      const targetNode = findNodeById(this.parsedTree.roots, taskId);
      if (targetNode) {
        this.maybeFollowRunningTimer(this.activeFile, targetNode);
      }
    }
  }

  private maybeFollowRunningTimer(file: TFile, node: TaskNode): void {
    if (!this.deps.getSettings().switchTimerOnFocusChange) return;
    if (this.deps.timeTracker.getSnapshot() === null) return;
    if (this.deps.timeTracker.isTracking(file.path, node.id)) return;

    const seq = ++this.timerSwitchSeq;
    void this.deps.timeTracker
      .start(file, node.id, node.title)
      .then(async () => {
        if (seq !== this.timerSwitchSeq) return;
        await this.refreshActiveFile();
      });
  }

  private handleKeydown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable)
    ) {
      return;
    }
    if (!this.parsedTree || !this.focusedTaskId) return;

    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const siblingInfo = getSiblingsOf(this.parsedTree.roots, this.focusedTaskId);
      if (!siblingInfo || siblingInfo.siblings.length <= 1) return;
      e.preventDefault();
      const delta = e.key === "ArrowLeft" ? -1 : 1;
      const nextIndex =
        (siblingInfo.index + delta + siblingInfo.siblings.length) %
        siblingInfo.siblings.length;
      this.focusTask(
        siblingInfo.siblings[nextIndex].id,
        delta < 0 ? "slide-prev" : "slide-next"
      );
    } else if (e.key === "ArrowUp" || e.key === "Escape") {
      const ancestors = getAncestorChain(this.parsedTree.roots, this.focusedTaskId);
      if (ancestors.length > 0) {
        e.preventDefault();
        this.focusTask(ancestors[ancestors.length - 1].id, "zoom-up");
      }
    } else if (e.key === " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      void this.toggleFocusedTimer();
    }
  }

  private render(): void {
    const rootEl = this.contentEl;
    rootEl.empty();

    this.heroTimerTotalEl = null;
    this.heroTimerDirectEl = null;
    this.heroTimerHintEl = null;
    this.heroTimerPillEl = null;

    this.renderTopBar(rootEl);

    const workspaceShell = rootEl.createDiv({ cls: "ptf-workspace-shell" });
    if (this.isDrawerOpen) {
      this.renderHierarchyDrawer(workspaceShell);
    }

    const focusColumn = workspaceShell.createDiv({ cls: "ptf-focus-column" });
    const stage = focusColumn.createDiv({ cls: "ptf-focus-stage" });

    if (!this.activeFile) {
      this.renderEmptyState(
        stage,
        "No Active Note",
        "Open a daily Markdown note to focus on your project tasks."
      );
      return;
    }

    if (!this.parsedTree || !this.parsedTree.headingFound) {
      const targetHeading = this.deps.getSettings().targetHeading;
      this.renderEmptyState(
        stage,
        `Heading "${targetHeading}" Not Found`,
        `Add "${targetHeading}" to "${this.activeFile.basename}" or change the target heading in settings.`
      );
      return;
    }

    if (this.parsedTree.roots.length === 0) {
      this.renderEmptyWithQuickAdd(stage);
      return;
    }

    const activeNode =
      (this.focusedTaskId
        ? findNodeById(this.parsedTree.roots, this.focusedTaskId)
        : null) ?? this.parsedTree.roots[0];

    this.focusedTaskId = activeNode.id;

    const motionContainer = stage.createDiv({ cls: "ptf-motion-container" });
    if (this.pendingMotion !== "none") {
      motionContainer.addClass(`ptf-anim-${this.pendingMotion}`);
    }
    this.pendingMotion = "none";

    // 1. Stepped Ancestor Stack
    const ancestors = getAncestorChain(this.parsedTree.roots, activeNode.id);
    if (ancestors.length > 0) {
      this.renderAncestorStack(motionContainer, ancestors);
    }

    // 2. Hero Active Task
    this.renderHeroTask(motionContainer, activeNode);

    // 3. Interactive Subtask Cards
    this.renderSubtaskSection(motionContainer, activeNode);

    // 4. Collapsible Notes Section
    this.renderNotesSection(motionContainer, activeNode);

    // 5. Pinned Bottom Action Dock (fixed coordinates across scroll & task changes)
    this.renderBottomDock(focusColumn, activeNode);
  }

  private renderTopBar(container: HTMLElement): void {
    const bar = container.createDiv({ cls: "ptf-top-bar" });

    const leftGroup = bar.createDiv({ cls: "ptf-top-group" });

    const drawerBtn = leftGroup.createEl("button", {
      cls: "ptf-icon-btn",
      attr: { "aria-label": "Toggle Hierarchy Map Drawer" },
    });
    if (this.isDrawerOpen) drawerBtn.addClass("is-active");
    setIcon(drawerBtn, "list-tree");
    drawerBtn.addEventListener("click", () => {
      this.isDrawerOpen = !this.isDrawerOpen;
      this.render();
    });

    const notePill = leftGroup.createEl("button", {
      cls: "ptf-note-pill",
      text: this.activeFile ? this.activeFile.basename : "No note",
    });
    notePill.setAttr("dir", "auto");
    notePill.setAttr("title", "Open active note");
    notePill.addEventListener("click", () => {
      if (this.activeFile) {
        void this.app.workspace.getLeaf(false).openFile(this.activeFile);
      }
    });

    const rightGroup = bar.createDiv({ cls: "ptf-top-group" });

    const switcherBtn = rightGroup.createEl("button", {
      cls: "ptf-icon-btn",
      attr: { "aria-label": "Quick Switcher" },
    });
    setIcon(switcherBtn, "search");
    switcherBtn.addEventListener("click", () => this.openQuickSwitcher());

    const analyticsBtn = rightGroup.createEl("button", {
      cls: "ptf-icon-btn",
      attr: { "aria-label": "Time Analytics & Summary" },
    });
    setIcon(analyticsBtn, "bar-chart-2");
    analyticsBtn.addEventListener("click", () => this.openAnalyticsModal());

    const syncBtn = rightGroup.createEl("button", {
      cls: "ptf-icon-btn",
      attr: { "aria-label": "Sync with Note" },
    });
    setIcon(syncBtn, "refresh-cw");
    syncBtn.addEventListener("click", () => {
      void this.refreshActiveFile().then(() => {
        new Notice("Synced tasks from note.", 1500);
      });
    });
  }

  private renderHierarchyDrawer(container: HTMLElement): void {
    const drawer = container.createDiv({ cls: "ptf-hierarchy-drawer" });

    const drawerHeader = drawer.createDiv({ cls: "ptf-drawer-header" });
    drawerHeader.createSpan({ text: "Hierarchy Map" });

    const closeBtn = drawerHeader.createEl("button", {
      cls: "ptf-icon-btn ptf-drawer-close",
      attr: { "aria-label": "Close Hierarchy Map" },
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => {
      this.isDrawerOpen = false;
      this.render();
    });

    const treeBody = drawer.createDiv({ cls: "ptf-drawer-tree" });
    const roots = this.parsedTree?.roots ?? [];
    if (roots.length === 0) {
      treeBody.createDiv({ cls: "ptf-drawer-empty", text: "No tasks yet." });
      return;
    }

    const renderBranch = (nodes: TaskNode[], parentEl: HTMLElement, depth: number): void => {
      const listEl = parentEl.createDiv({
        cls: depth === 0 ? "ptf-drawer-root-list" : "ptf-drawer-branch",
      });

      for (const node of nodes) {
        const item = listEl.createDiv({ cls: "ptf-drawer-item" });
        if (node.id === this.focusedTaskId) {
          item.addClass("is-focused");
        }
        if (node.completed) {
          item.addClass("is-completed");
        }

        const dot = item.createSpan({
          cls: "ptf-drawer-status",
          text: node.completed ? "✓" : node.isCheckbox ? "○" : "•",
        });
        dot.setAttr("aria-hidden", "true");

        const label = item.createSpan({
          cls: "ptf-drawer-label",
          text: node.title,
        });
        label.setAttr("dir", "auto");

        const liveDelta = this.activeFile
          ? this.deps.timeTracker.getLiveDeltaForSubtree(this.activeFile.path, node.id)
          : 0;
        const displaySec = node.totalSeconds + liveDelta;
        if (displaySec > 0) {
          item.createSpan({
            cls: "ptf-drawer-time",
            text: formatCompactDuration(displaySec),
          });
        }

        item.addEventListener("click", () => {
          this.focusTask(node.id, "drill-down");
        });

        if (node.children.length > 0) {
          renderBranch(node.children, listEl, depth + 1);
        }
      }
    };

    renderBranch(roots, treeBody, 0);
  }

  private renderAncestorStack(container: HTMLElement, ancestors: TaskNode[]): void {
    const stackEl = container.createDiv({ cls: "ptf-ancestor-stack" });

    ancestors.forEach((ancestor, index) => {
      const row = stackEl.createDiv({ cls: "ptf-ancestor-row" });
      row.style.setProperty("--ptf-step", String(index));

      const iconEl = row.createSpan({ cls: "ptf-ancestor-icon" });
      setIcon(iconEl, "corner-left-up");

      const titleEl = row.createSpan({
        cls: "ptf-ancestor-title",
        text: ancestor.title,
      });
      titleEl.setAttr("dir", "auto");

      const liveDelta = this.activeFile
        ? this.deps.timeTracker.getLiveDeltaForSubtree(this.activeFile.path, ancestor.id)
        : 0;
      const totalSec = ancestor.totalSeconds + liveDelta;
      if (totalSec > 0) {
        row.createSpan({
          cls: "ptf-ancestor-time",
          text: formatCompactDuration(totalSec),
        });
      }

      row.addEventListener("click", () => {
        this.focusTask(ancestor.id, "zoom-up");
      });
    });
  }

  private renderHeroTask(container: HTMLElement, node: TaskNode): void {
    const hero = container.createDiv({ cls: "ptf-hero-card" });

    const topRow = hero.createDiv({ cls: "ptf-hero-header" });

    // Oversized interactive checkbox
    const checkboxBtn = topRow.createEl("button", {
      cls: "ptf-hero-checkbox",
      attr: {
        "aria-label": node.completed ? "Mark task incomplete" : "Mark task complete",
        "aria-pressed": String(node.completed),
      },
    });
    if (node.completed) {
      checkboxBtn.addClass("is-checked");
      setIcon(checkboxBtn, "check");
    }
    checkboxBtn.addEventListener("click", () => {
      void this.toggleTaskCompletion(node);
    });

    // High-contrast title + inline tags
    const titleWrap = topRow.createDiv({ cls: "ptf-hero-title-wrap" });
    const titleEl = titleWrap.createEl("h1", {
      cls: "ptf-hero-title",
      text: node.title,
    });
    titleEl.setAttr("dir", "auto");
    if (node.completed) {
      titleEl.addClass("is-completed");
    }

    if (node.tags.length > 0) {
      const tagsRow = titleWrap.createDiv({ cls: "ptf-tag-row" });
      for (const tag of node.tags) {
        tagsRow.createSpan({ cls: "ptf-tag-pill", text: tag });
      }
    }

    // Descendant progress bar
    const stats = getDescendantStats(node);
    if (stats.total > 0) {
      const pct = Math.round((stats.completed / stats.total) * 100);
      const progressWrap = hero.createDiv({ cls: "ptf-progress-wrap" });
      const progressTrack = progressWrap.createDiv({ cls: "ptf-progress-track" });
      const progressFill = progressTrack.createDiv({ cls: "ptf-progress-fill" });
      progressFill.style.width = `${pct}%`;
      progressWrap.createSpan({
        cls: "ptf-progress-label",
        text: `${stats.completed} / ${stats.total} completed (${pct}%)`,
      });
    }

  }

  private renderBottomDock(container: HTMLElement, node: TaskNode): void {
    const dock = container.createDiv({ cls: "ptf-bottom-dock" });
    const inner = dock.createDiv({ cls: "ptf-bottom-dock-inner" });

    const filePath = this.activeFile?.path ?? "";
    const isRunning = this.deps.timeTracker.isTracking(filePath, node.id);
    const liveSubtreeDelta = this.deps.timeTracker.getLiveDeltaForSubtree(
      filePath,
      node.id
    );
    const liveOwnDelta = this.deps.timeTracker.getLiveElapsedForTask(filePath, node.id);

    const timerPill = inner.createEl("button", {
      cls: "ptf-timer-pill",
      attr: { "aria-label": isRunning ? "Pause timer" : "Start timer" },
    });
    if (isRunning) {
      timerPill.addClass("ptf-timer-active");
    }
    this.heroTimerPillEl = timerPill;

    const timerIcon = timerPill.createSpan({ cls: "ptf-timer-icon" });
    setIcon(timerIcon, isRunning ? "pause" : "play");

    this.heroTimerTotalEl = timerPill.createSpan({
      cls: "ptf-timer-readout",
      text: formatDuration(node.totalSeconds + liveSubtreeDelta),
    });

    if (node.children.length > 0) {
      this.heroTimerDirectEl = timerPill.createSpan({
        cls: "ptf-timer-direct",
        text: `direct ${formatDuration(node.ownSeconds + liveOwnDelta)}`,
      });
    }

    const minSec = this.deps.getSettings().minSessionSeconds;
    if (isRunning && liveOwnDelta < minSec) {
      this.heroTimerHintEl = timerPill.createSpan({
        cls: "ptf-timer-threshold-hint",
        text: `<${minSec}s`,
      });
    }

    timerPill.addEventListener("click", () => {
      void this.toggleFocusedTimer();
    });

    // Fixed-position Sibling Stepper (‹ 1 / N ›)
    const siblingInfo = this.parsedTree
      ? getSiblingsOf(this.parsedTree.roots, node.id)
      : null;
    const totalSiblings = siblingInfo ? siblingInfo.siblings.length : 1;
    const currentIdx = siblingInfo ? siblingInfo.index : 0;
    const canStep = siblingInfo !== null && totalSiblings > 1;

    const stepper = inner.createDiv({ cls: "ptf-sibling-stepper" });

    const prevBtn = stepper.createEl("button", {
      cls: "ptf-stepper-btn",
      text: "‹",
      attr: { "aria-label": "Previous sibling task" },
    });
    prevBtn.disabled = !canStep;
    prevBtn.addEventListener("click", () => {
      if (!siblingInfo || siblingInfo.siblings.length <= 1) return;
      const prevIdx =
        (siblingInfo.index - 1 + siblingInfo.siblings.length) %
        siblingInfo.siblings.length;
      this.focusTask(siblingInfo.siblings[prevIdx].id, "slide-prev");
    });

    stepper.createSpan({
      cls: "ptf-stepper-count",
      text: `${currentIdx + 1} / ${totalSiblings}`,
    });

    const nextBtn = stepper.createEl("button", {
      cls: "ptf-stepper-btn",
      text: "›",
      attr: { "aria-label": "Next sibling task" },
    });
    nextBtn.disabled = !canStep;
    nextBtn.addEventListener("click", () => {
      if (!siblingInfo || siblingInfo.siblings.length <= 1) return;
      const nextIdx = (siblingInfo.index + 1) % siblingInfo.siblings.length;
      this.focusTask(siblingInfo.siblings[nextIdx].id, "slide-next");
    });
  }

  private renderSubtaskSection(container: HTMLElement, parentNode: TaskNode): void {
    const section = container.createDiv({ cls: "ptf-subtasks-section" });

    if (parentNode.children.length > 0) {
      const list = section.createDiv({ cls: "ptf-subtask-list" });
      const filePath = this.activeFile?.path ?? "";

      for (const child of parentNode.children) {
        const card = list.createDiv({ cls: "ptf-subtask-card" });
        if (child.completed) card.addClass("is-completed");
        if (this.deps.timeTracker.isTracking(filePath, child.id)) {
          card.addClass("is-tracking");
        }

        // Clicking card body drills down
        card.addEventListener("click", () => {
          this.focusTask(child.id, "drill-down");
        });

        const mainRow = card.createDiv({ cls: "ptf-subtask-main-row" });

        // Clicking checkbox ONLY toggles completion (stopPropagation)
        const cbBtn = mainRow.createEl("button", {
          cls: "ptf-subtask-checkbox",
          attr: {
            "aria-label": child.completed ? "Mark incomplete" : "Mark complete",
          },
        });
        if (child.completed) {
          cbBtn.addClass("is-checked");
          setIcon(cbBtn, "check");
        }
        cbBtn.addEventListener("click", (e: MouseEvent) => {
          e.stopPropagation();
          void this.toggleTaskCompletion(child);
        });

        const titleEl = mainRow.createSpan({
          cls: "ptf-subtask-title",
          text: child.title,
        });
        titleEl.setAttr("dir", "auto");

        const metaRight = mainRow.createDiv({ cls: "ptf-subtask-meta" });
        const liveDelta = this.deps.timeTracker.getLiveDeltaForSubtree(filePath, child.id);
        const childSec = child.totalSeconds + liveDelta;
        if (childSec > 0) {
          metaRight.createSpan({
            cls: "ptf-subtask-time",
            text: formatCompactDuration(childSec),
          });
        }

        const descStats = getDescendantStats(child);
        if (descStats.total > 0) {
          metaRight.createSpan({
            cls: "ptf-subtask-desc-count",
            text: `${descStats.completed}/${descStats.total}`,
          });
        }

        const chevron = metaRight.createSpan({ cls: "ptf-subtask-chevron" });
        setIcon(chevron, "chevron-right");

        // Up to 2 grandchild preview hints (└ ...)
        if (child.children.length > 0) {
          const hintsWrap = card.createDiv({ cls: "ptf-grandchild-hints" });
          const previewItems = child.children.slice(0, 2);
          for (const grandchild of previewItems) {
            const hint = hintsWrap.createDiv({
              cls: "ptf-grandchild-hint",
              text: `└ ${grandchild.title}`,
            });
            hint.setAttr("dir", "auto");
            if (grandchild.completed) {
              hint.addClass("is-completed");
            }
          }
          if (child.children.length > 2) {
            hintsWrap.createDiv({
              cls: "ptf-grandchild-more",
              text: `+${child.children.length - 2} more`,
            });
          }
        }
      }
    }

    // Inline Quick-Add Subtask Bar
    const quickAdd = section.createDiv({ cls: "ptf-quick-add" });
    const plusIcon = quickAdd.createSpan({ cls: "ptf-quick-add-icon" });
    setIcon(plusIcon, "plus");

    const input = quickAdd.createEl("input", {
      cls: "ptf-quick-add-input",
      type: "text",
      placeholder: "Add a subtask and press Enter...",
    });
    input.setAttr("dir", "auto");
    input.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const title = input.value.trim();
        if (title.length > 0) {
          input.value = "";
          void this.addSubtask(parentNode.id, title);
        }
      }
    });
  }

  private renderNotesSection(container: HTMLElement, node: TaskNode): void {
    const notesWrap = container.createDiv({ cls: "ptf-notes-section" });

    const headerBtn = notesWrap.createEl("button", { cls: "ptf-notes-toggle" });
    const chev = headerBtn.createSpan({ cls: "ptf-notes-chevron" });
    setIcon(chev, this.isNotesExpanded ? "chevron-down" : "chevron-right");
    headerBtn.createSpan({
      text: `Notes (${node.comments.length})`,
    });
    headerBtn.addEventListener("click", () => {
      this.isNotesExpanded = !this.isNotesExpanded;
      this.editingCommentIndex = null;
      this.render();
    });

    if (!this.isNotesExpanded) return;

    const body = notesWrap.createDiv({ cls: "ptf-notes-body" });

    if (node.comments.length === 0) {
      body.createDiv({
        cls: "ptf-notes-empty",
        text: "No notes on this task yet.",
      });
    } else {
      node.comments.forEach((comment, idx) => {
        const row = body.createDiv({ cls: "ptf-note-row" });

        if (this.editingCommentIndex === idx) {
          const editInput = row.createEl("input", {
            cls: "ptf-note-edit-input",
            type: "text",
            value: comment.text,
          });
          editInput.setAttr("dir", "auto");

          const saveEdit = (): void => {
            const updated = editInput.value.trim();
            this.editingCommentIndex = null;
            if (updated.length > 0 && updated !== comment.text) {
              void this.updateComment(node.id, idx, updated);
            } else {
              this.render();
            }
          };

          editInput.addEventListener("keydown", (e: KeyboardEvent) => {
            if (e.key === "Enter") {
              e.preventDefault();
              saveEdit();
            } else if (e.key === "Escape") {
              this.editingCommentIndex = null;
              this.render();
            }
          });
          editInput.addEventListener("blur", () => saveEdit());
          window.setTimeout(() => editInput.focus(), 0);
        } else {
          const textEl = row.createDiv({
            cls: "ptf-note-text",
            text: comment.text,
          });
          textEl.setAttr("dir", "auto");
          textEl.addEventListener("dblclick", () => {
            this.editingCommentIndex = idx;
            this.render();
          });

          const actions = row.createDiv({ cls: "ptf-note-actions" });

          const editBtn = actions.createEl("button", {
            cls: "ptf-note-action-btn",
            attr: { "aria-label": "Edit note" },
          });
          setIcon(editBtn, "pencil");
          editBtn.addEventListener("click", () => {
            this.editingCommentIndex = idx;
            this.render();
          });

          const delBtn = actions.createEl("button", {
            cls: "ptf-note-action-btn",
            attr: { "aria-label": "Delete note" },
          });
          setIcon(delBtn, "trash-2");
          delBtn.addEventListener("click", () => {
            void this.deleteComment(node.id, idx);
          });
        }
      });
    }

    // Add new note input
    const addRow = body.createDiv({ cls: "ptf-note-add-row" });
    const addInput = addRow.createEl("input", {
      cls: "ptf-note-add-input",
      type: "text",
      placeholder: "Add a note and press Enter...",
    });
    addInput.setAttr("dir", "auto");
    addInput.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const text = addInput.value.trim();
        if (text.length > 0) {
          addInput.value = "";
          void this.addComment(node.id, text);
        }
      }
    });
  }

  private renderEmptyWithQuickAdd(container: HTMLElement): void {
    const empty = container.createDiv({ cls: "ptf-empty-card" });
    empty.createEl("h3", { text: "No tasks yet under this heading" });
    empty.createEl("p", {
      text: "Add your first project task below to get started.",
    });

    const input = empty.createEl("input", {
      cls: "ptf-quick-add-input ptf-empty-input",
      type: "text",
      placeholder: "New project task — press Enter...",
    });
    input.setAttr("dir", "auto");
    input.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const title = input.value.trim();
        if (title.length > 0) {
          input.value = "";
          void this.addRootTask(title);
        }
      }
    });
  }

  private renderEmptyState(
    container: HTMLElement,
    heading: string,
    message: string
  ): void {
    const empty = container.createDiv({ cls: "ptf-empty-card" });
    empty.createEl("h3", { text: heading });
    empty.createEl("p", { text: message });
  }

  private updateLiveTimerDisplay(snapshot: ActiveTimerSnapshot | null): void {
    if (!this.activeFile || !this.parsedTree || !this.focusedTaskId) return;
    const node = findNodeById(this.parsedTree.roots, this.focusedTaskId);
    if (!node) return;

    const filePath = this.activeFile.path;
    const isRunning = this.deps.timeTracker.isTracking(filePath, node.id);
    const liveSubtreeDelta = this.deps.timeTracker.getLiveDeltaForSubtree(
      filePath,
      node.id
    );
    const liveOwnDelta = this.deps.timeTracker.getLiveElapsedForTask(filePath, node.id);

    if (this.heroTimerTotalEl) {
      this.heroTimerTotalEl.setText(formatDuration(node.totalSeconds + liveSubtreeDelta));
    }
    if (this.heroTimerDirectEl) {
      this.heroTimerDirectEl.setText(
        `direct ${formatDuration(node.ownSeconds + liveOwnDelta)}`
      );
    }
    if (this.heroTimerPillEl) {
      this.heroTimerPillEl.toggleClass("ptf-timer-active", isRunning);
    }
    if (this.heroTimerHintEl) {
      const minSec = this.deps.getSettings().minSessionSeconds;
      if (!isRunning || liveOwnDelta >= minSec) {
        this.heroTimerHintEl.remove();
        this.heroTimerHintEl = null;
      }
    }

    // If timer stopped or switched task externally, re-render to sync icons/badges
    if (snapshot === null && this.heroTimerPillEl?.hasClass("ptf-timer-active")) {
      this.render();
    }
  }

  private async toggleTaskCompletion(node: TaskNode): Promise<void> {
    if (!this.activeFile) return;
    const targetCompleted = !node.completed;

    // Auto-Pause on Completion: flush/discard valid elapsed time BEFORE mutating completion
    if (
      targetCompleted &&
      this.deps.getSettings().autoPauseOnComplete &&
      this.deps.timeTracker.isTracking(this.activeFile.path, node.id)
    ) {
      await this.deps.timeTracker.pause();
    }

    this.parsedTree = await this.deps.repository.mutateTaskTree(
      this.activeFile,
      (parsed) => {
        const target = findNodeById(parsed.roots, node.id);
        if (!target) return false;
        target.isCheckbox = true;
        target.completed = targetCompleted;
        return true;
      }
    );

    this.render();
  }

  private async addRootTask(title: string): Promise<void> {
    if (!this.activeFile) return;
    this.parsedTree = await this.deps.repository.mutateTaskTree(
      this.activeFile,
      (parsed) => {
        parsed.roots.push({
          id: "",
          title,
          isCheckbox: true,
          completed: false,
          bullet: "-",
          indentColumns: 0,
          rawIndent: "",
          lineIndex: -1,
          tags: [],
          comments: [],
          parsedTotalSeconds: 0,
          ownSeconds: 0,
          totalSeconds: 0,
          children: [],
          parentId: null,
        });
        return true;
      }
    );
    this.focusedTaskId = this.parsedTree.roots[0]?.id ?? null;
    this.render();
  }

  private async addSubtask(parentId: string, title: string): Promise<void> {
    if (!this.activeFile) return;
    this.parsedTree = await this.deps.repository.mutateTaskTree(
      this.activeFile,
      (parsed) => {
        const parent = findNodeById(parsed.roots, parentId);
        if (!parent) return false;
        parent.children.push({
          id: "",
          title,
          isCheckbox: true,
          completed: false,
          bullet: parent.bullet,
          indentColumns: parent.indentColumns + 2,
          rawIndent: "",
          lineIndex: -1,
          tags: [],
          comments: [],
          parsedTotalSeconds: 0,
          ownSeconds: 0,
          totalSeconds: 0,
          children: [],
          parentId: parent.id,
        });
        return true;
      }
    );
    this.render();
  }

  private async addComment(taskId: string, text: string): Promise<void> {
    if (!this.activeFile) return;
    this.parsedTree = await this.deps.repository.mutateTaskTree(
      this.activeFile,
      (parsed) => {
        const target = findNodeById(parsed.roots, taskId);
        if (!target) return false;
        target.comments.push({ text, lineIndex: -1, rawIndent: "" });
        return true;
      }
    );
    this.isNotesExpanded = true;
    this.render();
  }

  private async updateComment(
    taskId: string,
    commentIndex: number,
    text: string
  ): Promise<void> {
    if (!this.activeFile) return;
    this.parsedTree = await this.deps.repository.mutateTaskTree(
      this.activeFile,
      (parsed) => {
        const target = findNodeById(parsed.roots, taskId);
        if (!target || !target.comments[commentIndex]) return false;
        target.comments[commentIndex].text = text;
        return true;
      }
    );
    this.render();
  }

  private async deleteComment(taskId: string, commentIndex: number): Promise<void> {
    if (!this.activeFile) return;
    this.parsedTree = await this.deps.repository.mutateTaskTree(
      this.activeFile,
      (parsed) => {
        const target = findNodeById(parsed.roots, taskId);
        if (!target || !target.comments[commentIndex]) return false;
        target.comments.splice(commentIndex, 1);
        return true;
      }
    );
    this.render();
  }
}
