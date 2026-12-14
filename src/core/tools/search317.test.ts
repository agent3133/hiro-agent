// Tests for search_vault (#317): matchTerms, hitLines with rarest, ranking by word count and modified time
import { describe, expect, it } from "vitest";

import { makeVault } from "../testing/vault";
import { makeSearchTools, matchTerms, hitLines, queryTerms } from "./searchTools";

describe("search_vault (#317)", () => {
  it("lists a note holding only one of the query words with its line starting with '<path> (1 of 2 words):'", async () => {
    const vault = await makeVault({
      "budget-note.md": "The budget was approved",
    });
    const result = await vault.tool("search_vault").run({ query: "budget atlas" });
    expect(result).toContain("budget-note.md (1 of 2 words):");
  });

  it("puts a note holding both words before a note holding one, whatever their file names", async () => {
    const vault = await makeVault({
      "a-both.md": "The budget and atlas kickoff",
      "z-one.md": "Only the budget",
    });
    const result = await vault.tool("search_vault").run({ query: "budget atlas" });
    const lines = result.split("\n");
    expect(lines[0].startsWith("a-both.md (2 of 2 words):")).toBe(true);
    expect(lines[1].startsWith("z-one.md (1 of 2 words):")).toBe(true);
  });

  it("puts the note with larger modified time first when both hold the same number of words", async () => {
    // The newer note is last by name, so only its time can put it first
    const vault = await makeVault({
      "a-old.md": "The budget atlas plan",
      "z-new.md": "The budget atlas plan",
    });
    const times: Record<string, number> = { "a-old.md": 1000, "z-new.md": 2000 };
    const withTimes = { ...vault.vault, modified: async (path: string) => times[path] };
    const search = makeSearchTools(withTimes)[0];
    const result = await search.run({ query: "budget atlas" });
    const lines = result.split("\n");
    expect(lines[0].startsWith("z-new.md")).toBe(true);
    expect(lines[1].startsWith("a-old.md")).toBe(true);
  });

  it("matchTerms drops words of one or two letters", () => {
    expect(matchTerms("the plan of an atlas")).toEqual(["the", "plan", "atlas"]);
  });

  it("matchTerms keeps short words when there are no longer ones", () => {
    expect(matchTerms("of an")).toEqual(["of", "an"]);
  });

  it("matchTerms keeps a quoted phrase even if its words are short", () => {
    expect(matchTerms('"go on" x')).toEqual(["go on"]);
  });

  it("does not list a note holding only the short word 'an' from query 'an atlas report'", async () => {
    const vault = await makeVault({
      "apple.md": "an apple",
    });
    const result = await vault.tool("search_vault").run({ query: "an atlas report" });
    expect(result).not.toContain("apple.md");
  });

  it("does not match a quoted phrase against a note holding the same words apart", async () => {
    const vault = await makeVault({
      "apart.md": "go here\non there",
    });
    const result = await vault.tool("search_vault").run({ query: '"go on"' });
    expect(result).not.toContain("apart.md");
  });

  it("with limit 1 and three matching notes, shows the best ranked one and a last line '[2 more notes match'", async () => {
    const vault = await makeVault({
      "a-two-words.md": "budget here\natlas there",
      "b-one-word.md": "only budget",
      "c-three-words.md": "budget atlas report",
    });
    const result = await vault.tool("search_vault").run({ query: "budget atlas report", limit: 1 });
    const lines = result.split("\n");
    expect(lines[0].startsWith("c-three-words.md (3 of 3 words):")).toBe(true);
    expect(lines[lines.length - 1].startsWith("[2 more notes match")).toBe(true);
  });

  it("a one-word query has no '(N of M words)' part: the line starts with '<path>: '", async () => {
    const vault = await makeVault({
      "budget.md": "The budget was approved",
    });
    const result = await vault.tool("search_vault").run({ query: "budget" });
    expect(result).toMatch(/^budget\.md: /);
  });

  it("hitLines with rarest puts the rarest word's lines first, then others in order", () => {
    const content = "atlas a\natlas b\nbudget c\natlas d";
    const hits = hitLines(content, ["atlas", "budget"], 3, "budget");
    expect(hits[0].line).toBe(3);
    expect(hits[1].line).toBe(1);
    expect(hits[2].line).toBe(2);
  });

  it("in the tool result for 'project budget', shows 'line 4:' before 'line 1:' when budget is rarer", async () => {
    const vault = await makeVault({
      "project-only.md": "project stuff\nmore project stuff",
      "both-words.md": "project line one\nfiller two\nfiller three\nbudget line four",
    });
    const result = await vault.tool("search_vault").run({ query: "project budget" });
    expect(result).toContain("line 4:");
    expect(result).toContain("line 1:");
    // Check that line 4 appears before line 1 in the output
    const line4Index = result.indexOf("line 4:");
    const line1Index = result.indexOf("line 1:");
    expect(line4Index).toBeLessThan(line1Index);
  });

  it("queryTerms('What is the budget of Project Atlas?') returns ['what','is','the','budget','of','project','atlas']: the question mark is gone", () => {
    expect(queryTerms("What is the budget of Project Atlas?")).toEqual(["what", "is", "the", "budget", "of", "project", "atlas"]);
  });

  it('queryTerms(`"atlas?"`) keeps "atlas?": punctuation inside quotes stays', () => {
    expect(queryTerms('"atlas?"')).toEqual(["atlas?"]);
  });

  it('queryTerms("(budget), atlas.") returns ["budget","atlas"]', () => {
    expect(queryTerms("(budget), atlas.")).toEqual(["budget", "atlas"]);
  });

  it("Over 25 notes that all hold 'the', and one of them ('z-target.md') also holds 'budget': search_vault for 'the budget' lists only z-target.md, its line starting 'z-target.md: ' (one counted word, so no '(N of M words)' part), and no other note", async () => {
    const notes: Record<string, string> = {};
    for (let i = 0; i < 25; i++) {
      notes[`note-${String(i).padStart(2, "0")}.md`] = "the content here";
    }
    notes["z-target.md"] = "the budget stuff";
    const vault = await makeVault(notes);
    const result = await vault.tool("search_vault").run({ query: "the budget" });
    expect(result).toContain("z-target.md: ");
    expect(result).not.toContain("(1 of 2 words)");
    // Only z-target.md should appear (no other note listed)
    const lines = result.split("\n").filter((l) => l.includes(".md"));
    expect(lines.length).toBe(1);
    expect(lines[0].startsWith("z-target.md: ")).toBe(true);
  });

  it("Over 25 notes that all hold 'the', search_vault for 'the' alone still lists notes (every word is common, so all are kept): the result holds '[' + 'more notes match' since 25 > the default limit 20", async () => {
    const notes: Record<string, string> = {};
    for (let i = 0; i < 25; i++) {
      notes[`note-${String(i).padStart(2, "0")}.md`] = "the content here";
    }
    const vault = await makeVault(notes);
    const result = await vault.tool("search_vault").run({ query: "the" });
    expect(result).toContain("more notes match");
  });

  it("Over only 5 notes that all hold 'atlas', and one also holds 'budget': search_vault for 'atlas budget' lists all 5 (too few notes for a word to stop counting), the first line starting with the budget note and '(2 of 2 words):'", async () => {
    const notes: Record<string, string> = {};
    for (let i = 0; i < 5; i++) {
      notes[`note-${i}.md`] = "atlas content here";
    }
    notes["budget-note.md"] = "atlas and budget here";
    const vault = await makeVault(notes);
    const result = await vault.tool("search_vault").run({ query: "atlas budget" });
    const lines = result.split("\n");
    expect(lines[0].startsWith("budget-note.md (2 of 2 words):")).toBe(true);
    // All 6 notes should be listed (5 + the budget note)
    const mdLines = lines.filter((l) => l.includes(".md"));
    expect(mdLines.length).toBe(6);
  });
});
