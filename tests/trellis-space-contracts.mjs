// kaminos-test: node
// The Hugging Face Space for TRELLIS.2 is the published page and nothing else.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const repoRoot = process.env.KAMINOS_ROOT ?? path.resolve(import.meta.dirname, "..");
const roots = [];
after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });

const { TRELLIS_PAGE, TRELLIS_PAGE_SOURCE } = await import(path.join(repoRoot, "scripts", "assemble-pages-site.mjs"));
async function assembled() {
  const { assembleTrellisSpace } = await import(path.join(repoRoot, "scripts", "assemble-trellis-space.mjs"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kaminos-space-"));
  roots.push(root);
  const out = path.join(root, "space");
  assembleTrellisSpace(out);
  return out;
}
const walk = (root, dir = root) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? walk(root, path.join(dir, entry.name)) : [path.relative(root, path.join(dir, entry.name))]);
const card = space => {
  const [, yaml] = /^---\n([\s\S]*?)\n---\n/.exec(fs.readFileSync(path.join(space, "README.md"), "utf8"));
  const field = name => new RegExp(`^${name}: (.*)$`, "m").exec(yaml)?.[1];
  const list = name => [...(new RegExp(`^${name}:\\n((?:- .*\\n?)+)`, "m").exec(yaml)?.[1] ?? "").matchAll(/^- (.*)$/gm)].map(m => m[1]);
  return { yaml, field, list };
};

test("the Space card opens the page and names the models it runs", async () => {
  const space = await assembled(), { field, list } = card(space);
  assert.equal(field("sdk"), "static");
  assert.ok(fs.existsSync(path.join(space, field("app_file"))), "app_file must exist in the Space");
  assert.ok(field("short_description").length <= 60, "Hugging Face cuts a short description at 60 characters");
  assert.deepEqual(list("models"), ["BasinShapers/trellis2-webgpu", "microsoft/TRELLIS.2-4B"]);
  assert.ok(list("tags").includes("webgpu"));
});

test("the Space page is the published page, byte for byte", async () => {
  const space = await assembled(), { field } = card(space);
  assert.equal(field("app_file"), TRELLIS_PAGE);
  assert.ok(fs.readFileSync(path.join(space, TRELLIS_PAGE)).equals(fs.readFileSync(path.join(repoRoot, TRELLIS_PAGE_SOURCE))));
});

test("everything the Space page loads is in the Space, and nothing else", async () => {
  const space = await assembled(), { field } = card(space), page = path.join(space, field("app_file"));
  const html = fs.readFileSync(page, "utf8");
  const entries = [...html.matchAll(/<script type="module" src="([^"]+)"/g), ...html.matchAll(/"three":"([^"]+)"/g)].map(m => path.resolve(path.dirname(page), m[1]));
  assert.equal(entries.length, 2);
  const pending = [...entries], seen = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    assert.ok(file.startsWith(space + path.sep), `${file} is outside the Space`);
    assert.ok(fs.existsSync(file), `${path.relative(space, file)} is missing from the Space`);
    if (!/[.]m?js$/.test(file)) continue;
    for (const [, spec] of fs.readFileSync(file, "utf8").matchAll(/(?:import|export)\s[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]/g)) pending.push(path.resolve(path.dirname(file), spec));
  }
  const files = walk(space);
  assert.ok(files.some(file => file.endsWith(".wasm")), "the UV and simplification WASM files");
  assert.ok(files.includes("models/trellis2/assets/example.jpg"));
  assert.ok(!files.some(file => /\.(?:bin|npz|safetensors|py)$/.test(file)), "no weights or tooling");
  for (const file of files) assert.ok(file === TRELLIS_PAGE || /^(README\.md|models\/(?:trellis2|u2net)\/|src\/trellis-surfels\.mjs|lib\/|webgpu-inference-kit\/src\/)/.test(file), `${file} does not belong to the TRELLIS.2 page`);
});

test("links that leave the page open a new tab: Hugging Face shows the Space in a frame those sites refuse", async () => {
  const space = await assembled(), { field } = card(space);
  const links = [...fs.readFileSync(path.join(space, field("app_file")), "utf8").matchAll(/<a\b[^>]*\bhref="https?:[^"]*"[^>]*>/g)].map(match => match[0]);
  assert.ok(links.length >= 5, "the page links to its source, weights and licenses");
  for (const link of links) {
    assert.match(link, /\btarget="_blank"/, link);
    assert.match(link, /\brel="noopener"/, link);
  }
});

test("assembling refuses to write into an existing folder", async () => {
  const space = await assembled();
  const { assembleTrellisSpace } = await import(path.join(repoRoot, "scripts", "assemble-trellis-space.mjs"));
  assert.throws(() => assembleTrellisSpace(space), /already exists/);
});
