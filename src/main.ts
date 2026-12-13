import { MarkdownView, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { DEFAULT_SETTINGS, ProjectTaskFocusSettings } from "./models/PluginSettings";
import { MarkdownTreeParser } from "./services/markdown/MarkdownTreeParser";
import { MarkdownTreeWriter } from "./services/markdown/MarkdownTreeWriter";
import { ObsidianTaskRepository } from "./services/repository/ObsidianTaskRepository";
import { TimeTrackerService } from "./services/timer/TimeTrackerService";
import { ProjectTaskFocusSettingTab, SettingsHost } from "./ui/SettingsTab";
import { TaskFocusView, VIEW_TYPE_TASK_FOCUS } from "./ui/TaskFocusView";

export default class ProjectTaskFocusPlugin extends Plugin implements SettingsHost {
  settings: ProjectTaskFocusSettings = { ...DEFAULT_SETTINGS };

  private repository!: ObsidianTaskRepository;
  private timerService!: TimeTrackerService;

  async onload(): Promise<void> {
    await this.loadSettings();

    const parser = new MarkdownTreeParser();
    const writer = new MarkdownTreeWriter();
    this.repository = new ObsidianTaskRepository(this.app, parser, writer);
    this.timerService = new TimeTrackerService(this.settings.autoSaveIntervalSeconds);

    this.registerView(
      VIEW_TYPE_TASK_FOCUS,
      (leaf: WorkspaceLeaf) =>
        new TaskFocusView(leaf, this.repository, this.timerService, () => this.settings)
    );

    this.addRibbonIcon("target", "Open Project Task Focus", () => {
      void this.activateFocusView();
    });

    this.addCommand({
      id: "open-task-focus-active-file",
      name: "Open Task Focus for Active File",
      callback: () => {
        void this.activateFocusView();
      },
    });

    this.addCommand({
      id: "toggle-active-task-timer",
      name: "Toggle Active Task Timer",
      callback: () => {
        const view = this.getFocusView();
        if (!view) {
          new Notice("Open Project Task Focus view first.");
          return;
        }
        void view.toggleActiveTaskTimer();
      },
    });

    this.addCommand({
      id: "show-daily-time-summary",
      name: "Show Daily Time Summary",
      callback: () => {
        const view = this.getFocusView();
        if (!view) {
          new Notice("Open Project Task Focus view first.");
          return;
        }
        view.openSummaryModal();
      },
    });

    this.addCommand({
      id: "navigate-to-parent-task",
      name: "Navigate to Parent Task",
      callback: () => {
        const view = this.getFocusView();
        if (!view) {
          new Notice("Open Project Task Focus view first.");
          return;
        }
        void view.navigateToParent();
      },
    });

    this.addSettingTab(new ProjectTaskFocusSettingTab(this.app, this));

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (!this.settings.followActiveNote || !leaf) {
          return;
        }
        if (leaf.view instanceof MarkdownView && leaf.view.file) {
          const focusView = this.getFocusView();
          if (focusView) {
            void focusView.loadFile(leaf.view.file, false);
          }
        }
      })
    );

    this.registerEvent(
      this.app.vault.on("modify", (abstractFile) => {
        if (this.repository.isWritingInternally()) {
          return;
        }
        if (abstractFile instanceof TFile && abstractFile.extension === "md") {
          const focusView = this.getFocusView();
          if (focusView) {
            void focusView.handleExternalFileModify(abstractFile);
          }
        }
      })
    );
  }

  onunload(): void {
    this.timerService.destroy();
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<ProjectTaskFocusSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(loaded ?? {}) };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  async onSettingsChanged(): Promise<void> {
    this.timerService.setAutoSaveInterval(this.settings.autoSaveIntervalSeconds);
    const focusView = this.getFocusView();
    if (focusView) {
      const active = this.app.workspace.getActiveFile();
      if (active && active.extension === "md") {
        await focusView.loadFile(active, true);
      }
    }
  }

  private getFocusView(): TaskFocusView | null {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_TASK_FOCUS);
    if (leaves.length === 0) {
      return null;
    }
    const view = leaves[0].view;
    return view instanceof TaskFocusView ? view : null;
  }

  private async activateFocusView(): Promise<void> {
    const activeFile = this.app.workspace.getActiveFile();
    const { workspace } = this.app;

    let leaf = workspace.getLeavesOfType(VIEW_TYPE_TASK_FOCUS)[0];
    if (!leaf) {
      const newLeaf = workspace.getLeaf("tab");
      await newLeaf.setViewState({
        type: VIEW_TYPE_TASK_FOCUS,
        active: true,
      });
      leaf = newLeaf;
    }

    await workspace.revealLeaf(leaf);

    const view = leaf.view;
    if (view instanceof TaskFocusView && activeFile && activeFile.extension === "md") {
      await view.loadFile(activeFile, false);
    }
  }
}
