import { TaskNode } from "../../models/TaskNode";

export interface TimerSnapshot {
  activeTaskId: string | null;
  isRunning: boolean;
  unsavedSeconds: number;
}

export interface ITimeTrackerService {
  getSnapshot(): TimerSnapshot;
  start(taskId: string): void;
  pause(): number;
  reset(task: TaskNode, roots: TaskNode[]): void;
  flushToTask(task: TaskNode, roots: TaskNode[]): number;
  recalculateRollups(roots: TaskNode[]): void;
  getDisplayTotalSeconds(task: TaskNode): number;
  getDisplayOwnSeconds(task: TaskNode): number;
  setAutoSaveInterval(seconds: number): void;
  onTick(listener: (snapshot: TimerSnapshot) => void): () => void;
  onAutoSave(listener: () => void): () => void;
  destroy(): void;
}
