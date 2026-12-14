// @vitest-environment jsdom
// The file and property right-click menus the agent commands add (#435, Obsidian 1.16 for properties): "Ask the agent
// about this note", about a file, and about a property or properties. The request box they open is about the item
// the menu was opened on, not the note that is open.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSummary } from "../api/types";
import { buttonNamed, makeApp, Menu, Notice, Plugin, setApiVersion, type TestApp, type TFile, type TFolder } from "../testing/obsidian";

import { AgentCommands, type CommandHost } from "./AgentCommands";
import type { NoteContext } from "./context";

const HIRO: AgentSummary = { name: "Hiro", description: "The default helper" };

/** A plugin that keeps the commands it registers, as the other agent command tests do. */
class CapturingPlugin extends Plugin {
  commands: { id: string; name: string; callback?: () => void }[] = [];
  override addCommand(command: { id: string; name: string; callback?: () => void }): unknown {
    this.commands.push(command);
    return command;
  }
}

let t: TestApp;

beforeEach(async () => {
  document.body.replaceChildren();
  Notice.shown = [];
  t = await makeApp({ "Notes/Alpha.md": "Some text\n", "Notes/Beta.md": "Other text\n" });
});

afterEach(async () => {
  setApiVersion("1.15.1");
  await t.cleanup();
});

/** The commands registered for the vault, with *activeFile* as the note that is open (null: none), the host's run spied. */
function registerWith(activeFile: TFile | null): {
  run: ReturnType<typeof vi.fn<(agent: string, message: string, context: NoteContext | undefined) => Promise<void>>>;
} {
  (t.app.workspace as unknown as { getActiveFile: () => TFile | null }).getActiveFile = () => activeFile;
  const plugin = new CapturingPlugin(t.app);
  const run = vi.fn<(agent: string, message: string, context: NoteContext | undefined) => Promise<void>>(async () => undefined);
  const host: CommandHost = { agents: () => [HIRO], defaultAgent: () => HIRO.name, run };
  new AgentCommands(plugin as never, host).registerFixed();
  return { run };
}

/** The request box the menu opened: its content element, or null when none is open. */
function requestBox(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".obsidian-agent-request");
}

function requestInput(): HTMLTextAreaElement {
  return requestBox()!.querySelector("textarea")!;
}

describe("the file menu", () => {
  it("adds one item, 'Ask the agent about this note' with the bot icon, to a note's menu", () => {
    registerWith(null);
    const menu = new Menu();
    t.app.workspace.trigger("file-menu", menu, t.app.vault.getFileByPath("Notes/Alpha.md"));
    expect(menu.items).toHaveLength(1);
    expect(menu.items[0].title).toBe("Ask the agent about this note");
    expect(menu.items[0].icon).toBe("bot");
  });

  it("adds no item to a folder's menu", () => {
    registerWith(null);
    const menu = new Menu();
    const folder: TFolder | null = t.app.vault.getFolderByPath("Notes");
    expect(folder).not.toBeNull();
    t.app.workspace.trigger("file-menu", menu, folder);
    expect(menu.items).toHaveLength(0);
  });

  it("adds 'Ask the agent about this file' to the menu of a file that is not a note", async () => {
    await t.app.vault.adapter.write("Inbox/a.pdf", "x");
    registerWith(null);
    const menu = new Menu();
    t.app.workspace.trigger("file-menu", menu, t.app.vault.getFileByPath("Inbox/a.pdf"));
    expect(menu.items).toHaveLength(1);
    expect(menu.items[0].title).toBe("Ask the agent about this file");
  });

  it("asks about the note the menu was opened on, not the note that is open", async () => {
    const { run } = registerWith(t.app.vault.getFileByPath("Notes/Beta.md"));
    const menu = new Menu();
    t.app.workspace.trigger("file-menu", menu, t.app.vault.getFileByPath("Notes/Alpha.md"));
    await menu.items[0].click();
    expect(requestBox()).not.toBeNull();
    requestInput().value = "Summarise it";
    await buttonNamed(requestBox()!, "Ask").click();
    expect(run).toHaveBeenCalledExactlyOnceWith("Hiro", "Summarise it", { active_note: "Notes/Alpha.md" });
  });
});

describe("the property menu", () => {
  it("adds nothing at the default Obsidian version, 1.15.1", () => {
    registerWith(null);
    expect(t.app.workspaceHandlers.has("property-menu")).toBe(false);
  });

  it("adds 'Ask the agent about this property' for one property, at Obsidian 1.16.0", () => {
    setApiVersion("1.16.0");
    registerWith(null);
    const menu = new Menu();
    t.app.workspace.trigger("property-menu", menu, ["status"], "frontmatter");
    expect(menu.items).toHaveLength(1);
    expect(menu.items[0].title).toBe("Ask the agent about this property");
  });

  it("adds 'Ask the agent about these properties' for two or more properties, at Obsidian 1.16.0", () => {
    setApiVersion("1.16.0");
    registerWith(null);
    const menu = new Menu();
    t.app.workspace.trigger("property-menu", menu, ["status", "due"], "frontmatter");
    expect(menu.items).toHaveLength(1);
    expect(menu.items[0].title).toBe("Ask the agent about these properties");
  });

  it("adds no item when the menu names no properties, at Obsidian 1.16.0", () => {
    setApiVersion("1.16.0");
    registerWith(null);
    const menu = new Menu();
    t.app.workspace.trigger("property-menu", menu, [], "frontmatter");
    expect(menu.items).toHaveLength(0);
  });

  it("sends the request with the properties the menu named", async () => {
    setApiVersion("1.16.0");
    const { run } = registerWith(null);
    const menu = new Menu();
    t.app.workspace.trigger("property-menu", menu, ["status", "due"], "frontmatter");
    await menu.items[0].click();
    expect(requestBox()).not.toBeNull();
    requestInput().value = "Check these";
    await buttonNamed(requestBox()!, "Ask").click();
    expect(run).toHaveBeenCalledExactlyOnceWith("Hiro", "Check these", expect.anything());
    expect(run.mock.calls[0][2]?.properties).toEqual(["status", "due"]);
  });
});
