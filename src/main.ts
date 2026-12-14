import { Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { DEFAULT_SETTINGS, PluginSettings } from "./models/PluginSettings";
import { ITimeAnalyticsService } from "./services/analytics/ITimeAnalyticsService";
import { TimeAnalyticsService } from "./services/analytics/TimeAnalyticsService";
import { MarkdownTreeParser } from "./services/markdown/MarkdownTreeParser";
import { MarkdownTreeWriter } from "./services/markdown/MarkdownTreeWriter";
import { ITaskRepository } from "./services/repository/ITaskRepository";
import { ObsidianTaskRepository } from "./services/repository/ObsidianTaskRepository";
import { ITimeTrackerService } from "./services/timer/ITimeTrackerService";
import { TimeTrackerService } from "./services/timer/TimeTrackerService";
import { SettingsTab } from "./ui/SettingsTab";
import {
  TaskFocusView,
  VIEW_TYPE_PROJECT_TASK_FOCUS,
} from "./ui/TaskFocusView";
import { TimeSummaryModal } from "./ui/TimeSummaryModal";

export default class ProjectTaskFocusPlugin extends Plugin {
  public settings: PluginSettings = { ...DEFAULT_SETTINGS };

  private parser!: MarkdownTreeParser;
  private writer!: MarkdownTreeWriter;
  private repository!: ITaskRepository;
  private timeTracker!: ITimeTrackerService;
  private analyticsService!: ITimeAnalyticsService;
  private modifyDebounceTimer: number | null = null;

  public async onload(): Promise<void> {
    await this.loadSettings();

    const getSettings = (): PluginSettings => this.settings;
    this.parser = new MarkdownTreeParser();
    this.writer = new MarkdownTreeWriter();
    this.repository = new ObsidianTaskRepository(
      this.app,
      getSettings,
      this.parser,
      this.writer
    );
    this.timeTracker = new TimeTrackerService(
      this.app,
      this.repository,
      getSettings
    );
    this.analyticsService = new TimeAnalyticsService(
      this.app,
      getSettings,
      this.parser
    );

    this.registerView(
      VIEW_TYPE_PROJECT_TASK_FOCUS,
      (leaf: WorkspaceLeaf) =>
        new TaskFocusView(leaf, {
          repository: this.repository,
          timeTracker: this.timeTracker,
          analyticsService: this.analyticsService,
          getSettings,
        })
    );

    this.addRibbonIcon("target", "Open Project Task Focus", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-project-task-focus",
      name: "Open Project Task Focus View",
      callback: () => {
        void this.activateView();
      },
    });

    this.addCommand({
      id: "quick-switch-project-task",
      name: "Quick Switch Task",
      callback: () => {
        const view = this.getActiveFocusView();
        if (view) {
          view.openQuickSwitcher();
        } else {
          void this.activateView().then((opened) => opened?.openQuickSwitcher());
        }
      },
    });

    this.addCommand({
      id: "open-time-analytics",
      name: "Open Time Analytics & Query",
      callback: () => {
        const view = this.getActiveFocusView();
        if (view) {
          view.openAnalyticsModal();
        } else {
          const activeFile = this.app.workspace.getActiveFile();
          if (activeFile instanceof TFile && activeFile.extension === "md") {
            void this.repository.loadTaskTree(activeFile).then((parsed) => {
              new TimeSummaryModal(this.app, {
                analyticsService: this.analyticsService,
                activeFile,
                activeRoots: parsed.roots,
                onNavigateToTask: (file, taskId) => {
                  void this.activateView().then((opened) => {
                    if (opened) {
                      void opened.loadFile(file, taskId, true);
                    }
                  });
                },
              }).open();
            });
          } else {
            new TimeSummaryModal(this.app, {
              analyticsService: this.analyticsService,
              activeFile: null,
              activeRoots: [],
              onNavigateToTask: (file, taskId) => {
                void this.activateView().then((opened) => {
                  if (opened) {
                    void opened.loadFile(file, taskId, true);
                  }
                });
              },
            }).open();
          }
        }
      },
    });

    this.addCommand({
      id: "toggle-focused-task-timer",
      name: "Start / Pause Active Task Timer",
      callback: () => {
        const view = this.getActiveFocusView();
        if (view) {
          void view.toggleFocusedTimer();
        }
      },
    });

    this.addSettingTab(new SettingsTab(this.app, this));

    this.registerEvent(
      this.app.workspace.on("file-open", (file: TFile | null) => {
        if (!this.settings.autoFollowActiveNote) return;
        if (file instanceof TFile && file.extension === "md") {
          const view = this.getActiveFocusView();
          if (view && view.getActiveFile()?.path !== file.path) {
            void view.loadFile(file, undefined, true);
          }
        }
      })
    );

    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (!(file instanceof TFile)) return;
        const view = this.getActiveFocusView();
        if (!view || view.getActiveFile()?.path !== file.path) return;

        if (this.modifyDebounceTimer !== null) {
          window.clearTimeout(this.modifyDebounceTimer);
        }
        this.modifyDebounceTimer = window.setTimeout(() => {
          this.modifyDebounceTimer = null;
          void view.refreshActiveFile();
        }, 350);
      })
    );
  }

  public onunload(): void {
    if (this.modifyDebounceTimer !== null) {
      window.clearTimeout(this.modifyDebounceTimer);
      this.modifyDebounceTimer = null;
    }
    void this.timeTracker.dispose();
  }

  public async loadSettings(): Promise<void> {
    const loaded: unknown = await this.loadData();
    if (loaded && typeof loaded === "object") {
      this.settings = {
        ...DEFAULT_SETTINGS,
        ...(loaded as Partial<PluginSettings>),
      };
    } else {
      this.settings = { ...DEFAULT_SETTINGS };
    }
  }

  public async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    const view = this.getActiveFocusView();
    if (view) {
      await view.refreshActiveFile();
    }
  }

  private getActiveFocusView(): TaskFocusView | null {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_PROJECT_TASK_FOCUS);
    if (leaves.length === 0) return null;
    const view = leaves[0].view;
    return view instanceof TaskFocusView ? view : null;
  }

  private async activateView(): Promise<TaskFocusView | null> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = null;
    const leaves = workspace.getLeavesOfType(VIEW_TYPE_PROJECT_TASK_FOCUS);

    if (leaves.length > 0) {
      leaf = leaves[0];
    } else {
      leaf = workspace.getRightLeaf(false) ?? workspace.getLeaf(true);
      await leaf.setViewState({
        type: VIEW_TYPE_PROJECT_TASK_FOCUS,
        active: true,
      });
    }

    workspace.revealLeaf(leaf);
    const view = leaf.view;
    if (view instanceof TaskFocusView) {
      const currentFile = workspace.getActiveFile();
      if (currentFile instanceof TFile && currentFile.extension === "md") {
        await view.loadFile(currentFile);
      }
      return view;
    }
    return null;
  }
}
