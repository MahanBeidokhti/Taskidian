import { TFile } from "obsidian";
import { ParsedTaskTree } from "../../models/TaskNode";

export type TreeMutator = (parsed: ParsedTaskTree) => boolean | void;

export interface ITaskRepository {
  /**
   * Reads and parses the target heading's task tree from a file.
   */
  loadTaskTree(file: TFile): Promise<ParsedTaskTree>;

  /**
   * Atomically re-parses the file inside app.vault.process, applies the mutator,
   * recalculates roll-ups, and replaces only [listStartLineIndex, listEndLineIndex).
   * Returns the updated ParsedTaskTree.
   */
  mutateTaskTree(file: TFile, mutator: TreeMutator): Promise<ParsedTaskTree>;
}
