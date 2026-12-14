import { TFile } from "obsidian";
import { TaskNode } from "../../models/TaskNode";

export type DateRangePreset = "today" | "7d" | "30d" | "custom";

export interface AnalyticsQuery {
  fromDate: string; // YYYY-MM-DD inclusive
  toDate: string;   // YYYY-MM-DD inclusive
  filterText: string;
}

export interface TaskOccurrence {
  file: TFile;
  dateStr: string;
  taskId: string;
  title: string;
  breadcrumb: string[];
  tags: string[];
  ownSeconds: number;
  totalSeconds: number;
  completed: boolean;
}

export interface DailyAnalyticsBucket {
  dateStr: string;
  totalSeconds: number;
  occurrences: TaskOccurrence[];
}

export interface MultiFileAnalyticsReport {
  query: AnalyticsQuery;
  totalSeconds: number;
  matchedFilesCount: number;
  matchedOccurrencesCount: number;
  dailyBuckets: DailyAnalyticsBucket[];
}

export interface SingleNoteAnalyticsReport {
  fileName: string;
  grandTotalSeconds: number;
  roots: TaskNode[];
}

export interface ITimeAnalyticsService {
  buildSingleNoteReport(fileName: string, roots: TaskNode[]): SingleNoteAnalyticsReport;
  runMultiFileQuery(query: AnalyticsQuery): Promise<MultiFileAnalyticsReport>;
  resolvePresetRange(preset: Exclude<DateRangePreset, "custom">, referenceDate?: Date): {
    fromDate: string;
    toDate: string;
  };
}
