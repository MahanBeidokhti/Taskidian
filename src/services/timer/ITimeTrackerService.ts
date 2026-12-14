import { TFile } from "obsidian";

export interface ActiveTimerSnapshot {
  filePath: string;
  taskId: string;
  taskTitle: string;
  startedAtMs: number;
  elapsedSeconds: number;
}

export interface TimerStopResult {
  saved: boolean;
  discarded: boolean;
  elapsedSeconds: number;
  filePath: string | null;
  taskId: string | null;
}

export type TimerChangeListener = (snapshot: ActiveTimerSnapshot | null) => void;

export interface ITimeTrackerService {
  /** Returns current running timer snapshot or null if idle. */
  getSnapshot(): ActiveTimerSnapshot | null;

  /** Returns true if the specified file + taskId is currently being timed. */
  isTracking(filePath: string, taskId: string): boolean;

  /** Returns live unsaved elapsed seconds for a specific task (0 if not tracked). */
  getLiveElapsedForTask(filePath: string, taskId: string): number;

  /** Returns live unsaved elapsed seconds affecting a node (if it or any descendant is tracked). */
  getLiveDeltaForSubtree(filePath: string, nodeId: string): number;

  /** Starts tracking the given task; automatically pauses & flushes any previously running task. */
  start(file: TFile, taskId: string, taskTitle: string): Promise<TimerStopResult | null>;

  /** Pauses the running timer, discarding if < minSessionSeconds or flushing atomically if valid. */
  pause(): Promise<TimerStopResult>;

  /** Toggles start/pause on a specific task. */
  toggle(file: TFile, taskId: string, taskTitle: string): Promise<TimerStopResult | null>;

  /** Registers a listener invoked on start, tick (1s), and stop. Returns an unsubscribe callback. */
  subscribe(listener: TimerChangeListener): () => void;

  /** Flushes and cleans up intervals when plugin unloads. */
  dispose(): Promise<void>;
}
