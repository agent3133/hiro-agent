/**
 * A note given only a name, made as Obsidian makes one the user creates (#435): the port offers `newNote` only on an
 * Obsidian with `FileManager.createNewNote` (1.16), and what it makes is recorded for undo. And a property's menu
 * reaches the model as a line of context.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { withContext } from "../inprocess/InProcessAgent";
import { makeApp, type TestApp } from "../testing/obsidian";
import { obsidianVault } from "./obsidianVault";

let t: TestApp;

beforeEach(async () => {
  t = await makeApp({ "Notes/plain.md": "PLAIN" });
});

afterEach(async () => {
  await t.cleanup();
});

describe("the port's newNote (#435)", () => {
  it("is absent on an Obsidian without createNewNote, so a bare name goes to the root as before", () => {
    expect(obsidianVault(t.app as never).newNote).toBeUndefined();
  });

  it("names the default folder for new notes, and the root as empty", () => {
    t.app.fileManager.allowNewNotes("Inbox", "");
    expect(obsidianVault(t.app as never).newNote!.folder()).toBe("Inbox");
    t.app.fileManager.allowNewNotes("", "");
    expect(obsidianVault(t.app as never).newNote!.folder()).toBe("");
  });

  it("creates the note in a folder that does not exist yet, from the template, and records it as a create", async () => {
    t.app.fileManager.allowNewNotes("Inbox", "# {{title}}\n");
    const changes: { op: string; path: string; before: string | null; after: string | null }[] = [];
    const vault = obsidianVault(t.app as never, { record: (change) => void changes.push(change) });

    expect(await vault.newNote!.create("Inbox/Idea.md")).toBe("Inbox/Idea.md");

    expect(t.app.fileManager.newNoteCalls).toEqual([{ parent: "Inbox", name: "Idea" }]);
    expect(await readFile(join(t.root, "Inbox", "Idea.md"), "utf-8")).toBe("# {{title}}\n");
    expect(changes).toEqual([{ op: "create", path: "Inbox/Idea.md", before: null, after: "# {{title}}\n" }]);
  });
});

describe("a property's menu as context (#435)", () => {
  it("adds the properties after the note, and nothing for an empty or malformed list", () => {
    expect(withContext("Fill it in", { active_note: "Notes/a.md", properties: ["status", "due"] }))
      .toBe("Fill it in\n\n[Active note: Notes/a.md]\n\n[Properties: status, due]");
    expect(withContext("x", { properties: [] })).toBe("x");
    expect(withContext("x", { properties: "status" })).toBe("x");
  });
});
