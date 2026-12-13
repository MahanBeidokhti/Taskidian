import { TFile } from "obsidian";
import { ProjectTaskFocusSettings } from "../../models/PluginSettings";
import { ParsedTaskTree, TaskNode } from "../../models/TaskNode";

export interface ITaskRepository {
  loadTree(file: TFile, settings: ProjectTaskFocusSettings): Promise<ParsedTaskTree>;
  saveTree(
    file: TFile,
    roots: TaskNode[],
    settings: ProjectTaskFocusSettings
  ): Promise<void>;
}
