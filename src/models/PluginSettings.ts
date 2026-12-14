export interface PluginSettings {
  /** Target heading text to parse under (matches plain text or Markdown # headings). */
  targetHeading: string;
  /** Prefix used for nested task comment/note lines (e.g. "> "). */
  commentPrefix: string;
  /** Minimum elapsed seconds required before a timer session is saved to Markdown. */
  minSessionSeconds: number;
  /** Optional folder path restricting multi-file analytics scans (blank = entire vault). */
  dailyNotesFolder: string;
  /** Automatically sync active focus view when switching Obsidian notes. */
  autoFollowActiveNote: boolean;
  /** Automatically pause active timer when marking the tracked task complete. */
  autoPauseOnComplete: boolean;
  /** Automatically switch a running timer to the newly opened/focused task when navigating. */
  switchTimerOnFocusChange: boolean;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  targetHeading: "🗂️ Projects",
  commentPrefix: "> ",
  minSessionSeconds: 30,
  dailyNotesFolder: "",
  autoFollowActiveNote: true,
  autoPauseOnComplete: true,
  switchTimerOnFocusChange: true,
};
