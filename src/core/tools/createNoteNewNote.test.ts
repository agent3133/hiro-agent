import { describe, expect, it, vi } from "vitest";

import { makeVault } from "../testing/vault";

describe("create_note with newNote", () => {
  it("writes bare name at Inbox folder when newNote.folder returns Inbox and content provided", async () => {
    const t = await makeVault({});
    t.vault.newNote = {
      folder: () => "Inbox",
      create: vi.fn(async (path) => { await t.write(path, "TEMPLATE"); return path; })
    };

    const result = await t.tool("create_note").run({ path: "Idea", content: "test content" });

    expect(result).toBe("Created note at 'Inbox/Idea.md'");
    expect(await t.exists("Inbox/Idea.md")).toBe(true);
    expect(await t.read("Inbox/Idea.md")).toBe("test content");
    expect(t.vault.newNote.create).not.toHaveBeenCalled();
  });

  it("calls newNote.create for bare name with empty content", async () => {
    const t = await makeVault({});
    t.vault.newNote = {
      folder: () => "Inbox",
      create: vi.fn(async (path) => { await t.write(path, "TEMPLATE"); return path; })
    };

    const result = await t.tool("create_note").run({ path: "Idea", content: "" });

    expect(t.vault.newNote.create).toHaveBeenCalledTimes(1);
    expect(t.vault.newNote.create).toHaveBeenCalledWith("Inbox/Idea.md");
    expect(result).toBe("Created note at 'Inbox/Idea.md'");
    expect(await t.read("Inbox/Idea.md")).toBe("TEMPLATE");
  });

  it("writes path with folder directly without calling newNote", async () => {
    const t = await makeVault({});
    t.vault.newNote = {
      folder: vi.fn(() => "Inbox"),
      create: vi.fn(async (path) => { await t.write(path, "TEMPLATE"); return path; })
    };

    const result = await t.tool("create_note").run({ path: "Notes/Idea", content: "" });

    expect(result).toBe("Created note at 'Notes/Idea.md'");
    expect(await t.exists("Notes/Idea.md")).toBe(true);
    expect(t.vault.newNote.create).not.toHaveBeenCalled();
    expect(t.vault.newNote.folder).not.toHaveBeenCalled();
  });

  it("writes bare name at root when no newNote exists", async () => {
    const t = await makeVault({});

    const result = await t.tool("create_note").run({ path: "Idea", content: "" });

    expect(result).toBe("Created note at 'Idea.md'");
    expect(await t.exists("Idea.md")).toBe(true);
  });

  it("writes bare name at root when newNote.folder returns empty string", async () => {
    const t = await makeVault({});
    t.vault.newNote = {
      folder: () => "",
      create: vi.fn(async (path) => { await t.write(path, "TEMPLATE"); return path; })
    };

    const result = await t.tool("create_note").run({ path: "Idea", content: "" });

    expect(result).toBe("Created note at 'Idea.md'");
    expect(await t.exists("Idea.md")).toBe(true);
  });

  it("refuses bare name when newNote folder is outside scope", async () => {
    const t = await makeVault({});
    t.vault.newNote = {
      folder: () => "Inbox",
      create: vi.fn(async (path) => { await t.write(path, "TEMPLATE"); return path; })
    };

    const result = await t.tool("create_note", ["Notes"]).run({ path: "Idea", content: "" });

    expect(result).toContain("Error");
    expect(await t.exists("Inbox/Idea.md")).toBe(false);
  });

  it("returns error when note already exists at Inbox folder", async () => {
    const t = await makeVault({ "Inbox/Idea.md": "existing content" });
    t.vault.newNote = {
      folder: () => "Inbox",
      create: vi.fn(async (path) => { await t.write(path, "TEMPLATE"); return path; })
    };

    const result = await t.tool("create_note").run({ path: "Idea", content: "" });

    expect(result).toContain("already exists at 'Inbox/Idea.md'");
    expect(await t.read("Inbox/Idea.md")).toBe("existing content");
  });
});

// The approval check looks at the note the tool writes, not at the vault's root (#453)
describe("create_note asks before overwriting the note in the new-note folder", () => {
  const inbox = () => ({ folder: () => "Inbox", create: vi.fn(async (path: string) => path) });
  const overwrite = (path: string) => ({ path, content: "replaced", overwrite: true });

  it("asks for a bare name whose note exists in the new-note folder", async () => {
    const t = await makeVault({ "Inbox/Foo.md": "precious text\n" });
    t.vault.newNote = inbox();
    expect(await t.tool("create_note").destructiveWhen!(overwrite("Foo"))).toBe(true);
  });

  it("does not ask when only the root holds that name: the note written is a new one", async () => {
    const t = await makeVault({ "Foo.md": "root note\n" });
    t.vault.newNote = inbox();
    expect(await t.tool("create_note").destructiveWhen!(overwrite("Foo"))).toBe(false);
  });

  it("judges a path with a folder at that path", async () => {
    const t = await makeVault({ "Notes/Foo.md": "text\n", "Inbox/Foo.md": "text\n" });
    t.vault.newNote = inbox();
    const create = t.tool("create_note");
    expect(await create.destructiveWhen!(overwrite("Notes/Foo"))).toBe(true);
    expect(await create.destructiveWhen!(overwrite("Archive/Foo"))).toBe(false);
  });

  it("judges a bare name at the root when Obsidian names no new-note folder", async () => {
    const t = await makeVault({ "Foo.md": "text\n" });
    expect(await t.tool("create_note").destructiveWhen!(overwrite("Foo"))).toBe(true);
  });
});
