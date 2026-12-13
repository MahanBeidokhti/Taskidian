import { TaskNode, TaskTreeUtils } from "../../models/TaskNode";
import { ITimeTrackerService, TimerSnapshot } from "./ITimeTrackerService";

export class TimeTrackerService implements ITimeTrackerService {
  private activeTaskId: string | null = null;
  private isRunning = false;
  private startedAtMs: number | null = null;
  private accumulatedUnsavedSeconds = 0;

  private tickTimerId: number | null = null;
  private autoSaveTimerId: number | null = null;
  private autoSaveIntervalSeconds: number;

  private readonly tickListeners = new Set<(snapshot: TimerSnapshot) => void>();
  private readonly autoSaveListeners = new Set<() => void>();

  constructor(autoSaveIntervalSeconds: number) {
    this.autoSaveIntervalSeconds = Math.max(5, autoSaveIntervalSeconds);
  }

  getSnapshot(): TimerSnapshot {
    return {
      activeTaskId: this.activeTaskId,
      isRunning: this.isRunning,
      unsavedSeconds: this.computeUnsavedSeconds(),
    };
  }

  start(taskId: string): void {
    if (this.isRunning && this.activeTaskId === taskId) {
      return;
    }

    if (this.activeTaskId !== taskId) {
      this.accumulatedUnsavedSeconds = 0;
    }

    this.activeTaskId = taskId;
    this.isRunning = true;
    this.startedAtMs = Date.now();

    this.ensureIntervals();
    this.emitTick();
  }

  pause(): number {
    if (!this.isRunning) {
      return this.accumulatedUnsavedSeconds;
    }

    this.accumulatedUnsavedSeconds = this.computeUnsavedSeconds();
    this.isRunning = false;
    this.startedAtMs = null;
    this.clearIntervals();
    this.emitTick();

    return this.accumulatedUnsavedSeconds;
  }

  reset(task: TaskNode, roots: TaskNode[]): void {
    if (this.activeTaskId === task.id) {
      this.isRunning = false;
      this.startedAtMs = null;
      this.accumulatedUnsavedSeconds = 0;
      this.clearIntervals();
    }
    task.ownSeconds = 0;
    this.recalculateRollups(roots);
    this.emitTick();
  }

  flushToTask(task: TaskNode, roots: TaskNode[]): number {
    if (this.activeTaskId !== task.id) {
      return 0;
    }

    const elapsed = this.computeUnsavedSeconds();
    if (elapsed <= 0) {
      return 0;
    }

    task.ownSeconds += elapsed;
    this.accumulatedUnsavedSeconds = 0;
    if (this.isRunning) {
      this.startedAtMs = Date.now();
    }

    this.recalculateRollups(roots);
    this.emitTick();
    return elapsed;
  }

  recalculateRollups(roots: TaskNode[]): void {
    const computeNodeTotal = (node: TaskNode): number => {
      let childrenTotal = 0;
      for (const child of node.children) {
        childrenTotal += computeNodeTotal(child);
      }
      node.totalSeconds = node.ownSeconds + childrenTotal;
      return node.totalSeconds;
    };

    for (const root of roots) {
      computeNodeTotal(root);
    }
  }

  getDisplayTotalSeconds(task: TaskNode): number {
    return task.totalSeconds + this.getPendingSecondsForAncestorOrSelf(task);
  }

  getDisplayOwnSeconds(task: TaskNode): number {
    if (this.activeTaskId === task.id) {
      return task.ownSeconds + this.computeUnsavedSeconds();
    }
    return task.ownSeconds;
  }

  setAutoSaveInterval(seconds: number): void {
    this.autoSaveIntervalSeconds = Math.max(5, seconds);
    if (this.isRunning) {
      this.clearIntervals();
      this.ensureIntervals();
    }
  }

  onTick(listener: (snapshot: TimerSnapshot) => void): () => void {
    this.tickListeners.add(listener);
    return () => this.tickListeners.delete(listener);
  }

  onAutoSave(listener: () => void): () => void {
    this.autoSaveListeners.add(listener);
    return () => this.autoSaveListeners.delete(listener);
  }

  destroy(): void {
    this.clearIntervals();
    this.tickListeners.clear();
    this.autoSaveListeners.clear();
  }

  private getPendingSecondsForAncestorOrSelf(task: TaskNode): number {
    if (!this.activeTaskId) {
      return 0;
    }
    const unsaved = this.computeUnsavedSeconds();
    if (unsaved === 0) {
      return 0;
    }
    if (task.id === this.activeTaskId) {
      return unsaved;
    }
    const isDescendantRunning = TaskTreeUtils.findById(task.children, this.activeTaskId) !== null;
    return isDescendantRunning ? unsaved : 0;
  }

  private computeUnsavedSeconds(): number {
    if (!this.isRunning || this.startedAtMs === null) {
      return this.accumulatedUnsavedSeconds;
    }
    const delta = Math.floor((Date.now() - this.startedAtMs) / 1000);
    return this.accumulatedUnsavedSeconds + Math.max(0, delta);
  }

  private ensureIntervals(): void {
    if (this.tickTimerId === null) {
      this.tickTimerId = window.setInterval(() => {
        this.emitTick();
      }, 1000);
    }
    if (this.autoSaveTimerId === null) {
      this.autoSaveTimerId = window.setInterval(() => {
        for (const listener of this.autoSaveListeners) {
          listener();
        }
      }, this.autoSaveIntervalSeconds * 1000);
    }
  }

  private clearIntervals(): void {
    if (this.tickTimerId !== null) {
      window.clearInterval(this.tickTimerId);
      this.tickTimerId = null;
    }
    if (this.autoSaveTimerId !== null) {
      window.clearInterval(this.autoSaveTimerId);
      this.autoSaveTimerId = null;
    }
  }

  private emitTick(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.tickListeners) {
      listener(snapshot);
    }
  }
}
