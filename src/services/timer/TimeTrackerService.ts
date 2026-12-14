import { App, Notice, TFile } from "obsidian";
import { PluginSettings } from "../../models/PluginSettings";
import { TaskNode, findNodeById, formatDuration } from "../../models/TaskNode";
import { ITaskRepository } from "../repository/ITaskRepository";
import {
  ActiveTimerSnapshot,
  ITimeTrackerService,
  TimerChangeListener,
  TimerStopResult,
} from "./ITimeTrackerService";

interface RunningSession {
  file: TFile;
  filePath: string;
  taskId: string;
  taskTitle: string;
  startedAtMs: number;
}

export class TimeTrackerService implements ITimeTrackerService {
  private readonly app: App;
  private readonly repository: ITaskRepository;
  private readonly getSettings: () => PluginSettings;
  private readonly listeners = new Set<TimerChangeListener>();

  private activeSession: RunningSession | null = null;
  private tickIntervalId: number | null = null;
  private pendingPause: Promise<TimerStopResult> | null = null;

  constructor(
    app: App,
    repository: ITaskRepository,
    getSettings: () => PluginSettings
  ) {
    this.app = app;
    this.repository = repository;
    this.getSettings = getSettings;
  }

  public getSnapshot(): ActiveTimerSnapshot | null {
    if (!this.activeSession) return null;
    return {
      filePath: this.activeSession.filePath,
      taskId: this.activeSession.taskId,
      taskTitle: this.activeSession.taskTitle,
      startedAtMs: this.activeSession.startedAtMs,
      elapsedSeconds: this.computeElapsedSeconds(this.activeSession.startedAtMs),
    };
  }

  public isTracking(filePath: string, taskId: string): boolean {
    return (
      this.activeSession !== null &&
      this.activeSession.filePath === filePath &&
      this.activeSession.taskId === taskId
    );
  }

  public getLiveElapsedForTask(filePath: string, taskId: string): number {
    if (!this.isTracking(filePath, taskId) || !this.activeSession) {
      return 0;
    }
    return this.computeElapsedSeconds(this.activeSession.startedAtMs);
  }

  public getLiveDeltaForSubtree(filePath: string, nodeId: string): number {
    if (!this.activeSession || this.activeSession.filePath !== filePath) {
      return 0;
    }
    const activeId = this.activeSession.taskId;
    if (activeId === nodeId || activeId.startsWith(`${nodeId}/`)) {
      return this.computeElapsedSeconds(this.activeSession.startedAtMs);
    }
    return 0;
  }

  public async start(
    file: TFile,
    taskId: string,
    taskTitle: string
  ): Promise<TimerStopResult | null> {
    let previousResult: TimerStopResult | null = null;
    if (this.activeSession !== null) {
      previousResult = await this.pause();
    }

    this.activeSession = {
      file,
      filePath: file.path,
      taskId,
      taskTitle,
      startedAtMs: Date.now(),
    };

    this.startTickLoop();
    this.notifyListeners();
    return previousResult;
  }

  public async pause(): Promise<TimerStopResult> {
    if (this.pendingPause) {
      return this.pendingPause;
    }

    const session = this.activeSession;
    if (!session) {
      return {
        saved: false,
        discarded: false,
        elapsedSeconds: 0,
        filePath: null,
        taskId: null,
      };
    }

    // Clear active state immediately to prevent double-flushes from concurrent callers.
    this.activeSession = null;
    this.stopTickLoop();
    this.notifyListeners();

    const elapsedSeconds = this.computeElapsedSeconds(session.startedAtMs);
    const minSeconds = Math.max(0, Math.floor(this.getSettings().minSessionSeconds));

    if (elapsedSeconds < minSeconds) {
      new Notice(
        `Session under ${minSeconds}s (${elapsedSeconds}s) discarded — not saved.`,
        3500
      );
      return {
        saved: false,
        discarded: true,
        elapsedSeconds,
        filePath: session.filePath,
        taskId: session.taskId,
      };
    }

    const flushPromise = this.flushSessionToFile(session, elapsedSeconds);
    this.pendingPause = flushPromise;
    try {
      return await flushPromise;
    } finally {
      this.pendingPause = null;
    }
  }

  public async toggle(
    file: TFile,
    taskId: string,
    taskTitle: string
  ): Promise<TimerStopResult | null> {
    if (this.isTracking(file.path, taskId)) {
      return this.pause();
    }
    return this.start(file, taskId, taskTitle);
  }

  public subscribe(listener: TimerChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public async dispose(): Promise<void> {
    if (this.activeSession) {
      await this.pause();
    }
    this.stopTickLoop();
    this.listeners.clear();
  }

  private async flushSessionToFile(
    session: RunningSession,
    elapsedSeconds: number
  ): Promise<TimerStopResult> {
    const abstractFile = this.app.vault.getAbstractFileByPath(session.filePath);
    const targetFile = abstractFile instanceof TFile ? abstractFile : session.file;

    let applied = false;
    await this.repository.mutateTaskTree(targetFile, (parsed) => {
      const target =
        findNodeById(parsed.roots, session.taskId) ??
        this.findByTitleFallback(parsed.roots, session.taskTitle);
      if (!target) {
        return false;
      }
      target.ownSeconds += elapsedSeconds;
      applied = true;
      return true;
    });

    if (applied) {
      new Notice(
        `Saved +${formatDuration(elapsedSeconds)} to "${session.taskTitle}"`,
        2500
      );
    }

    return {
      saved: applied,
      discarded: !applied,
      elapsedSeconds,
      filePath: session.filePath,
      taskId: session.taskId,
    };
  }

  private findByTitleFallback(roots: TaskNode[], title: string): TaskNode | null {
    for (const node of roots) {
      if (node.title === title) return node;
      const found = this.findByTitleFallback(node.children, title);
      if (found) return found;
    }
    return null;
  }

  private computeElapsedSeconds(startedAtMs: number): number {
    return Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
  }

  private startTickLoop(): void {
    this.stopTickLoop();
    this.tickIntervalId = window.setInterval(() => {
      this.notifyListeners();
    }, 1000);
  }

  private stopTickLoop(): void {
    if (this.tickIntervalId !== null) {
      window.clearInterval(this.tickIntervalId);
      this.tickIntervalId = null;
    }
  }

  private notifyListeners(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
