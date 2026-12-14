/**
 * The agent's tools that only work inside Obsidian (#81), driven through `obsidian agent:tool` against the vault that
 * is open in Obsidian. Everything happens in `_agent-smoke/`, which is emptied first and last.
 *
 * Needs: Obsidian running with the vault open, Settings → Hiro Agent → Advanced → Developer
 * on, and the `obsidian` command on PATH. The suite reloads the plugin first, so the build on disk is what it tests.
 *
 * Run from plugin/:  node tests/run-smoke.mjs <vault name> tests/obsidian-tools.smoke.ts
 */

import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A one-page PDF, built with the byte offsets its cross-reference table needs. */
function onePagePdf(text = "Smoke page"): Buffer {
  const stream = `BT /F1 18 Tf 20 40 Td (${text}) Tj ET`;
  // Wide enough for the whole line: pdf.js gives only the text that lies on the page (2026-10-05)
  const width = Math.max(200, 40 + text.length * 12);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

const SEE_TEXT = "(if you cannot see images, call read_attachment again with as_text true for the text layer)";
const ATTACHMENTS: Record<string, Buffer> = {
  // A 1×1 PNG
  "pixel.png": Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
  "one page.pdf": onePagePdf(),
  // Enough text per page that the PDF is read as text by default (#246)
  "text page.pdf": onePagePdf("Invoice 2026-118. ".repeat(14).trim()),
  "data.csv": Buffer.from("a,b\n1,2\n"),
  "archive.zip": Buffer.from("PK not really a zip"),
  "voice.mp3": Buffer.from("not really audio"),
  // Images the model server cannot load as they are (#380): a BMP to convert, a TIFF and an empty file to refuse
  "red.bmp": oneRedPixelBmp(),
  "scan.tiff": Buffer.from("II*\u0000\u0008\u0000\u0000\u0000", "latin1"),
  "empty.png": Buffer.alloc(0),
};

/** A 1×1 red BMP, 24 bits a pixel: the file header, the info header, one row padded to four bytes. */
function oneRedPixelBmp(): Buffer {
  const bmp = Buffer.alloc(58);
  bmp.write("BM", 0, "latin1");
  bmp.writeUInt32LE(58, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(1, 18);
  bmp.writeInt32LE(1, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(4, 34);
  bmp.set([0x00, 0x00, 0xff, 0x00], 54);
  return bmp;
}

const vault = process.argv[2];
const DIR = "_agent-smoke";

let failures = 0;
function check(what: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"}  ${what}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failures += 1;
}

/** One tool call through the CLI: its answer as the model would read it. */
function tool(name: string, args: Record<string, unknown> = {}, flags: string[] = []): string {
  const result = spawnSync("obsidian", [`vault=${vault}`, "agent:tool", `name=${name}`, `args=${JSON.stringify(args)}`, ...flags],
                           { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000, shell: false });
  if (result.error) throw result.error;
  return (result.stdout || result.stderr).trim();
}
const confirmed = (name: string, args: Record<string, unknown>): string => tool(name, args, ["confirm"]);

// Test the build on disk, not whatever Obsidian loaded earlier: a run against a stale plugin once reported a
// missing guard as broken. Reloading restarts the plugin (and its runtime), as switching it off and on does.
const reload = spawnSync("obsidian", [`vault=${vault}`, "plugin:reload", "id=agent"], { encoding: "utf-8", timeout: 30_000 });
if (reload.error || !/Reloaded/.test(reload.stdout ?? "")) {
  console.log(`Obsidian did not reload the plugin: ${reload.error?.message ?? reload.stdout ?? ""}`.trim());
  console.log("Is Obsidian running with this vault, and the `obsidian` command on PATH?");
  process.exit(2);
}
// move_note with link updates is refused while Obsidian is minimized (#207), and the suite moves notes: say so
const visibility = spawnSync("obsidian", [`vault=${vault}`, "eval", "code=activeDocument.visibilityState"],
                             { encoding: "utf-8", timeout: 30_000 }).stdout ?? "";
if (visibility.includes("hidden")) {
  console.log("Obsidian's window is minimized: moving notes is refused then (#207). Bring the window up and run again.");
  process.exit(2);
}
const answers = (text: string): boolean => text.startsWith("#") || text.startsWith("No tags");
let probe = "";
for (let attempt = 0; attempt < 20 && !answers(probe); attempt++) {
  if (attempt) spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 500)"]);
  probe = tool("list_tags", { limit: 1 });
}
if (!answers(probe)) {
  console.log(`agent:tool did not answer: ${probe}`);
  console.log("Is Settings → Hiro Agent → Advanced → Developer on?");
  process.exit(2);
}

const ALPHA = `${DIR}/Alpha.md`;
const BETA = `${DIR}/Beta.md`;
const GAMMA = `${DIR}/Sub/Gamma.md`;
const NAMESAKE = `${DIR}/Other/Alpha.md`;
const LONELY = `${DIR}/Lonely.md`;
const LONELY_NAMESAKE = `${DIR}/Other/Lonely.md`;
const LONELY_MOVED = `${DIR}/Lonely moved.md`;
// The test vault keeps its templates in Templates/ (templates.json); the smoke template is removed again
const TEMPLATE = "Templates/_agent-smoke template.md";
const FROM_TEMPLATE = `${DIR}/From template.md`;
const EMBEDS = `${DIR}/Embeds.md`;
const pad = (n: number): string => String(n).padStart(2, "0");
const now = new Date();
const TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
function cleanUp(): void {
  for (const path of [ALPHA, BETA, GAMMA, NAMESAKE, LONELY, LONELY_NAMESAKE, LONELY_MOVED, TEMPLATE, FROM_TEMPLATE, EMBEDS]) {
    confirmed("delete_note", { path });
  }
}

cleanUp();
tool("create_note", { path: ALPHA, content: "# Alpha\n\n## Section\n\n- [ ] open task\n- [x] done task\n\n"
                                          + "Links to [[Beta]] and [[Missing Note]]. #smoketag\n" });
tool("create_note", { path: BETA, content: "---\ntags: [smoketag, other]\nstatus: draft\n---\nBack to [[Alpha|the alpha]].\n" });

try {
  // Links, from Obsidian's index
  check("backlinks come from the index", tool("get_backlinks", { path: BETA }) === ALPHA, tool("get_backlinks", { path: BETA }));
  check("a link through an alias counts as a backlink", tool("get_backlinks", { path: "Alpha" }) === BETA,
        tool("get_backlinks", { path: "Alpha" }));
  const out = tool("get_outlinks", { path: ALPHA });
  check("outlinks are resolved paths, a missing note marked", out === `${BETA}\nMissing Note (unresolved)`, out);
  const broken = tool("find_broken_links");
  check("a broken link is listed", broken.includes(`${ALPHA} -> Missing Note`), broken);
  // A scoped agent sees only its folders' broken links (#167)
  const scopedBroken = tool("find_broken_links", {}, [`scope=${DIR}/Sub`]);
  check("find_broken_links keeps to the agent's folders", !scopedBroken.includes(ALPHA), scopedBroken);
  check("note_outline on a note without headings says so", tool("note_outline", { path: BETA }) === "No headings in this note",
        tool("note_outline", { path: BETA }));

  // Tags, tasks and headings
  const tags = tool("list_tags", {}, [`scope=${DIR}`]);
  check("tags are counted per note, frontmatter and inline", tags.split("\n").includes("#smoketag (2)"), tags);
  check("a scoped agent sees only its folder's tags", !tags.includes("#project"), tags);
  check("todo tasks", tool("list_tasks", { path: DIR }) === `${ALPHA}:5: - [ ] open task`, tool("list_tasks", { path: DIR }));
  check("done tasks", tool("list_tasks", { path: DIR, status: "done" }) === `${ALPHA}:6: - [x] done task`);
  check("a bad status says so", tool("list_tasks", { status: "later" }) === "Error: status must be todo, done or all");
  check("the outline is an indented tree", tool("note_outline", { path: ALPHA }) === "Alpha\n  Section",
        tool("note_outline", { path: ALPHA }));

  // Metadata, from the note itself
  check("metadata as Python's JSON", tool("get_metadata", { path: BETA }) === '{"tags": ["smoketag", "other"], "status": "draft"}',
        tool("get_metadata", { path: BETA }));
  const set = tool("update_metadata", { path: BETA, key: "status", value: "done" });
  check("update_metadata says what it stored", set === `Set status to 'done' (text) in '${BETA}'`, set);
  check("the new value reads back at once", tool("get_metadata", { path: BETA }).includes('"status": "done"'));

  // Destructive tools
  const refused = tool("move_note", { from_path: "Beta", to_path: `${DIR}/Sub/Gamma` });
  check("a destructive tool needs the confirm flag, and names the note it would move",
        refused.startsWith("Error: 'move_note' is destructive") && refused.includes(`"from_path":"${BETA}"`), refused);
  const moved = confirmed("move_note", { from_path: BETA, to_path: `${DIR}/Sub/Gamma` });
  check("move_note moves, and says how many notes' links changed",
        moved === `Moved note from '${BETA}' to '${GAMMA}'; updated links in 1 note(s)`, moved);
  check("Obsidian rewrote the link", tool("read_note", { path: ALPHA }).includes("Gamma"), tool("read_note", { path: ALPHA }));
  check("backlinks follow the move", tool("get_backlinks", { path: GAMMA }) === ALPHA, tool("get_backlinks", { path: GAMMA }));
  check("moving onto a note refuses", confirmed("move_note", { from_path: ALPHA, to_path: GAMMA })
        === `Error: a note already exists at '${GAMMA}'`);
  tool("create_note", { path: NAMESAKE, content: "Another note called Alpha.\n" });
  const ambiguous = confirmed("move_note", { from_path: ALPHA, to_path: `${DIR}/Renamed` });
  check("a note that shares its name with another is not moved with link updates",
        ambiguous.startsWith("Error: another note is also called 'Alpha'") && ambiguous.includes(NAMESAKE), ambiguous);
  check("…and nothing moved", tool("read_note", { path: ALPHA }).startsWith("# Alpha"));
  const plain = confirmed("move_note", { from_path: ALPHA, to_path: `${DIR}/Renamed`, update_links: false });
  check("with update_links=false it moves", plain === `Moved note from '${ALPHA}' to '${DIR}/Renamed.md'`, plain);
  confirmed("move_note", { from_path: `${DIR}/Renamed`, to_path: ALPHA, update_links: false });
  // "Rename X to Y" with just "Y": a rename in place, not a move to the vault root (#229)
  const inPlace = confirmed("move_note", { from_path: ALPHA, to_path: "Alpha renamed", update_links: false });
  check("a new name without a folder keeps the note's folder (#229)",
        inPlace === `Moved note from '${ALPHA}' to '${DIR}/Alpha renamed.md'`, inPlace);
  confirmed("move_note", { from_path: `${DIR}/Alpha renamed`, to_path: "Alpha", update_links: false });
  // An agent limited to some folders hears that a namesake exists elsewhere, not where (#162)
  const scoped = tool("move_note", { from_path: ALPHA, to_path: `${DIR}/Renamed` },
                      ["confirm", `scope=${DIR}/Alpha.md,${DIR}/Renamed.md,${DIR}/Sub`]);
  check("a namesake outside the agent's folders is counted, not named",
        scoped.includes("1 outside the folders you may use") && !scoped.includes(NAMESAKE), scoped);
  // A namesake no note links to by name leaves nothing to rewrite: the move goes ahead (#162)
  tool("create_note", { path: LONELY, content: "Nobody links here.\n" });
  tool("create_note", { path: LONELY_NAMESAKE, content: "Nor here.\n" });
  const lonely = confirmed("move_note", { from_path: LONELY, to_path: LONELY_MOVED });
  check("a note with a namesake but no links by name moves with update_links",
        lonely === `Moved note from '${LONELY}' to '${LONELY_MOVED}'`, lonely);
  check("open_in_obsidian opens it", tool("open_in_obsidian", { path: ALPHA }) === `Opened '${ALPHA}' in Obsidian`);
  const deleted = confirmed("delete_note", { path: GAMMA });
  check("delete_note uses the vault's trash setting", /^(Moved note|Deleted note)/.test(deleted), deleted);
  check("a deleted note is gone", tool("read_note", { path: GAMMA }).startsWith("Error: note not found"));
  // Nothing to delete or move: no question, the error at once (2026-10-05)
  check("delete_note of a missing note fails without asking",
        tool("delete_note", { path: GAMMA }).startsWith("Error: note not found"), tool("delete_note", { path: GAMMA }));
  check("move_note of a missing note fails without asking",
        tool("move_note", { from_path: GAMMA, to_path: "Nowhere.md" }).startsWith("Error: source note not found"));

  // Core plugins and TaskNotes (#82)
  // The path on the first line; a note that does not exist yet says so on the next (2026-10-05)
  const today = tool("daily_note");
  check("daily_note follows the Daily notes settings", today.split("\n")[0] === `Journal/Daily/${TODAY}.md`, today);
  check("daily_note for a day without a note says it is not created yet",
        tool("daily_note", { date: "2026-01-05" }) === "Journal/Daily/2026-01-05.md\n[Not created yet.]");
  check("a date that is not one says so", tool("daily_note", { date: "soon" }).startsWith("Error: 'soon' is not a date"));
  tool("create_note", { path: TEMPLATE, content: "# {{title}}\nDate: {{date}}\nYear: {{date:YYYY}}\n" });
  const templates = tool("list_templates");
  check("list_templates names the templates in the Templates folder",
        templates.split("\n").includes("_agent-smoke template") && templates.split("\n").includes("Meeting"), templates);
  const made = tool("create_from_template", { template: "_agent-smoke template", path: `${DIR}/From template`, title: "Hello" });
  check("create_from_template creates the note", made === `Created '${FROM_TEMPLATE}' from template '_agent-smoke template'`, made);
  check("…with the title and dates filled in", tool("read_note", { path: FROM_TEMPLATE })
        === `# Hello\nDate: ${TODAY}\nYear: ${now.getFullYear()}`, tool("read_note", { path: FROM_TEMPLATE }));  // answers are trimmed
  check("an unknown template says so", tool("create_from_template", { template: "nope", path: `${DIR}/X` })
        === "Error: no template 'nope' (use list_templates)");
  check("create_from_template does not overwrite", tool("create_from_template", { template: "_agent-smoke template",
        path: FROM_TEMPLATE }) === `Error: note already exists at '${FROM_TEMPLATE}'`);
  const task = tool("create_tasknote", { title: "'Smoke task'", projects: "Agent smoke" });
  check("create_tasknote goes through TaskNotes, or says it is not there",
        task.startsWith("Created TaskNotes task 'Smoke task'") || task.startsWith("Error: creating a TaskNotes task needs"), task);
  const taskPath = / at '([^']+)'$/.exec(task)?.[1];
  if (taskPath) {
    // Narrowed to its project: a vault with more than 30 tasks cuts a plain listing short
    const listed = tool("list_tasknotes", { status: "all", project: "Agent smoke" });
    check("…and list_tasknotes finds the task note TaskNotes filed", listed.startsWith(`${taskPath} — status:`), listed);
    confirmed("delete_note", { path: taskPath });
  }
  check("a scoped agent has no create_tasknote", tool("create_tasknote", { title: "x" }, ["scope=Elsewhere"])
        === "Error: no tool 'create_tasknote'");

  // Web (#84) — needs a network connection
  const page = tool("web_fetch", { url: "http://example.com" });
  // example.com dropped its heading and link in 2026: its title and its one sentence are what is left
  check("web_fetch reads a page as Markdown, headed by its title (http becomes https)",
        page.startsWith("# Example Domain") && page.includes("for use in documentation examples"), page.slice(0, 200));
  check("an unreachable page says so", tool("web_fetch", { url: "https://nothing.invalid/" }).startsWith("Error: Could not fetch URL:"));
  check("there is no web_search", tool("web_search", { query: "x" }) === "Error: no tool 'web_search'");

  // Attachments (#84): written straight into the vault, as no tool writes binary files
  const vaultPath = /^path\t(.+)$/m.exec(spawnSync("obsidian", [`vault=${vault}`, "vault"], { encoding: "utf-8" }).stdout ?? "")?.[1];
  check("the CLI names the vault's folder", Boolean(vaultPath));
  if (vaultPath) {
    for (const [name, data] of Object.entries(ATTACHMENTS)) writeFileSync(join(vaultPath, DIR, name), data);
    let seen = "";
    for (let attempt = 0; attempt < 20 && !seen.startsWith("Image"); attempt++) {
      if (attempt) spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 300)"]);
      seen = tool("read_attachment", { path: `${DIR}/pixel.png` });
    }
    check("an image is given to the model", seen === `Image '${DIR}/pixel.png':\n[image]`, seen);
    check("a bare file name is found as Obsidian resolves embeds",
          tool("read_attachment", { path: "pixel.png" }) === "Image 'pixel.png':\n[image]");
    check("…and by an agent limited to the folder it is in (#387)",
          tool("read_attachment", { path: "pixel.png" }, [`scope=${DIR}`]) === "Image 'pixel.png':\n[image]");
    // Through Obsidian's own image decoder (#380); format=json would show the PNG, the text answer names the image
    check("a BMP is converted and given as an image", tool("read_attachment", { path: `${DIR}/red.bmp` })
          === `Image '${DIR}/red.bmp':\n[image]`, tool("read_attachment", { path: `${DIR}/red.bmp` }));
    check("a TIFF is refused, saying to save it as PNG or JPEG", tool("read_attachment", { path: `${DIR}/scan.tiff` })
          === `Error: '${DIR}/scan.tiff' is a TIFF image, which cannot be shown to the model, so what it shows is unknown: `
            + "do not guess it from the file's name. Ask the user to save it as PNG or JPEG.");
    check("an empty image file is refused", tool("read_attachment", { path: `${DIR}/empty.png` })
          === `Error: '${DIR}/empty.png' is empty (0 bytes), so there is no image to show`);
    const pdf = tool("read_attachment", { path: `${DIR}/one page.pdf` });
    check("a PDF is rendered page by page", pdf === `PDF '${DIR}/one page.pdf' — 1 page(s), as page images ${SEE_TEXT}:\nPage 1/1:\n[image]`, pdf);
    // Its text layer, for models without vision, and a page it does not have (#166, #167)
    const pdfText = tool("read_attachment", { path: `${DIR}/one page.pdf`, as_text: true });
    check("a PDF's text with as_text", pdfText === `PDF '${DIR}/one page.pdf' — 1 page(s), as text:\n\nPage 1/1:\nSmoke page`, pdfText);
    // A PDF with a text layer comes as text unless images are asked for; one with too little text stays images (#246)
    const textPdf = tool("read_attachment", { path: `${DIR}/text page.pdf` });
    check("a PDF with a text layer is read as text by default", textPdf.startsWith(`PDF '${DIR}/text page.pdf' — 1 page(s), as text:`)
          && textPdf.includes("Invoice 2026-118.") && textPdf.endsWith("read it with as_text false.]"), textPdf);
    const textPdfImages = tool("read_attachment", { path: `${DIR}/text page.pdf`, as_text: false });
    check("as_text false shows its pages", textPdfImages === `PDF '${DIR}/text page.pdf' — 1 page(s), as page images ${SEE_TEXT}:\nPage 1/1:\n[image]`, textPdfImages);
    // A page as Obsidian embeds it (#386)
    const embedded = tool("read_attachment", { path: `![[${DIR}/text page.pdf#page=1]]` });
    // Page 1 of a one-page PDF is all of it, which the answer calls "1 page(s)"
    check("an embed with #page= reads that page", embedded.startsWith(`PDF '${DIR}/text page.pdf' — 1 page(s), as text:`)
          && embedded.includes("Invoice 2026-118."), embedded);
    check("a page the PDF does not have says so", tool("read_attachment", { path: `${DIR}/one page.pdf`, pages: "2" })
          === "Error: the PDF has pages 1-1; '2' is not among them");
    const csv = tool("read_attachment", { path: `${DIR}/data.csv` });
    check("a CSV file is read as text (#210)", csv === `File '${DIR}/data.csv' — 2 lines:\n\na,b\n1,2`, csv);
    check("an unsupported type says so", tool("read_attachment", { path: `${DIR}/archive.zip` })
          .startsWith("Error: unsupported attachment type '.zip'"));
    check("a broken recording says why it was not transcribed",
          tool("read_attachment", { path: `${DIR}/voice.mp3` }).startsWith("Error: could not transcribe 'voice.mp3'"),
          tool("read_attachment", { path: `${DIR}/voice.mp3` }));
    check("a missing attachment says so", tool("read_attachment", { path: "nothing-here.png" })
          === "Error: attachment 'nothing-here.png' not found anywhere in the vault");

    // Attachments move and go to the trash like notes, their embeds following them (#215)
    tool("create_note", { path: EMBEDS, content: "Look: ![[pixel.png]]\n" });
    let movedImage = "";
    for (let attempt = 0; attempt < 10 && !movedImage.startsWith("Moved"); attempt++) {
      if (attempt) spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 300)"]);
      movedImage = confirmed("move_note", { from_path: "pixel.png", to_path: `${DIR}/Images/dot` });
    }
    check("move_note moves an attachment by its bare name, keeping its extension",
          movedImage.startsWith(`Moved attachment from '${DIR}/pixel.png' to '${DIR}/Images/dot.png'; updated links in 1 note(s)`)
          && movedImage.includes("Undo does not cover attachments"), movedImage);
    check("…and the embed follows it", tool("read_note", { path: EMBEDS }).includes("![[dot.png]]")
          || tool("read_note", { path: EMBEDS }).includes("Images/dot.png"), tool("read_note", { path: EMBEDS }));
    // Where it goes is the vault's setting (#322): the answer names the trash, or says it is gone
    const trashed = confirmed("delete_note", { path: `${DIR}/Images/dot.png` });
    check("delete_note deletes an attachment, where the vault keeps deleted files",
          /^(Moved attachment '|Deleted attachment at ')/.test(trashed) && trashed.includes(`${DIR}/Images/dot.png`), trashed);
    for (const name of Object.keys(ATTACHMENTS)) rmSync(join(vaultPath, DIR, name), { force: true });

    // Bases (#230): a .base file by its name, and a definition whose `this.file` is the note named
    writeFileSync(join(vaultPath, DIR, "Smoke.base"), `filters:\n  and:\n    - file.inFolder("${DIR}")\n    - file.ext == "md"\n`
      + "views:\n  - type: table\n    name: Notes\n    order: [file.name]\n    sort:\n      - property: file.name\n        direction: ASC\n");
    let based = "";
    for (let attempt = 0; attempt < 10 && !based.startsWith("Base "); attempt++) {
      if (attempt) spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 300)"]);
      based = tool("query_base", { base: "Smoke" });
    }
    check("query_base runs a .base file found by its name", based.startsWith(`Base '${DIR}/Smoke.base', view 'Notes' — `)
          && based.includes(`| ${ALPHA} |`), based.slice(0, 300));
    const own = tool("query_base", { definition: "filters:\n  and:\n    - file.path == this.file.path\n", note: ALPHA });
    check("…and a definition, with this.file meaning the note given", own.includes(`| ${ALPHA} |`) && own.includes("— 1 row:"),
          own.slice(0, 300));
    // A definition that matches nothing gets the filter syntax with the answer (#246)
    const nothing = tool("query_base", { definition: "filters:\n  and:\n    - file.hasTag(\"no-such-tag-anywhere\")\n" });
    check("a definition that matches nothing says how filters are written", nothing.includes("no note matches its filters")
          && nothing.includes("A definition's filters, for example:"), nothing);
    const neither = tool("query_base", {});
    check("with neither base nor definition, the error says to read the note and pass its block as definition (#432)",
          neither.startsWith("Error: give base") && neither.includes("read_note") && neither.includes("as definition"), neither);
    check("…and is withheld from an agent limited to some folders", tool("query_base", { base: "Smoke" }, [`scope=${DIR}`])
          === "Error: no tool 'query_base'");
    rmSync(join(vaultPath, DIR, "Smoke.base"), { force: true });

    // Recordings (#84): whisper.cpp and ffmpeg, as the runtime's audio settings name them
    const made = (name: string, args: string[]): boolean =>
      spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...args, join(vaultPath, DIR, name)], { stdio: "ignore" }).status === 0;
    // A different tone on every run: a transcript of the same audio anywhere in the vault is its cache — the one an
    // earlier run left in .trash too — and the first read here must be a new transcription (#372)
    const frequency = 300 + Math.floor(Math.random() * 600);
    if (made("tone.m4a", ["-f", "lavfi", "-i", `sine=frequency=${frequency}:duration=2`])
        && made("clip.mp4", ["-f", "lavfi", "-i", "testsrc=duration=3:size=160x120:rate=10", "-f", "lavfi",
                             "-i", "sine=frequency=330:duration=3", "-shortest", "-pix_fmt", "yuv420p"])) {
      tool("create_note", { path: `${DIR}/Memo.md`, content: "# Memo\n\n![[tone.m4a]]\n\nafter\n" });
      let heard = "";
      for (let attempt = 0; attempt < 20 && !heard.startsWith("Transcript") && !heard.startsWith("Error: could"); attempt++) {
        if (attempt) spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 300)"]);
        heard = tool("read_attachment", { path: "tone.m4a" });
      }
      if (heard.includes("audio transcription is disabled")) {
        console.log("      (audio is off in the settings: recordings not checked)");
      } else {
        check("a recording is transcribed and saved below its embed",
              heard.startsWith("Transcript of 'tone.m4a' (") && heard.includes("new transcription")
              && heard.includes(`saved in ${DIR}/Memo.md`), heard);
        const memo = tool("read_note", { path: `${DIR}/Memo.md` });
        check("…as a transcript callout under the embed, the rest of the note kept",
              memo.includes("![[tone.m4a]]\n> [!transcript]- Transcript: tone.m4a") && memo.trimEnd().endsWith("after"), memo);
        check("the second read comes from the cache", tool("read_attachment", { path: "tone.m4a" }).includes("from cache"));
        const clip = tool("read_attachment", { path: `${DIR}/clip.mp4` });
        check("a video gives frames and the transcript of its sound",
              /^Video '.+clip\.mp4' — \d+ frame\(s\) sampled at [\d.]+ fps:/.test(clip) && clip.includes("[image]")
              && clip.includes("Transcript of 'clip.mp4'"), clip.slice(0, 300));
      }
      confirmed("delete_note", { path: `${DIR}/Memo.md` });
      confirmed("delete_note", { path: `${DIR}/clip.mp4.transcript.md` });
    } else {
      console.log("      (ffmpeg is not on PATH: recordings not checked)");
    }
    for (const name of ["tone.m4a", "clip.mp4"]) rmSync(join(vaultPath, DIR, name), { force: true });
  }

  // Scope
  check("a scoped agent cannot read backlinks outside its folder",
        tool("get_backlinks", { path: ALPHA }, ["scope=Elsewhere"]).includes("outside this agent's allowed scope"));
} finally {
  cleanUp();
}

console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
