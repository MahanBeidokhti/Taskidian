import { App, TFile } from "obsidian";
import { ProjectTaskFocusSettings } from "../../models/PluginSettings";
import { ParsedTaskTree, TaskNode } from "../../models/TaskNode";
import { MarkdownTreeParser } from "../markdown/MarkdownTreeParser";
import { MarkdownTreeWriter } from "../markdown/MarkdownTreeWriter";
import { ITaskRepository } from "./ITaskRepository";

export class ObsidianTaskRepository implements ITaskRepository {
  private readonly app: App;
  private readonly parser: MarkdownTreeParser;
  private readonly writer: MarkdownTreeWriter;
  private internalWriteDepth = 0;

  constructor(app: App, parser: MarkdownTreeParser, writer: MarkdownTreeWriter) {
    this.app = app;
    this.parser = parser;
    this.writer = writer;
  }

  isWritingInternally(): boolean {
    return this.internalWriteDepth > 0;
  }

  async loadTree(file: TFile, settings: ProjectTaskFocusSettings): Promise<ParsedTaskTree> {
    const content = await this.app.vault.cachedRead(file);
    return this.parser.parse(content, settings);
  }

  async saveTree(
    file: TFile,
    roots: TaskNode[],
    settings: ProjectTaskFocusSettings
  ): Promise<void> {
    this.internalWriteDepth++;
    try {
      await this.app.vault.process(file, (latestContent) => {
        const latestParsed = this.parser.parse(latestContent, settings);
        if (!latestParsed.foundHeading) {
          return latestContent;
        }
        return this.writer.applyTreeToContent(latestContent, latestParsed, roots, settings);
      });
    } finally {
      window.setTimeout(() => {
        this.internalWriteDepth = Math.max(0, this.internalWriteDepth - 1);
      }, 50);
    }
  }
}
