import { App, TFile } from "obsidian";
import { PluginSettings } from "../../models/PluginSettings";
import { TaskNode } from "../../models/TaskNode";
import { MarkdownTreeParser } from "../markdown/MarkdownTreeParser";
import {
  AnalyticsQuery,
  DailyAnalyticsBucket,
  DateRangePreset,
  ITimeAnalyticsService,
  MultiFileAnalyticsReport,
  SingleNoteAnalyticsReport,
  TaskOccurrence,
} from "./ITimeAnalyticsService";

const ISO_DATE_RE = /\b(\d{4}-\d{2}-\d{2})\b/;
const FRONTMATTER_DATE_RE = /^date\s*:\s*["']?(\d{4}-\d{2}-\d{2})/m;

export class TimeAnalyticsService implements ITimeAnalyticsService {
  private readonly app: App;
  private readonly getSettings: () => PluginSettings;
  private readonly parser: MarkdownTreeParser;

  constructor(
    app: App,
    getSettings: () => PluginSettings,
    parser: MarkdownTreeParser
  ) {
    this.app = app;
    this.getSettings = getSettings;
    this.parser = parser;
  }

  public buildSingleNoteReport(
    fileName: string,
    roots: TaskNode[]
  ): SingleNoteAnalyticsReport {
    const grandTotalSeconds = roots.reduce((sum, root) => sum + root.totalSeconds, 0);
    return {
      fileName,
      grandTotalSeconds,
      roots,
    };
  }

  public resolvePresetRange(
    preset: Exclude<DateRangePreset, "custom">,
    referenceDate: Date = new Date()
  ): { fromDate: string; toDate: string } {
    const end = new Date(
      referenceDate.getFullYear(),
      referenceDate.getMonth(),
      referenceDate.getDate()
    );
    const start = new Date(end.getTime());

    if (preset === "7d") {
      start.setDate(start.getDate() - 6);
    } else if (preset === "30d") {
      start.setDate(start.getDate() - 29);
    }

    return {
      fromDate: this.toIsoDate(start),
      toDate: this.toIsoDate(end),
    };
  }

  public async runMultiFileQuery(
    query: AnalyticsQuery
  ): Promise<MultiFileAnalyticsReport> {
    const settings = this.getSettings();
    const folderPrefix = this.normalizeFolderPrefix(settings.dailyNotesFolder);
    const normalizedFilter = query.filterText.trim().toLowerCase();

    const markdownFiles = this.app.vault.getMarkdownFiles();
    const bucketMap = new Map<string, DailyAnalyticsBucket>();

    let totalSeconds = 0;
    let matchedFilesCount = 0;
    let matchedOccurrencesCount = 0;

    for (const file of markdownFiles) {
      if (folderPrefix && !file.path.startsWith(folderPrefix)) {
        continue;
      }

      const fileDate = this.extractDateFromFile(file);
      if (!fileDate) continue;
      if (fileDate < query.fromDate || fileDate > query.toDate) {
        continue;
      }

      const content = await this.app.vault.cachedRead(file);
      const parsed = this.parser.parse(content, {
        targetHeading: settings.targetHeading,
        commentPrefix: settings.commentPrefix,
      });

      if (!parsed.headingFound || parsed.roots.length === 0) {
        continue;
      }

      const { fileSeconds, occurrences } = this.collectNonOverlappingMatches(
        file,
        fileDate,
        parsed.roots,
        normalizedFilter
      );

      if (occurrences.length === 0) {
        continue;
      }

      matchedFilesCount += 1;
      matchedOccurrencesCount += occurrences.length;
      totalSeconds += fileSeconds;

      let bucket = bucketMap.get(fileDate);
      if (!bucket) {
        bucket = {
          dateStr: fileDate,
          totalSeconds: 0,
          occurrences: [],
        };
        bucketMap.set(fileDate, bucket);
      }
      bucket.totalSeconds += fileSeconds;
      bucket.occurrences.push(...occurrences);
    }

    const dailyBuckets = Array.from(bucketMap.values()).sort((a, b) =>
      b.dateStr.localeCompare(a.dateStr)
    );

    return {
      query,
      totalSeconds,
      matchedFilesCount,
      matchedOccurrencesCount,
      dailyBuckets,
    };
  }

  /**
   * Zero Double-Counting Aggregation Rule:
   * - If no filter is provided, count root nodes only (their totalSeconds already roll up all children).
   * - If a filter is provided, walk top-down: once a node matches, add its rolled-up totalSeconds
   *   and DO NOT recurse into its descendants for summation (preventing parent+child double counting).
   */
  public collectNonOverlappingMatches(
    file: TFile,
    dateStr: string,
    roots: TaskNode[],
    normalizedFilter: string
  ): { fileSeconds: number; occurrences: TaskOccurrence[] } {
    const occurrences: TaskOccurrence[] = [];
    let fileSeconds = 0;

    const visit = (nodes: TaskNode[], breadcrumb: string[]): void => {
      for (const node of nodes) {
        if (normalizedFilter.length === 0) {
          if (node.totalSeconds > 0) {
            fileSeconds += node.totalSeconds;
            occurrences.push(this.toOccurrence(file, dateStr, node, breadcrumb));
          }
          continue;
        }

        if (this.matchesFilter(node, normalizedFilter)) {
          fileSeconds += node.totalSeconds;
          occurrences.push(this.toOccurrence(file, dateStr, node, breadcrumb));
          // Stop recursing into descendants because node.totalSeconds already rolls them up.
          continue;
        }

        visit(node.children, [...breadcrumb, node.title]);
      }
    };

    visit(roots, []);
    return { fileSeconds, occurrences };
  }

  private matchesFilter(node: TaskNode, normalizedFilter: string): boolean {
    if (node.title.toLowerCase().includes(normalizedFilter)) {
      return true;
    }
    for (const tag of node.tags) {
      if (tag.toLowerCase().includes(normalizedFilter)) {
        return true;
      }
    }
    return false;
  }

  private toOccurrence(
    file: TFile,
    dateStr: string,
    node: TaskNode,
    breadcrumb: string[]
  ): TaskOccurrence {
    return {
      file,
      dateStr,
      taskId: node.id,
      title: node.title,
      breadcrumb,
      tags: [...node.tags],
      ownSeconds: node.ownSeconds,
      totalSeconds: node.totalSeconds,
      completed: node.completed,
    };
  }

  private extractDateFromFile(file: TFile): string | null {
    const basenameMatch = ISO_DATE_RE.exec(file.basename);
    if (basenameMatch) {
      return basenameMatch[1];
    }

    const cache = this.app.metadataCache.getFileCache(file);
    const fmDate: unknown = cache?.frontmatter?.date;
    if (typeof fmDate === "string") {
      const m = ISO_DATE_RE.exec(fmDate);
      if (m) return m[1];
    } else if (fmDate instanceof Date && !Number.isNaN(fmDate.getTime())) {
      return this.toIsoDate(fmDate);
    }

    return null;
  }

  public extractDateFromRawFrontmatter(content: string): string | null {
    const m = FRONTMATTER_DATE_RE.exec(content);
    return m ? m[1] : null;
  }

  private normalizeFolderPrefix(folder: string): string {
    const trimmed = folder.trim().replace(/^\/+|\/+$/g, "");
    return trimmed.length > 0 ? `${trimmed}/` : "";
  }

  private toIsoDate(d: Date): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
}
