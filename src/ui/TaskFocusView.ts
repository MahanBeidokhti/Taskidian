import { ItemView, Notice, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { ProjectTaskFocusSettings } from "../models/PluginSettings";
import { ParsedTaskTree, TaskNode, TaskTreeUtils } from "../models/TaskNode";
import { ITaskRepository } from "../services/repository/ITaskRepository";
import { ITimeTrackerService } from "../services/timer/ITimeTrackerService";
import { TaskQuickSwitcherModal } from "./TaskQuickSwitcherModal";
import { TimeSummaryModal } from "./TimeSummaryModal";

export const VIEW_TYPE_TASK_FOCUS = "project-task-focus-view";

export class TaskFocusView extends ItemView {
  private readonly repository: ITaskRepository;
  private readonly timerService: ITimeTrackerService;
  private readonly getSettings: () => ProjectTaskFocusSettings;

  private activeFile: TFile | null = null;
  private parsedTree: ParsedTaskTree | null = null;
  private activeTaskId: string | null = null;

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
    this.render();
  }

  async navigateToParent(): Promise<void> {
    const activeTask = this.getActiveTask();
    if (!activeTask || !activeTask.parent) {
      new Notice("Already at a root project.");
      return;
    }
    await this.focusTask(activeTask.parent.id);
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

  private async focusTask(taskId: string): Promise<void> {
    const snapshot = this.timerService.getSnapshot();
    const wasRunning = snapshot.isRunning;

    await this.flushAndSaveCurrentTimer();
    this.timerService.pause();

    this.activeTaskId = taskId;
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

    this.renderTopBar(container);

    if (!this.activeFile) {
      this.renderEmptyState(
        container,
        "No Markdown Note Selected",
        "Open a daily note containing your project tasks to begin focusing."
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

    const body = container.createDiv({ cls: "ptf-focus-body" });
    this.renderBreadcrumbs(body, activeTask);
    this.renderActiveTaskCard(body, activeTask);
    this.renderSubtasksSection(body, activeTask);
    this.renderCommentsSection(body, activeTask);
  }

  private renderTopBar(container: HTMLElement): void {
    const topBar = container.createDiv({ cls: "ptf-topbar" });

    const noteInfo = topBar.createDiv({ cls: "ptf-topbar-note" });
    const fileIcon = noteInfo.createSpan({ cls: "ptf-icon-inline" });
    setIcon(fileIcon, "file-text");
    noteInfo.createSpan({
      text: this.activeFile ? this.activeFile.basename : "No active note",
      cls: "ptf-topbar-filename",
    });

    const actions = topBar.createDiv({ cls: "ptf-topbar-actions" });

    if (this.parsedTree && this.parsedTree.roots.length > 0) {
      const switcherBtn = actions.createEl("button", {
        cls: "ptf-btn ptf-btn-ghost",
        attr: { "aria-label": "Quick switch task" },
      });
      setIcon(switcherBtn, "search");
      switcherBtn.createSpan({ text: "Switch" });
      switcherBtn.addEventListener("click", () => {
        if (!this.parsedTree) return;
        new TaskQuickSwitcherModal(this.app, this.parsedTree.roots, (selected) => {
          void this.focusTask(selected.id);
        }).open();
      });

      const summaryBtn = actions.createEl("button", {
        cls: "ptf-btn ptf-btn-ghost",
        attr: { "aria-label": "Today's time summary" },
      });
      setIcon(summaryBtn, "clock");
      summaryBtn.createSpan({ text: "Summary" });
      summaryBtn.addEventListener("click", () => this.openSummaryModal());
    }

    const refreshBtn = actions.createEl("button", {
      cls: "ptf-btn ptf-btn-icon",
      attr: { "aria-label": "Reload from file" },
    });
    setIcon(refreshBtn, "refresh-cw");
    refreshBtn.addEventListener("click", () => {
      void this.loadFile(this.activeFile, true);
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

  private renderBreadcrumbs(container: HTMLElement, activeTask: TaskNode): void {
    const ancestors = TaskTreeUtils.getAncestors(activeTask);
    const nav = container.createDiv({ cls: "ptf-breadcrumbs" });

    if (ancestors.length === 0) {
      nav.createSpan({ text: "Root Project", cls: "ptf-breadcrumb-root-label" });
      return;
    }

    const upBtn = nav.createEl("button", {
      cls: "ptf-btn ptf-btn-up",
      attr: { "aria-label": "Navigate to parent task" },
    });
    setIcon(upBtn, "arrow-up");
    upBtn.addEventListener("click", () => {
      void this.navigateToParent();
    });

    const trail = nav.createDiv({ cls: "ptf-breadcrumb-trail" });
    ancestors.forEach((ancestor, idx) => {
      const crumb = trail.createEl("button", {
        text: ancestor.text,
        cls: "ptf-breadcrumb-item",
      });
      crumb.addEventListener("click", () => {
        void this.focusTask(ancestor.id);
      });
      if (idx < ancestors.length - 1) {
        trail.createSpan({ text: "›", cls: "ptf-breadcrumb-sep" });
      }
    });
  }

  private renderActiveTaskCard(container: HTMLElement, activeTask: TaskNode): void {
    const card = container.createDiv({ cls: "ptf-active-card" });

    const headerRow = card.createDiv({ cls: "ptf-active-header" });

    const completeBtn = headerRow.createEl("button", {
      cls: `ptf-complete-toggle ${activeTask.completed ? "is-completed" : ""}`,
      attr: {
        "aria-label": activeTask.completed ? "Mark incomplete" : "Mark complete",
      },
    });
    setIcon(completeBtn, activeTask.completed ? "check-square" : "square");
    completeBtn.createSpan({
      text: activeTask.completed ? "Completed" : "Mark Complete",
    });
    completeBtn.addEventListener("click", () => {
      void this.toggleCompletion(activeTask);
    });

    const siblings = TaskTreeUtils.getSiblings(
      activeTask,
      this.parsedTree?.roots ?? []
    );
    const currentIndex = siblings.findIndex((s) => s.id === activeTask.id);

    const siblingNav = headerRow.createDiv({ cls: "ptf-sibling-nav" });
    const prevBtn = siblingNav.createEl("button", {
      cls: "ptf-btn ptf-btn-icon",
      attr: { "aria-label": "Previous sibling task" },
    });
    setIcon(prevBtn, "chevron-left");
    prevBtn.disabled = currentIndex <= 0;
    prevBtn.addEventListener("click", () => {
      if (currentIndex > 0) {
        void this.focusTask(siblings[currentIndex - 1].id);
      }
    });

    siblingNav.createSpan({
      text: `${currentIndex + 1} / ${siblings.length}`,
      cls: "ptf-sibling-counter",
    });

    const nextBtn = siblingNav.createEl("button", {
      cls: "ptf-btn ptf-btn-icon",
      attr: { "aria-label": "Next sibling task" },
    });
    setIcon(nextBtn, "chevron-right");
    nextBtn.disabled = currentIndex === -1 || currentIndex >= siblings.length - 1;
    nextBtn.addEventListener("click", () => {
      if (currentIndex >= 0 && currentIndex < siblings.length - 1) {
        void this.focusTask(siblings[currentIndex + 1].id);
      }
    });

    const titleEl = card.createEl("h1", {
      text: activeTask.text,
      cls: `ptf-active-title ${activeTask.completed ? "is-completed" : ""}`,
    });
    titleEl.setAttribute("title", activeTask.text);

    const timerBar = card.createDiv({ cls: "ptf-timer-bar" });
    const timerReadout = timerBar.createDiv({ cls: "ptf-timer-readout" });

    this.timerValueEl = timerReadout.createDiv({ cls: "ptf-timer-digits" });
    this.timerOwnEl = timerReadout.createDiv({ cls: "ptf-timer-own" });
    this.updateTimerDisplay();

    const timerControls = timerBar.createDiv({ cls: "ptf-timer-controls" });
    const snapshot = this.timerService.getSnapshot();
    const isThisRunning = snapshot.isRunning && snapshot.activeTaskId === activeTask.id;

    const playPauseBtn = timerControls.createEl("button", {
      cls: `ptf-btn ${isThisRunning ? "ptf-btn-warning" : "ptf-btn-primary"}`,
    });
    setIcon(playPauseBtn, isThisRunning ? "pause" : "play");
    playPauseBtn.createSpan({ text: isThisRunning ? "Pause" : "Start" });
    playPauseBtn.addEventListener("click", () => {
      void this.toggleActiveTaskTimer();
    });

    const resetBtn = timerControls.createEl("button", {
      cls: "ptf-btn ptf-btn-ghost",
      attr: { "aria-label": "Reset task own timer" },
    });
    setIcon(resetBtn, "rotate-ccw");
    resetBtn.createSpan({ text: "Reset" });
    resetBtn.addEventListener("click", () => {
      if (!this.parsedTree) return;
      this.timerService.reset(activeTask, this.parsedTree.roots);
      void this.persistTree();
      this.render();
    });
  }

  private updateTimerDisplay(): void {
    const activeTask = this.getActiveTask();
    if (!activeTask || !this.timerValueEl || !this.timerOwnEl) {
      return;
    }

    const totalSec = this.timerService.getDisplayTotalSeconds(activeTask);
    const ownSec = this.timerService.getDisplayOwnSeconds(activeTask);

    this.timerValueEl.setText(TaskTreeUtils.formatDurationHMS(totalSec));
    if (activeTask.children.length > 0) {
      this.timerOwnEl.setText(`Direct: ${TaskTreeUtils.formatDurationHMS(ownSec)} · Rolled up`);
      this.timerOwnEl.show();
    } else {
      this.timerOwnEl.hide();
    }
  }

  private renderSubtasksSection(container: HTMLElement, activeTask: TaskNode): void {
    const section = container.createDiv({ cls: "ptf-section" });
    const header = section.createDiv({ cls: "ptf-section-header" });
    header.createEl("h3", { text: `Subtasks (${activeTask.children.length})` });

    const list = section.createDiv({ cls: "ptf-subtasks-list" });
    if (activeTask.children.length === 0) {
      list.createEl("p", {
        text: "No subtasks yet. Add one below to break this task down.",
        cls: "ptf-muted-hint",
      });
    } else {
      for (const child of activeTask.children) {
        const row = list.createDiv({ cls: "ptf-subtask-row" });

        const checkBtn = row.createEl("button", {
          cls: `ptf-subtask-check ${child.completed ? "is-completed" : ""}`,
          attr: { "aria-label": "Toggle subtask completion" },
        });
        setIcon(checkBtn, child.completed ? "check-square" : "square");
        checkBtn.addEventListener("click", () => {
          void this.toggleCompletion(child);
        });

        const textEl = row.createSpan({
          text: child.text,
          cls: `ptf-subtask-text ${child.completed ? "is-completed" : ""}`,
        });
        textEl.addEventListener("click", () => {
          void this.focusTask(child.id);
        });

        const childTime = this.timerService.getDisplayTotalSeconds(child);
        if (childTime > 0) {
          row.createSpan({
            text: TaskTreeUtils.formatDurationHMS(childTime),
            cls: "ptf-subtask-time",
          });
        }

        const focusBtn = row.createEl("button", {
          cls: "ptf-btn ptf-btn-focus-child",
          attr: { "aria-label": `Focus on ${child.text}` },
        });
        setIcon(focusBtn, "crosshair");
        focusBtn.createSpan({ text: "Focus" });
        focusBtn.addEventListener("click", () => {
          void this.focusTask(child.id);
        });
      }
    }

    const addForm = section.createDiv({ cls: "ptf-add-row" });
    const input = addForm.createEl("input", {
      type: "text",
      placeholder: "Add a subtask...",
      cls: "ptf-input",
    });
    const addBtn = addForm.createEl("button", {
      text: "Add",
      cls: "ptf-btn ptf-btn-primary",
    });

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
      this.render();
    };

    addBtn.addEventListener("click", () => void submitSubtask());
    input.addEventListener("keydown", (evt: KeyboardEvent) => {
      if (evt.key === "Enter") {
        void submitSubtask();
      }
    });
  }

  private renderCommentsSection(container: HTMLElement, activeTask: TaskNode): void {
    const section = container.createDiv({ cls: "ptf-section" });
    const header = section.createDiv({ cls: "ptf-section-header" });
    header.createEl("h3", { text: `Notes & Comments (${activeTask.comments.length})` });

    const list = section.createDiv({ cls: "ptf-comments-list" });
    if (activeTask.comments.length === 0) {
      list.createEl("p", {
        text: "No notes for this task yet.",
        cls: "ptf-muted-hint",
      });
    } else {
      activeTask.comments.forEach((comment, index) => {
        const row = list.createDiv({ cls: "ptf-comment-row" });
        const textEl = row.createSpan({ text: comment, cls: "ptf-comment-text" });

        const actions = row.createDiv({ cls: "ptf-comment-actions" });
        const editBtn = actions.createEl("button", {
          cls: "ptf-btn ptf-btn-icon",
          attr: { "aria-label": "Edit comment" },
        });
        setIcon(editBtn, "pencil");

        const deleteBtn = actions.createEl("button", {
          cls: "ptf-btn ptf-btn-icon",
          attr: { "aria-label": "Delete comment" },
        });
        setIcon(deleteBtn, "trash-2");

        editBtn.addEventListener("click", () => {
          row.empty();
          const editInput = row.createEl("input", {
            type: "text",
            value: comment,
            cls: "ptf-input",
          });
          const saveBtn = row.createEl("button", {
            text: "Save",
            cls: "ptf-btn ptf-btn-primary",
          });

          const saveEdit = async (): Promise<void> => {
            const updated = editInput.value.trim();
            if (updated) {
              activeTask.comments[index] = updated;
              await this.persistTree();
            }
            this.render();
          };

          saveBtn.addEventListener("click", () => void saveEdit());
          editInput.addEventListener("keydown", (evt: KeyboardEvent) => {
            if (evt.key === "Enter") void saveEdit();
            if (evt.key === "Escape") this.render();
          });
          editInput.focus();
        });

        deleteBtn.addEventListener("click", () => {
          activeTask.comments.splice(index, 1);
          void this.persistTree().then(() => this.render());
        });

        void textEl;
      });
    }

    const addForm = section.createDiv({ cls: "ptf-add-row" });
    const input = addForm.createEl("input", {
      type: "text",
      placeholder: "Add a note or comment...",
      cls: "ptf-input",
    });
    const addBtn = addForm.createEl("button", {
      text: "Add Note",
      cls: "ptf-btn ptf-btn-secondary",
    });

    const submitComment = async (): Promise<void> => {
      const value = input.value.trim();
      if (!value) return;
      activeTask.comments.push(value);
      await this.persistTree();
      this.render();
    };

    addBtn.addEventListener("click", () => void submitComment());
    input.addEventListener("keydown", (evt: KeyboardEvent) => {
      if (evt.key === "Enter") {
        void submitComment();
      }
    });
  }

  private async toggleCompletion(task: TaskNode): Promise<void> {
    task.isCheckbox = true;
    task.completed = !task.completed;
    await this.persistTree();
    this.render();
  }
}
