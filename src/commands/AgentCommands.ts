/**
 * The agent's commands: one per agent, "Ask an agent…", and "Ask about the selection" (also in the editor's
 * right-click menu). Obsidian shows each as "Hiro Agent: …" — the prefix is the plugin's name, added by Obsidian.
 *
 * Every one of them opens the request box first and then runs in a new conversation in the chat view, so tool
 * calls, confirmations and undo work exactly as they do when typing there. No hotkeys are set by default; any
 * command can be given one in Obsidian's Hotkeys settings.
 */

import { type EventRef, type Menu, Notice, Plugin, requireApiVersion, TFile } from "obsidian";

import type { AgentSummary } from "../api/types";
import { AgentPicker } from "./AgentPicker";
import { buildContext, MAX_SELECTION, type NoteContext } from "./context";
import { RequestModal } from "./RequestModal";

export interface CommandHost {
  /** The agents this vault has: the built-in ones and its `.agents/`. */
  agents(): AgentSummary[];
  /** The agent that answers when none is chosen, as the settings say. */
  defaultAgent(): string;
  /** Start a new conversation in the chat view and send this. */
  run(agent: string, message: string, context: NoteContext | undefined): Promise<void>;
}

/**
 * Per-agent command ids carry this prefix, so they cannot collide with the fixed ones. No id holds the plugin's id
 * (`agent`): Obsidian adds it in front of every command's id (#108).
 */
const PER_AGENT = "ask-with-";

export class AgentCommands {
  private readonly registered = new Set<string>();

  constructor(private readonly plugin: Plugin, private readonly host: CommandHost) {}

  /** The commands that do not depend on which agents there are. */
  registerFixed(): void {
    this.plugin.addCommand({
      id: "ask",
      name: "Ask an agent…",
      callback: () => this.pick(),
    });
    this.plugin.addCommand({
      id: "ask-about-selection",
      name: "Ask about the selection",
      editorCheckCallback: (checking, editor) => {
        const selection = editor.getSelection();
        if (checking) return selection.trim().length > 0;
        this.ask(this.host.defaultAgent(), selection);
        return true;
      },
    });
    this.plugin.registerEvent(this.plugin.app.workspace.on("editor-menu", (menu, editor) => {
      const selection = editor.getSelection();
      if (!selection.trim()) return;
      menu.addItem((item) => item
        .setTitle("Ask the agent about this")
        .setIcon("bot")
        .onClick(() => this.ask(this.host.defaultAgent(), selection)));
    }));
    // A file's right-click menu (#435): in Files, and since Obsidian 1.16.1 also on Bases cards, in search results,
    // the quick switcher and links. The request is about that file, whichever note is open
    this.plugin.registerEvent(this.plugin.app.workspace.on("file-menu", (menu, file) => {
      if (!(file instanceof TFile)) return;
      menu.addItem((item) => item
        .setTitle(file.extension === "md" ? "Ask the agent about this note" : "Ask the agent about this file")
        .setIcon("bot")
        .onClick(() => this.ask(this.host.defaultAgent(), "", file)));
    }));
    // A property's menu (Obsidian 1.16.0): in a note's properties, and a Bases column. Only where Obsidian has it
    if (requireApiVersion("1.16.0")) {
      const workspace = this.plugin.app.workspace as unknown as {
        on(name: "property-menu", callback: (menu: Menu, properties: string[], source: string) => unknown): EventRef;
      };
      this.plugin.registerEvent(workspace.on("property-menu", (menu, properties) => {
        if (!properties.length) return;
        menu.addItem((item) => item
          .setTitle(properties.length === 1 ? "Ask the agent about this property" : "Ask the agent about these properties")
          .setIcon("bot")
          // With the open note: the one whose properties these are, or the Base whose column it is
          .onClick(() => this.ask(this.host.defaultAgent(), "", this.plugin.app.workspace.getActiveFile(), properties)));
      }));
    }
  }

  /**
   * One command per agent there is now. Called after the agents change: an agent that went away loses its
   * command, and a new one gains it.
   */
  sync(): void {
    const agents = this.host.agents();
    const wanted = new Map(agents.map((agent) => [`${PER_AGENT}${agent.name}`, agent]));
    for (const id of [...this.registered]) {
      if (wanted.has(id)) continue;
      this.plugin.removeCommand(id);
      this.registered.delete(id);
    }
    for (const [id, agent] of wanted) {
      if (this.registered.has(id)) continue;
      this.plugin.addCommand({ id, name: `Ask ${agent.name}…`, callback: () => this.ask(agent.name) });
      this.registered.add(id);
    }
  }

  private pick(): void {
    const agents = this.host.agents();
    if (!agents.length) {
      // Only before the agents are read, just after Obsidian starts (#171)
      new Notice("Hiro Agent: the agents are not loaded yet. Try again in a moment.");
      return;
    }
    new AgentPicker(this.plugin.app, agents, (agent) => this.ask(agent.name)).open();
  }

  /**
   * Open the request box for *agent*, about *note* (the active note unless a menu named another) and whatever is
   * selected in it, and about *properties* when a property's menu asked.
   */
  ask(agent: string, selection = this.currentSelection(), note: TFile | null = this.plugin.app.workspace.getActiveFile(),
      properties: string[] = []): void {
    if (!this.host.agents().some((known) => known.name === agent)) {
      // A command left from an agent that is gone, on an Obsidian too old to remove it — or no runtime at all
      new Notice(this.host.agents().length
        ? `There is no agent called ${agent} any more.`
        : "There are no agents. Check Settings → Hiro Agent → Agents.");
      return;
    }
    const notePath = note?.path ?? "";
    new RequestModal(this.plugin.app,
                     { agent, noteName: note?.basename ?? "", hasSelection: selection.trim().length > 0, properties },
                     ({ message, include }) => {
      const built = buildContext(notePath, selection, include, properties);
      if (built.truncated) new Notice(`The selection was long; the agent gets its first ${MAX_SELECTION} characters.`);
      void this.host.run(agent, message, built.context);
    }).open();
  }

  private currentSelection(): string {
    return this.plugin.app.workspace.activeEditor?.editor?.getSelection() ?? "";
  }
}
