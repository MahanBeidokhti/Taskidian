import { ItemView, Notice, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { ProjectTaskFocusSettings } from "../models/PluginSettings";
import { ParsedTaskTree, TaskNode, TaskTreeUtils } from "../models/TaskNode";
import { ITaskRepository } from "../services/repository/ITaskRepository";
import { ITimeTrackerService } from "../services/timer/ITimeTrackerService";
import { TaskQuickSwitcherModal } from "./TaskQuickSwitcherModal";
import { TimeSummaryModal } from "./TimeSummaryModal";

export const VIEW_TYPE_TASK_FOCUS = "project-task-focus-view";

type TransitionDirection = "none" | "drill-down" | "zoom-up" | "next" | "prev";

export class TaskFocusView extends ItemView {
  private readonly repository: ITaskRepository;
  private readonly timerService: ITimeTrackerService;
  private readonly getSettings: () => ProjectTaskFocusSettings;

  private activeFile: TFile | null = null;
  private parsedTree: ParsedTaskTree | null = null;
  private activeTaskId: string | null = null;
  private isTreeDrawerOpen = false;
  private isNotesExpanded = false;
  private pendingTransition: TransitionDirection = "none";

  private timerValueEl: HTMLElement | null = null;
  private timerOwnEl: HTMLElement | null = null;
  private unsubscribeTick: (() => void) | null = null;
  private unsubscribeAutoSave: (() => void) | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    repository: ITaskRepository,
    timerService: ITimeTrackerService,
    getSettings: () => ProjectTaskFocusSettings
  ) {
    super(leaf);
    this.repository = repository;
    this.timerService = timerService;
    this.getSettings = getSettings;
  }

  getViewType(): string {
    return VIEW_TYPE_TASK_FOCUS;
  }

  getDisplayText(): string {
    return "Project Task Focus";
  }

  getIcon(): string {
    return "target";
  }

  async onOpen(): Promise<void> {
    this.unsubscribeTick = this.timerService.onTick(() => {
      this.updateTimerDisplay();
    });

    this.unsubscribeAutoSave = this.timerService.onAutoSave(() => {
      void this.flushAndSaveCurrentTimer();
    });

    await this.syncWithActiveMarkdownFile();
  }

  async onClose(): Promise<void> {
    await this.flushAndSaveCurrentTimer();
    this.timerService.pause();
    this.unsubscribeTick?.();
    this.unsubscribeAutoSave?.();
    this.contentEl.empty();
  }

  async loadFile(file: TFile | null, preserveSelection = true): Promise<void> {
    if (this.activeFile && this.activeFile.path !== file?.path) {
      await this.flushAndSaveCurrentTimer();
      this.timerService.pause();
    }

    const previousTextPath =
      preserveSelection && this.parsedTree && this.activeTaskId
        ? this.getActiveTextPath()
        : null;

    this.activeFile = file;
    if (!file) {
      this.parsedTree = null;
      this.activeTaskId = null;
      this.render();
      return;
    }

    try {
      const settings = this.getSettings();
      const parsed = await this.repository.loadTree(file, settings);
      this.timerService.recalculateRollups(parsed.roots);
      this.parsedTree = parsed;

      if (parsed.roots.length === 0) {
        this.activeTaskId = null;
      } else if (previousTextPath) {
        const matched = TaskTreeUtils.findByTextPath(parsed.roots, previousTextPath);
        this.activeTaskId = matched ? matched.id : parsed.roots[0].id;
      } else if (
        this.activeTaskId &&
        TaskTreeUtils.findById(parsed.roots, this.activeTaskId)
      ) {
        // Keep existing ID
      } else {
        this.activeTaskId = parsed.roots[0].id;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      new Notice(`Failed to parse tasks: ${message}`);
      this.parsedTree = null;
      this.activeTaskId = null;
    }

    this.pendingTransition = "none";
    this.render();
  }

  async handleExternalFileModify(file: TFile): Promise<void> {
    if (!this.activeFile || this.activeFile.path !== file.path) {
      return;
    }
    await this.loadFile(file, true);
  }

  async toggleActiveTaskTimer(): Promise<void> {
    const activeTask = this.getActiveTask();
    if (!activeTask) {
      new Notice("No active task selected.");
      return;
    }
    const snapshot = this.timerService.getSnapshot();
    if (snapshot.isRunning && snapshot.activeTaskId === activeTask.id) {
      this.timerService.pause();
      await this.flushAndSaveCurrentTimer();
    } else {
      await this.flushAndSaveCurrentTimer();
      this.timerService.start(activeTask.id);
    }
    this.pendingTransition = "none";
    this.render();
  }

  async navigateToParent(): Promise<void> {
    const activeTask = this.getActiveTask();
    if (!activeTask || !activeTask.parent) {
      new Notice("Already at a top-level project.");
      return;
    }
    await this.focusTask(activeTask.parent.id, "zoom-up");
  }

  openSummaryModal(): void {
    if (!this.activeFile || !this.parsedTree) {
      new Notice("Open a note with tasks first.");
      return;
    }
    new TimeSummaryModal(
      this.app,
      this.activeFile.basename,
      this.parsedTree.roots,
      this.timerService
    ).open();
  }

  private async syncWithActiveMarkdownFile(): Promise<void> {
    const active = this.app.workspace.getActiveFile();
    if (active && active.extension === "md") {
      await this.loadFile(active, false);
    } else {
      this.render();
    }
  }

  private getActiveTask(): TaskNode | null {
    if (!this.parsedTree || !this.activeTaskId) {
      return null;
    }
    return TaskTreeUtils.findById(this.parsedTree.roots, this.activeTaskId);
  }

  private getActiveTextPath(): string[] | null {
    const active = this.getActiveTask();
    return active ? TaskTreeUtils.getTextPath(active) : null;
  }

  private async focusTask(
    taskId: string,
    direction: TransitionDirection = "drill-down"
  ): Promise<void> {
    if (taskId === this.activeTaskId) {
      return;
    }
    const snapshot = this.timerService.getSnapshot();
    const wasRunning = snapshot.isRunning;

    await this.flushAndSaveCurrentTimer();
    this.timerService.pause();

    this.activeTaskId = taskId;
    this.pendingTransition = direction;

    const nextTask = this.getActiveTask();
    this.isNotesExpanded = Boolean(nextTask && nextTask.comments.length > 0);

    if (wasRunning) {
      this.timerService.start(taskId);
    }
    this.render();
  }

  private async flushAndSaveCurrentTimer(): Promise<void> {
    if (!this.activeFile || !this.parsedTree) {
      return;
    }
    const snapshot = this.timerService.getSnapshot();
    if (!snapshot.activeTaskId) {
      return;
    }
    const targetTask = TaskTreeUtils.findById(
      this.parsedTree.roots,
      snapshot.activeTaskId
    );
    if (!targetTask) {
      return;
    }
    const added = this.timerService.flushToTask(targetTask, this.parsedTree.roots);
    if (added > 0) {
      await this.persistTree();
    }
  }

  private async persistTree(): Promise<void> {
    if (!this.activeFile || !this.parsedTree) {
      return;
    }
    await this.repository.saveTree(
      this.activeFile,
      this.parsedTree.roots,
      this.getSettings()
    );
  }

  private render(): void {
    const container = this.contentEl;
    container.empty();
    container.addClass("ptf-view-root");
    this.timerValueEl = null;
    this.timerOwnEl = null;

    this.renderMinimalTopBar(container);

    if (!this.activeFile) {
      this.renderEmptyState(
        container,
        "No Note Active",
        "Open a daily note containing your project tasks to enter focus mode."
      );
      return;
    }

    if (!this.parsedTree || !this.parsedTree.foundHeading) {
      this.renderEmptyState(
        container,
        `Heading "${this.getSettings().targetHeading}" Not Found`,
        `Add "${this.getSettings().targetHeading}" to "${this.activeFile.basename}" or update the target heading in settings.`
      );
      return;
    }

    const activeTask = this.getActiveTask();
    if (!activeTask) {
      this.renderEmptyState(
        container,
        "No Tasks Under Heading",
        `Add a bullet or checkbox item under "${this.getSettings().targetHeading}" in "${this.activeFile.basename}".`
      );
      return;
    }

    const shell = container.createDiv({ cls: "ptf-workspace-shell" });

    if (this.isTreeDrawerOpen) {
      this.renderHierarchyDrawer(shell, this.parsedTree.roots, activeTask);
    }

    const transitionClass =
      this.pendingTransition !== "none" ? `ptf-anim-${this.pendingTransition}` : "";
    this.pendingTransition = "none";

    const stage = shell.createDiv({ cls: `ptf-focus-stage ${transitionClass}` });
    this.renderAncestorStack(stage, activeTask);
    this.renderHeroTask(stage, activeTask);
    this.renderSubtasksSection(stage, activeTask);
    this.renderCommentsSection(stage, activeTask);
  }

  private renderMinimalTopBar(container: HTMLElement): void {
    const topBar = container.createDiv({ cls: "ptf-topbar" });

    const left = topBar.createDiv({ cls: "ptf-topbar-left" });
    if (this.parsedTree && this.parsedTree.roots.length > 0) {
      const treeBtn = left.createEl("button", {
        cls: `ptf-icon-btn ${this.isTreeDrawerOpen ? "is-active" : ""}`,
        attr: { "aria-label": "Toggle task hierarchy map" },
      });
      setIcon(treeBtn, "list-tree");
      treeBtn.addEventListener("click", () => {
        this.isTreeDrawerOpen = !this.isTreeDrawerOpen;
        this.pendingTransition = "none";
        this.render();
      });
    }

    const notePill = left.createDiv({ cls: "ptf-note-pill" });
    const fileIcon = notePill.createSpan({ cls: "ptf-icon-inline" });
    setIcon(fileIcon, "file-text");
    notePill.createSpan({
      text: this.activeFile ? this.activeFile.basename : "No active note",
      cls: "ptf-note-name",
    });

    const right = topBar.createDiv({ cls: "ptf-topbar-right" });
    if (this.parsedTree && this.parsedTree.roots.length > 0) {
      const switcherBtn = right.createEl("button", {
        cls: "ptf-icon-btn",
        attr: { "aria-label": "Quick switch task" },
      });
      setIcon(switcherBtn, "search");
      switcherBtn.addEventListener("click", () => {
        if (!this.parsedTree) return;
        new TaskQuickSwitcherModal(this.app, this.parsedTree.roots, (selected) => {
          void this.focusTask(selected.id, "drill-down");
        }).open();
      });

      const summaryBtn = right.createEl("button", {
        cls: "ptf-icon-btn",
        attr: { "aria-label": "Today's time summary" },
      });
      setIcon(summaryBtn, "bar-chart-2");
      summaryBtn.addEventListener("click", () => this.openSummaryModal());
    }

    const refreshBtn = right.createEl("button", {
      cls: "ptf-icon-btn",
      attr: { "aria-label": "Sync from note" },
    });
    setIcon(refreshBtn, "refresh-cw");
    refreshBtn.addEventListener("click", () => {
      void this.loadFile(this.activeFile, true);
    });
  }

  private renderHierarchyDrawer(
    shell: HTMLElement,
    roots: TaskNode[],
    activeTask: TaskNode
  ): void {
    const drawer = shell.createDiv({ cls: "ptf-tree-drawer" });
    const drawerHeader = drawer.createDiv({ cls: "ptf-tree-drawer-header" });
    drawerHeader.createSpan({ text: "Task Hierarchy", cls: "ptf-tree-drawer-title" });

    const closeBtn = drawerHeader.createEl("button", {
      cls: "ptf-icon-btn",
      attr: { "aria-label": "Close hierarchy map" },
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => {
      this.isTreeDrawerOpen = false;
      this.pendingTransition = "none";
      this.render();
    });

    const treeContainer = drawer.createDiv({ cls: "ptf-tree-list" });
    const activeAncestorIds = new Set(
      TaskTreeUtils.getAncestors(activeTask).map((a) => a.id)
    );

    const renderBranch = (nodes: TaskNode[], depth: number): void => {
      for (const node of nodes) {
        const isCurrent = node.id === activeTask.id;
        const isAncestor = activeAncestorIds.has(node.id);

        const item = treeContainer.createDiv({
          cls: `ptf-tree-node ${isCurrent ? "is-current" : ""} ${
            isAncestor ? "is-ancestor" : ""
          } ${node.completed ? "is-completed" : ""}`,
        });
        item.style.paddingLeft = `${depth * 16 + 10}px`;

        if (depth > 0) {
          const guide = item.createSpan({ cls: "ptf-tree-branch-mark" });
          guide.setText("└");
        }

        const dot = item.createSpan({
          cls: `ptf-tree-dot ${node.children.length > 0 ? "has-children" : ""}`,
        });
        void dot;

        const label = item.createSpan({ text: node.text, cls: "ptf-tree-label" });
        label.setAttribute("dir", "auto");

        const totalSec = this.timerService.getDisplayTotalSeconds(node);
        if (totalSec > 0) {
          item.createSpan({
            text: TaskTreeUtils.formatDurationCompact(totalSec),
            cls: "ptf-tree-time",
          });
        }

        item.addEventListener("click", () => {
          const dir: TransitionDirection = isAncestor ? "zoom-up" : "drill-down";
          void this.focusTask(node.id, dir);
        });

        if (node.children.length > 0) {
          renderBranch(node.children, depth + 1);
        }
      }
    };

    renderBranch(roots, 0);
  }

  private renderAncestorStack(stage: HTMLElement, activeTask: TaskNode): void {
    const ancestors = TaskTreeUtils.getAncestors(activeTask);
    const stackEl = stage.createDiv({ cls: "ptf-ancestor-stack" });

    if (ancestors.length === 0) {
      const rootBadge = stackEl.createDiv({ cls: "ptf-root-pill" });
      const icon = rootBadge.createSpan({ cls: "ptf-icon-inline" });
      setIcon(icon, "folder-kanban");
      rootBadge.createSpan({ text: this.getSettings().targetHeading });
      return;
    }

    ancestors.forEach((ancestor, idx) => {
      const row = stackEl.createEl("button", {
        cls: "ptf-ancestor-row",
        attr: { "aria-label": `Zoom out to ${ancestor.text}` },
      });
      row.style.marginLeft = `${idx * 14}px`;

      const iconWrap = row.createSpan({ cls: "ptf-ancestor-icon" });
      setIcon(iconWrap, idx === ancestors.length - 1 ? "corner-left-up" : "chevron-up");

      const textSpan = row.createSpan({
        text: ancestor.text,
        cls: `ptf-ancestor-text ${ancestor.completed ? "is-completed" : ""}`,
      });
      textSpan.setAttribute("dir", "auto");

      row.addEventListener("click", () => {
        void this.focusTask(ancestor.id, "zoom-up");
      });
    });
  }

  private renderHeroTask(stage: HTMLElement, activeTask: TaskNode): void {
    const hero = stage.createDiv({ cls: "ptf-hero" });

    const titleRow = hero.createDiv({ cls: "ptf-hero-title-row" });

    const heroCheck = titleRow.createEl("button", {
      cls: `ptf-hero-checkbox ${activeTask.completed ? "is-checked" : ""}`,
      attr: {
        "aria-label": activeTask.completed ? "Mark incomplete" : "Mark complete",
      },
    });
    if (activeTask.completed) {
      setIcon(heroCheck, "check");
    }
    heroCheck.addEventListener("click", () => {
      void this.toggleCompletion(activeTask);
    });

    const titleEl = titleRow.createEl("h1", {
      text: activeTask.text,
      cls: `ptf-hero-title ${activeTask.completed ? "is-completed" : ""}`,
    });
    titleEl.setAttribute("dir", "auto");

    // Progress bar if task has subtasks
    if (activeTask.children.length > 0) {
      const { total, completed } = TaskTreeUtils.countDescendants(activeTask);
      const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

      const progressWrap = hero.createDiv({ cls: "ptf-progress-wrap" });
      const progressTrack = progressWrap.createDiv({ cls: "ptf-progress-track" });
      const progressFill = progressTrack.createDiv({ cls: "ptf-progress-fill" });
      progressFill.style.width = `${pct}%`;

      progressWrap.createSpan({
        text: `${completed}/${total} done`,
        cls: "ptf-progress-label",
      });
    }

    // Compact action strip: Timer pill + Sibling stepper
    const controlStrip = hero.createDiv({ cls: "ptf-control-strip" });

    const snapshot = this.timerService.getSnapshot();
    const isRunningHere = snapshot.isRunning && snapshot.activeTaskId === activeTask.id;

    const timerPill = controlStrip.createDiv({
      cls: `ptf-timer-pill ${isRunningHere ? "is-running" : ""}`,
    });

    const playBtn = timerPill.createEl("button", {
      cls: "ptf-timer-play-btn",
      attr: { "aria-label": isRunningHere ? "Pause timer" : "Start timer" },
    });
    setIcon(playBtn, isRunningHere ? "pause" : "play");
    playBtn.addEventListener("click", () => {
      void this.toggleActiveTaskTimer();
    });

    const timerDigitsWrap = timerPill.createDiv({ cls: "ptf-timer-digits-wrap" });
    this.timerValueEl = timerDigitsWrap.createSpan({ cls: "ptf-timer-digits" });
    this.timerOwnEl = timerDigitsWrap.createSpan({ cls: "ptf-timer-own" });
    this.updateTimerDisplay();

    const resetBtn = timerPill.createEl("button", {
      cls: "ptf-timer-reset-btn",
      attr: { "aria-label": "Reset direct time" },
    });
    setIcon(resetBtn, "rotate-ccw");
    resetBtn.addEventListener("click", () => {
      if (!this.parsedTree) return;
      this.timerService.reset(activeTask, this.parsedTree.roots);
      void this.persistTree();
      this.pendingTransition = "none";
      this.render();
    });

    // Sibling navigation stepper
    const siblings = TaskTreeUtils.getSiblings(
      activeTask,
      this.parsedTree?.roots ?? []
    );
    const currentIndex = siblings.findIndex((s) => s.id === activeTask.id);

    if (siblings.length > 1) {
      const stepper = controlStrip.createDiv({ cls: "ptf-sibling-stepper" });

      const prevBtn = stepper.createEl("button", {
        cls: "ptf-icon-btn",
        attr: { "aria-label": "Previous sibling" },
      });
      setIcon(prevBtn, "chevron-left");
      prevBtn.disabled = currentIndex <= 0;
      prevBtn.addEventListener("click", () => {
        if (currentIndex > 0) {
          void this.focusTask(siblings[currentIndex - 1].id, "prev");
        }
      });

      stepper.createSpan({
        text: `${currentIndex + 1} / ${siblings.length}`,
        cls: "ptf-stepper-count",
      });

      const nextBtn = stepper.createEl("button", {
        cls: "ptf-icon-btn",
        attr: { "aria-label": "Next sibling" },
      });
      setIcon(nextBtn, "chevron-right");
      nextBtn.disabled = currentIndex === -1 || currentIndex >= siblings.length - 1;
      nextBtn.addEventListener("click", () => {
        if (currentIndex >= 0 && currentIndex < siblings.length - 1) {
          void this.focusTask(siblings[currentIndex + 1].id, "next");
        }
      });
    }
  }

  private updateTimerDisplay(): void {
    const activeTask = this.getActiveTask();
    if (!activeTask || !this.timerValueEl || !this.timerOwnEl) {
      return;
    }

    const totalSec = this.timerService.getDisplayTotalSeconds(activeTask);
    const ownSec = this.timerService.getDisplayOwnSeconds(activeTask);

    this.timerValueEl.setText(TaskTreeUtils.formatDurationHMS(totalSec));
    if (activeTask.children.length > 0 && totalSec !== ownSec) {
      this.timerOwnEl.setText(`direct ${TaskTreeUtils.formatDurationCompact(ownSec)}`);
      this.timerOwnEl.show();
    } else {
      this.timerOwnEl.hide();
    }
  }

  private renderSubtasksSection(stage: HTMLElement, activeTask: TaskNode): void {
    const section = stage.createDiv({ cls: "ptf-subtasks-section" });

    if (activeTask.children.length > 0) {
      const list = section.createDiv({ cls: "ptf-subtasks-tree" });

      for (const child of activeTask.children) {
        const card = list.createDiv({
          cls: `ptf-subtask-card ${child.completed ? "is-completed" : ""}`,
        });

        // Checkbox button (stops propagation so clicking it only checks/unchecks)
        const checkBtn = card.createEl("button", {
          cls: `ptf-subtask-checkbox ${child.completed ? "is-checked" : ""}`,
          attr: { "aria-label": "Toggle subtask completion" },
        });
        if (child.completed) {
          setIcon(checkBtn, "check");
        }
        checkBtn.addEventListener("click", (evt: MouseEvent) => {
          evt.stopPropagation();
          void this.toggleCompletion(child);
        });

        // Main clickable body -> drills down into this subtask
        const body = card.createDiv({ cls: "ptf-subtask-body" });
        const title = body.createSpan({
          text: child.text,
          cls: "ptf-subtask-title",
        });
        title.setAttribute("dir", "auto");

        // Nested children preview badges
        if (child.children.length > 0) {
          const metaRow = body.createDiv({ cls: "ptf-subtask-meta" });
          const { total, completed } = TaskTreeUtils.countDescendants(child);
          const subBadge = metaRow.createSpan({ cls: "ptf-subtask-badge" });
          const branchIcon = subBadge.createSpan({ cls: "ptf-icon-inline" });
          setIcon(branchIcon, "git-branch");
          subBadge.createSpan({ text: `${completed}/${total} nested` });

          // Show up to 2 direct grandchildren as subtle indented hints
          const previewItems = child.children.slice(0, 2);
          for (const grand of previewItems) {
            const hint = body.createDiv({
              cls: `ptf-grandchild-hint ${grand.completed ? "is-completed" : ""}`,
            });
            hint.setAttribute("dir", "auto");
            hint.createSpan({ text: "└", cls: "ptf-grandchild-branch" });
            hint.createSpan({ text: grand.text });
          }
          if (child.children.length > 2) {
            body.createDiv({
              text: `+${child.children.length - 2} more...`,
              cls: "ptf-grandchild-more",
            });
          }
        }

        const right = card.createDiv({ cls: "ptf-subtask-right" });
        const childTime = this.timerService.getDisplayTotalSeconds(child);
        if (childTime > 0) {
          right.createSpan({
            text: TaskTreeUtils.formatDurationCompact(childTime),
            cls: "ptf-subtask-time-pill",
          });
        }

        const drillIcon = right.createSpan({
          cls: "ptf-subtask-drill-arrow",
          attr: { "aria-label": "Focus on subtask" },
        });
        setIcon(drillIcon, "arrow-right");

        card.addEventListener("click", () => {
          void this.focusTask(child.id, "drill-down");
        });
      }
    }

    // Sleek inline quick-add bar
    const addBar = section.createDiv({ cls: "ptf-quick-add" });
    const plusIcon = addBar.createSpan({ cls: "ptf-quick-add-icon" });
    setIcon(plusIcon, "plus");

    const input = addBar.createEl("input", {
      type: "text",
      placeholder: "Add a subtask and press Enter...",
      cls: "ptf-quick-add-input",
    });
    input.setAttribute("dir", "auto");

    const submitSubtask = async (): Promise<void> => {
      const value = input.value.trim();
      if (!value || !this.parsedTree) return;

      const indentUnit = this.parsedTree.detectedIndentUnit || "  ";
      const newChild: TaskNode = {
        id: "",
        text: value,
        completed: false,
        isCheckbox: true,
        ownSeconds: 0,
        totalSeconds: 0,
        comments: [],
        children: [],
        parent: activeTask,
        rawIndent: `${activeTask.rawIndent}${indentUnit}`,
        bulletMarker: activeTask.bulletMarker,
      };
      activeTask.children.push(newChild);
      TaskTreeUtils.assignIds(this.parsedTree.roots);
      this.timerService.recalculateRollups(this.parsedTree.roots);
      await this.persistTree();
      this.pendingTransition = "none";
      this.render();
    };

    input.addEventListener("keydown", (evt: KeyboardEvent) => {
      if (evt.key === "Enter") {
        void submitSubtask();
      }
    });
  }

  private renderCommentsSection(stage: HTMLElement, activeTask: TaskNode): void {
    const section = stage.createDiv({ cls: "ptf-notes-section" });

    const toggleHeader = section.createEl("button", {
      cls: "ptf-notes-toggle",
    });
    const chevron = toggleHeader.createSpan({ cls: "ptf-icon-inline" });
    setIcon(chevron, this.isNotesExpanded ? "chevron-down" : "chevron-right");
    toggleHeader.createSpan({
      text:
        activeTask.comments.length > 0
          ? `Notes (${activeTask.comments.length})`
          : "Add a note",
    });

    toggleHeader.addEventListener("click", () => {
      this.isNotesExpanded = !this.isNotesExpanded;
      this.pendingTransition = "none";
      this.render();
    });

    if (!this.isNotesExpanded) {
      return;
    }

    const body = section.createDiv({ cls: "ptf-notes-body" });

    if (activeTask.comments.length > 0) {
      const list = body.createDiv({ cls: "ptf-comments-list" });
      activeTask.comments.forEach((comment, index) => {
        const row = list.createDiv({ cls: "ptf-comment-row" });
        const textEl = row.createSpan({ text: comment, cls: "ptf-comment-text" });
        textEl.setAttribute("dir", "auto");

        const actions = row.createDiv({ cls: "ptf-comment-actions" });
        const editBtn = actions.createEl("button", {
          cls: "ptf-icon-btn",
          attr: { "aria-label": "Edit note" },
        });
        setIcon(editBtn, "pencil");

        const deleteBtn = actions.createEl("button", {
          cls: "ptf-icon-btn",
          attr: { "aria-label": "Delete note" },
        });
        setIcon(deleteBtn, "trash-2");

        editBtn.addEventListener("click", () => {
          row.empty();
          const editInput = row.createEl("input", {
            type: "text",
            value: comment,
            cls: "ptf-inline-edit-input",
          });
          editInput.setAttribute("dir", "auto");

          const saveEdit = async (): Promise<void> => {
            const updated = editInput.value.trim();
            if (updated) {
              activeTask.comments[index] = updated;
              await this.persistTree();
            }
            this.pendingTransition = "none";
            this.render();
          };

          editInput.addEventListener("keydown", (evt: KeyboardEvent) => {
            if (evt.key === "Enter") void saveEdit();
            if (evt.key === "Escape") {
              this.pendingTransition = "none";
              this.render();
            }
          });
          editInput.addEventListener("blur", () => void saveEdit());
          editInput.focus();
        });

        deleteBtn.addEventListener("click", () => {
          activeTask.comments.splice(index, 1);
          void this.persistTree().then(() => {
            this.pendingTransition = "none";
            this.render();
          });
        });
      });
    }

    const addBar = body.createDiv({ cls: "ptf-quick-add ptf-quick-add-note" });
    const noteIcon = addBar.createSpan({ cls: "ptf-quick-add-icon" });
    setIcon(noteIcon, "message-square-plus");

    const input = addBar.createEl("input", {
      type: "text",
      placeholder: "Write a note and press Enter...",
      cls: "ptf-quick-add-input",
    });
    input.setAttribute("dir", "auto");

    const submitComment = async (): Promise<void> => {
      const value = input.value.trim();
      if (!value) return;
      activeTask.comments.push(value);
      await this.persistTree();
      this.pendingTransition = "none";
      this.render();
    };

    input.addEventListener("keydown", (evt: KeyboardEvent) => {
      if (evt.key === "Enter") {
        void submitComment();
      }
    });
  }

  private renderEmptyState(
    container: HTMLElement,
    title: string,
    description: string
  ): void {
    const empty = container.createDiv({ cls: "ptf-empty-state" });
    const iconEl = empty.createDiv({ cls: "ptf-empty-icon" });
    setIcon(iconEl, "target");
    empty.createEl("h3", { text: title });
    empty.createEl("p", { text: description });
  }

  private async toggleCompletion(task: TaskNode): Promise<void> {
    task.isCheckbox = true;
    task.completed = !task.completed;
    await this.persistTree();
    this.pendingTransition = "none";
    this.render();
  }
}
