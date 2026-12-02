import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const repoRoot = process.env.KAMINOS_ROOT ?? path.resolve(import.meta.dirname, "..");
const atlasRoot = path.join(repoRoot, "docs", "flame-atlas");

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

function sha256(relativePath) {
  const bytes = fs.readFileSync(path.join(atlasRoot, relativePath));
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function markdownHeadingSlugs(markdown) {
  return new Set(
    [...markdown.matchAll(/^#{1,6}\s+(.+)$/gm)].map(([, text]) =>
      text.trim().toLowerCase().replace(/[^\w\s-]/g, "").replace(/\s/g, "-"),
    ),
  );
}

function assertRootReadmeAssetsAndLinks(rootReadme) {
  const localRefs = [...rootReadme.matchAll(/\]\(([^)\s]+)\)/g)]
    .map(([, target]) => target)
    .filter((target) => !/^https?:\/\//.test(target));

  assert.ok(localRefs.length > 0, "README must link local assets and docs");
  for (const ref of localRefs) {
    const hashIndex = ref.indexOf("#");
    const pathPart = hashIndex === -1 ? ref : ref.slice(0, hashIndex);
    const anchor = hashIndex === -1 ? "" : ref.slice(hashIndex + 1);
    const targetPath = pathPart ? path.join(repoRoot, pathPart) : path.join(repoRoot, "README.md");

    assert.ok(fs.existsSync(targetPath), `README local target must exist: ${ref}`);
    if (anchor) {
      const targetDoc = pathPart ? fs.readFileSync(targetPath, "utf8") : rootReadme;
      const slugs = markdownHeadingSlugs(targetDoc);
      assert.ok(slugs.has(anchor), `README anchor must resolve to a heading: ${ref}`);
    }
  }
}

function assertRootReadmeCombustionBoundaries(rootReadme) {
  assert.doesNotMatch(rootReadme, /hero settings/i);
  assert.doesNotMatch(rootReadme, /\b(?:60|30|24|12)\s*\/\s*1\b/);
  assert.doesNotMatch(rootReadme, /\b(?:96|128|160)\s*(?:\^?3|³)\b/i);
  // UniMate's browser demo carries a hardware-qualified M4 Max frame-rate note;
  // keep the rest of README.md (including combustion copy) free of fps claims.
  const withoutUnimateSection = rootReadme
    .split(/\n(?=##\s)/)
    .filter((section) => !section.startsWith("## Authored skeletons can steer and animate generated creatures"))
    .join("\n");
  assert.doesNotMatch(withoutUnimateSection, /\b\d+(?:[-–]\d+)?\s*fps\b/i);
}

test("repository README and flame screening room public claims agree", () => {
  const manifest = JSON.parse(read("docs/flame-atlas/capture-manifest.json"));
  const html = read("docs/flame-atlas/index.html");
  const rootReadme = read("README.md");
  const atlasReadme = read("docs/flame-atlas/README.md");

  assert.equal(manifest.schema, "kaminos.live-combustion-screening-room.v2");
  assert.equal(manifest.route.simulation_grid, 96);

  const motion = manifest.media.filter(({ path: mediaPath }) => mediaPath.endsWith(".mp4"));
  const compositions = motion.filter(({ presentation }) => presentation === "composition");
  const studies = motion.filter(({ presentation }) => presentation === "study");
  assert.equal(motion.length, 12);
  assert.equal(compositions.length, 5);
  assert.equal(studies.length, 7);
  assert.equal(compositions.filter(({ primary }) => primary).length, 1);
  assert.equal(new Set(motion.map(({ role }) => role)).size, 12);
  assert.ok(
    compositions.some(({ role }) => role === "blue wide ignition and extinction"),
    "the wide blue burn must remain a complete composition",
  );
  assert.ok(
    studies.some(({ role }) => role === "blue vertical morphology"),
    "the vertical blue-violet passage must remain a morphology study",
  );

  for (const media of manifest.media) {
    assert.equal(sha256(media.path), media.sha256, `${media.path} must match its public hash`);
    assert.match(atlasReadme, new RegExp(media.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }

  for (const media of motion) {
    assert.match(html, new RegExp(`src=["']${media.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`));
    const posterPath = media.path.replace(/\.mp4$/, ".png");
    assert.ok(fs.existsSync(path.join(atlasRoot, posterPath)), `${posterPath} must exist`);
    assert.match(html, new RegExp(`poster=["']${posterPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`));
  }

  assertRootReadmeAssetsAndLinks(rootReadme);
  assertRootReadmeCombustionBoundaries(rootReadme);
  assert.match(rootReadme, /docs\/readme-assets\/hero-kiln\.jpg/);
  assert.match(rootReadme, /https:\/\/lyonsno\.github\.io\/kaminos\//);
  assert.doesNotMatch(rootReadme, /Live Browser Combustion|Open the live screening room/);
  assert.match(rootReadme, /@kaminos\/webgpu-inference-kit/);
  assert.match(rootReadme, /@kaminos\/shader-herder/);
  assert.match(rootReadme, /1,179,648 Gaussian splats/);
  assert.match(rootReadme, /21,818 foreground\s+frames/);
  assert.doesNotMatch(rootReadme, /docs\/generated-beings\//);
  assert.doesNotMatch(rootReadme, /Generated beings retain identity, structure, and handles after inference/i);
  assert.match(
    html,
    /<a href=["']https:\/\/github\.com\/lyonsno\/kaminos["']>Kaminos<\/a>/,
  );
  assert.doesNotMatch(html, /href=["']\.\.\/\.\.\/README\.md["']/);
  assert.match(atlasReadme, /capture-manifest\.json/);
  assert.match(manifest.claim_boundary, /no simulator frame-rate or quality-tier claim/i);

  const atlasCopy = `${atlasReadme}\n${html}`;
  assert.doesNotMatch(atlasCopy, /hero settings/i);
  assert.doesNotMatch(atlasCopy, /\b\d+(?:[-–]\d+)?\s*fps\b/i);
  assert.doesNotMatch(atlasCopy, /\b(?:60|30|24|12)\s*\/\s*1\b/);
  assert.doesNotMatch(atlasCopy, /\b(?:96|128|160)\s*(?:\^?3|³)\b/i);
  assert.match(atlasCopy, /captured directly from the browser/i);
  assert.match(html, /<h1>Browser <span>Combustion<\/span><\/h1>/);
  assert.doesNotMatch(html, /<video\b[^>]*\sautoplay(?:\s|>)/i);
});

test("root README guards reject broken anchors and combustion fps claims", () => {
  const rootReadme = read("README.md");
  assert.throws(
    () => assertRootReadmeAssetsAndLinks(`${rootReadme}\n[Broken](docs/testing.md#missing-heading)`),
    /README anchor must resolve to a heading/,
  );
  assert.throws(
    () => assertRootReadmeAssetsAndLinks(`${rootReadme}\n[Broken](#missing-local-heading)`),
    /README anchor must resolve to a heading/,
  );
  assert.throws(
    () => assertRootReadmeCombustionBoundaries(`# Kaminos\nFire runs at 60 fps.\n`),
    /fps/i,
  );
});

test("flame boutique deploys as the narrow Kaminos Pages artifact", () => {
  const workflowPath = ".github/workflows/flame-atlas-pages.yml";
  assert.ok(
    fs.existsSync(path.join(repoRoot, workflowPath)),
    `${workflowPath} must exist before the boutique URL can be public`,
  );

  const workflow = read(workflowPath);
  const rootReadme = read("README.md");
  const atlasReadme = read("docs/flame-atlas/README.md");
  const html = read("docs/flame-atlas/index.html");

  assert.match(workflow, /actions\/upload-pages-artifact@v3/);
  assert.match(workflow, /actions\/deploy-pages@v4/);
  assert.match(workflow, /node scripts\/assemble-pages-site\.mjs _site/);
  assert.match(workflow, /path:\s*_site\s*$/m);
  assert.doesNotMatch(workflow, /path:\s*["']?\.["']?\s*$/m);
  assert.match(rootReadme, /https:\/\/lyonsno\.github\.io\/kaminos\//);
  assert.match(atlasReadme, /https:\/\/lyonsno\.github\.io\/kaminos\//);
  assert.match(html, /<link rel="canonical" href="https:\/\/lyonsno\.github\.io\/kaminos\/">/);
});
