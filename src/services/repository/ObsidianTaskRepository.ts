import { App, TFile } from "obsidian";
import { PluginSettings } from "../../models/PluginSettings";
import {
  ParsedTaskTree,
  assignStructuralIds,
  recalculateTreeTotals,
} from "../../models/TaskNode";
import { MarkdownTreeParser } from "../markdown/MarkdownTreeParser";
import { MarkdownTreeWriter } from "../markdown/MarkdownTreeWriter";
import { ITaskRepository, TreeMutator } from "./ITaskRepository";

export class ObsidianTaskRepository implements ITaskRepository {
  private readonly app: App;
  private readonly getSettings: () => PluginSettings;
  private readonly parser: MarkdownTreeParser;
  private readonly writer: MarkdownTreeWriter;
  private readonly writeQueues = new Map<string, Promise<unknown>>();

  constructor(
    app: App,
    getSettings: () => PluginSettings,
    parser: MarkdownTreeParser,
    writer: MarkdownTreeWriter
  ) {
    this.app = app;
    this.getSettings = getSettings;
    this.parser = parser;
    this.writer = writer;
  }

  public async loadTaskTree(file: TFile): Promise<ParsedTaskTree> {
    const content = await this.app.vault.cachedRead(file);
    const settings = this.getSettings();
    return this.parser.parse(content, {
      targetHeading: settings.targetHeading,
      commentPrefix: settings.commentPrefix,
    });
  }

  public async mutateTaskTree(
    file: TFile,
    mutator: TreeMutator
  ): Promise<ParsedTaskTree> {
    const previous = this.writeQueues.get(file.path) ?? Promise.resolve();

    const next = previous
      .catch(() => undefined)
      .then(async (): Promise<ParsedTaskTree> => {
        const settings = this.getSettings();
        let latestParsed: ParsedTaskTree | null = null;

        await this.app.vault.process(file, (currentContent: string) => {
          const parsed = this.parser.parse(currentContent, {
            targetHeading: settings.targetHeading,
            commentPrefix: settings.commentPrefix,
          });
          latestParsed = parsed;

          if (!parsed.headingFound) {
            return currentContent;
          }

          const shouldWrite = mutator(parsed);
          if (shouldWrite === false) {
            return currentContent;
          }

          assignStructuralIds(parsed.roots);
          recalculateTreeTotals(parsed.roots);

          return this.writer.spliceIntoContent(currentContent, parsed, {
            commentPrefix: settings.commentPrefix,
          });
        });

        if (latestParsed === null) {
          return this.loadTaskTree(file);
        }
        return latestParsed;
      });

    this.writeQueues.set(file.path, next);
    try {
      return await next;
    } finally {
      if (this.writeQueues.get(file.path) === next) {
        this.writeQueues.delete(file.path);
      }
    }
  }
}
