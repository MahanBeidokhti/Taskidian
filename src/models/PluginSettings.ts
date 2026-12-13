export type TimeMetadataFormat = "emoji" | "dataview";

export interface ProjectTaskFocusSettings {
  targetHeading: string;
  timeFormat: TimeMetadataFormat;
  autoSaveIntervalSeconds: number;
  commentPrefix: string;
  followActiveNote: boolean;
}

export const DEFAULT_SETTINGS: ProjectTaskFocusSettings = {
  targetHeading: "🗂️ Projects",
  timeFormat: "emoji",
  autoSaveIntervalSeconds: 30,
  commentPrefix: "> ",
  followActiveNote: true,
};
