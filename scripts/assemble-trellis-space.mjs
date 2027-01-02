// Assemble the TRELLIS.2 page as a static Hugging Face Space: the same page GitHub Pages
// publishes, the modules it loads, and the Space card. Weights stay in the model repository.
// Usage: node scripts/assemble-trellis-space.mjs <out-dir>   (the directory must not exist)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TRELLIS_PAGE, browserFiles, copyToSite, copyTrellisPage } from "./assemble-pages-site.mjs";

const CARD = `---
title: TRELLIS.2 WebGPU
emoji: 🗿
colorFrom: green
colorTo: gray
sdk: static
app_file: ${TRELLIS_PAGE}
pinned: true
short_description: Image to 3D in your browser, on your own GPU
thumbnail: https://huggingface.co/BasinShapers/trellis2-webgpu/resolve/ec90d6ee8e93fd7073242dd86d64550bb37c429d/examples/example.jpg
models:
- BasinShapers/trellis2-webgpu
- microsoft/TRELLIS.2-4B
tags:
- webgpu
- image-to-3d
- trellis2
- 3d-generation
---

# TRELLIS.2 for WebGPU

Drop in a picture of one object and get a textured 3D model (GLB). [TRELLIS.2](https://huggingface.co/microsoft/TRELLIS.2-4B) runs entirely on your own GPU through WebGPU, with [Kaminos](https://github.com/lyonsno/kaminos): no server does the work and the picture never leaves your computer.

The same page is at https://lyonsno.github.io/kaminos/inference-kit/trellis2/. Weights: [BasinShapers/trellis2-webgpu](https://huggingface.co/BasinShapers/trellis2-webgpu). Source and guide: [models/trellis2](https://github.com/lyonsno/kaminos/tree/main/models/trellis2).
`;

export function assembleTrellisSpace(out) {
  if (fs.existsSync(out)) throw new Error(`${out} already exists`);
  copyTrellisPage(out);
  const three = /"three":"([^"]+)"/.exec(fs.readFileSync(path.join(out, TRELLIS_PAGE), "utf8"))[1];
  for (const file of browserFiles(path.normalize(path.join(path.dirname(TRELLIS_PAGE), three)))) copyToSite(out, file);
  fs.writeFileSync(path.join(out, "README.md"), CARD);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw new Error("usage: node scripts/assemble-trellis-space.mjs <out-dir>");
  assembleTrellisSpace(path.resolve(process.argv[2]));
}
