import { App, Plugin, PluginSettingTab, Setting } from "obsidian";
import { ProjectTaskFocusSettings, TimeMetadataFormat } from "../models/PluginSettings";

export interface SettingsHost {
  settings: ProjectTaskFocusSettings;
  saveSettings(): Promise<void>;
  onSettingsChanged(): Promise<void>;
}

export class ProjectTaskFocusSettingTab extends PluginSettingTab {
  private readonly host: SettingsHost;

  constructor(app: App, host: SettingsHost & Plugin) {
    super(app, host);
    this.host = host;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Project Task Focus Settings" });

    new Setting(containerEl)
      .setName("Target Heading")
      .setDesc(
        "Heading in your daily note to parse tasks from (stops automatically at --- or the next section)."
      )
      .addText((text) =>
        text
          .setPlaceholder("🗂️ Projects")
          .setValue(this.host.settings.targetHeading)
          .onChange(async (value) => {
            this.host.settings.targetHeading = value.trim() || "🗂️ Projects";
            await this.host.saveSettings();
            await this.host.onSettingsChanged();
          })
      );

    new Setting(containerEl)
      .setName("Time Metadata Format")
      .setDesc("How logged time is written inline in your Markdown file.")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("emoji", "[⏱️ HH:MM:SS] (Emoji)")
          .addOption("dataview", "[time:: Xm] (Dataview)")
          .setValue(this.host.settings.timeFormat)
          .onChange(async (value) => {
            this.host.settings.timeFormat = value as TimeMetadataFormat;
            await this.host.saveSettings();
            await this.host.onSettingsChanged();
          })
      );

    new Setting(containerEl)
      .setName("Auto-Save Timer Interval (seconds)")
      .setDesc("How often running timer progress is flushed to the Markdown file (minimum 5s).")
      .addText((text) =>
        text
          .setPlaceholder("30")
          .setValue(String(this.host.settings.autoSaveIntervalSeconds))
          .onChange(async (value) => {
            const parsed = parseInt(value, 10);
            if (!Number.isNaN(parsed) && parsed >= 5) {
              this.host.settings.autoSaveIntervalSeconds = parsed;
              await this.host.saveSettings();
              await this.host.onSettingsChanged();
            }
          })
      );

    new Setting(containerEl)
      .setName("Comment Prefix")
      .setDesc("Prefix used when writing nested comments under a task (e.g. '> ' or '- 💬 ').")
      .addText((text) =>
        text
          .setPlaceholder("> ")
          .setValue(this.host.settings.commentPrefix)
          .onChange(async (value) => {
            this.host.settings.commentPrefix = value.length > 0 ? value : "> ";
            await this.host.saveSettings();
            await this.host.onSettingsChanged();
          })
      );

    new Setting(containerEl)
      .setName("Follow Active Note")
      .setDesc("Automatically switch the Focus View when you open a different Markdown note.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.host.settings.followActiveNote)
          .onChange(async (value) => {
            this.host.settings.followActiveNote = value;
            await this.host.saveSettings();
          })
      );
  }
}
