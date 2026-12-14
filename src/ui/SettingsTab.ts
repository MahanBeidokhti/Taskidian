import { App, PluginSettingTab, Setting } from "obsidian";
import type ProjectTaskFocusPlugin from "../main";

export class SettingsTab extends PluginSettingTab {
  private readonly plugin: ProjectTaskFocusPlugin;

  constructor(app: App, plugin: ProjectTaskFocusPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  public display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Project Task Focus — Settings" });

    new Setting(containerEl)
      .setName("Target heading")
      .setDesc(
        "Heading text to parse nested project tasks under (matches plain text or Markdown # headings)."
      )
      .addText((text) =>
        text
          .setPlaceholder("🗂️ Projects")
          .setValue(this.plugin.settings.targetHeading)
          .onChange(async (value) => {
            this.plugin.settings.targetHeading = value.trim() || "🗂️ Projects";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Nested comment prefix")
      .setDesc("Prefix for indented task notes/comments inside Markdown lists.")
      .addText((text) =>
        text
          .setPlaceholder("> ")
          .setValue(this.plugin.settings.commentPrefix)
          .onChange(async (value) => {
            this.plugin.settings.commentPrefix = value || "> ";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Minimum session threshold (seconds)")
      .setDesc(
        "Timer sessions paused below this limit are discarded rather than written to Markdown (default: 30 seconds)."
      )
      .addText((text) =>
        text
          .setPlaceholder("30")
          .setValue(String(this.plugin.settings.minSessionSeconds))
          .onChange(async (value) => {
            const parsed = parseInt(value, 10);
            if (!Number.isNaN(parsed) && parsed >= 0) {
              this.plugin.settings.minSessionSeconds = parsed;
              await this.plugin.saveSettings();
            }
          })
      );

    new Setting(containerEl)
      .setName("Daily notes folder (optional)")
      .setDesc(
        "Restrict multi-file analytics queries to a specific folder (e.g. Daily). Leave blank to scan the entire vault."
      )
      .addText((text) =>
        text
          .setPlaceholder("Daily")
          .setValue(this.plugin.settings.dailyNotesFolder)
          .onChange(async (value) => {
            this.plugin.settings.dailyNotesFolder = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Auto-follow active note")
      .setDesc(
        "Automatically switch the Focus View when you open another Markdown note."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoFollowActiveNote)
          .onChange(async (value) => {
            this.plugin.settings.autoFollowActiveNote = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Switch running timer to focused task")
      .setDesc(
        "When enabled, moving to another task while a timer is running automatically saves the previous task and continues counting on the newly opened task."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.switchTimerOnFocusChange)
          .onChange(async (value) => {
            this.plugin.settings.switchTimerOnFocusChange = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Auto-pause timer on completion")
      .setDesc(
        "Automatically pause and flush the active timer when marking the tracked task as complete."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoPauseOnComplete)
          .onChange(async (value) => {
            this.plugin.settings.autoPauseOnComplete = value;
            await this.plugin.saveSettings();
          })
      );
  }
}
