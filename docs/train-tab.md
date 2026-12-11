# Train tab

Select **Train** in the Kaminos header or [open the Train panel directly](http://127.0.0.1:8090/?tab=train). Training controls share the editor sidebar. Your checkpoint selection and results persist when you switch tools. The selector lists checkpoints saved on this machine. Paused and completed WebGPU training runs automatically save their checkpoint, original training manifest, and browser report together. They remain usable after the original output directory moves. The library is shared across local checkouts at `~/.local/share/kaminos/training`. Set `KAMINOS_TRAIN_LIBRARY` on the trainer and server to use a different directory. The default also honors `XDG_DATA_HOME`.

- **Try saved examples** evaluates each saved training input using the projection’s initial adapter and its saved adapter. It displays both losses using the scalar CPU reference. These are training examples.
- **Train again** runs the saved recipe from its initial weights on browser WebGPU. **Resume from here** continues a paused checkpoint with its optimizer and sample cursor. Both actions use the configured Greenroom queue. Reloading the tab reconnects to the submitted attempt. A completed checkpoint stays available to inspect or use again.
- **Open installed Qwen chat** opens the configured local language model. The single-projection trainer produces numerical outputs. A chat-compatible export must also identify its base and map its weights to that model’s layers.
- **Inspect an external checkpoint** lets you preview a JSON file without adding it to the library.

## Local training setup

Install the trainer dependencies with `npm ci` in `webgpu-inference-kit/experiments/jax-gated-delta`. Start a local Greenroom worker servicing the same queue as Kaminos. Use `KAMINOS_BROWSER` for an independent Chrome for Testing executable, `KAMINOS_GREENROOM_PYTHON` for the Python with Greenroom installed, and `KAMINOS_TRAIN_JAX_MODULE` when replaying a recipe that used a custom JAX bundle. Launch the local server with `KAMINOS_BIND_HOST=127.0.0.1 python3 serve.py 8090`. Training starts on an explicit click.

To persist machine settings, put `chrome`, `greenroomPython`, an optional `jaxModule`, and an optional `chatUrl` in `~/.config/kaminos/training.json`. These values are local executable paths, apart from the loopback HTTP chat URL. An optional `trainerRoot` points to an older checkout for resuming its source-pinned checkpoint. Fresh runs use the serving checkout. Existing `KAMINOS_TRAIN_PROFILE` configurations continue to supply runtime settings and support the legacy registered-checkpoint API.

With an empty library, click **Train first example** to run the bundled 12-update reference projection on WebGPU. Its checkpoint appears in the selector automatically. The example expects an Apple GPU by default; set `expectedVendor` in the machine settings for another vendor. Running [the Q4 trainer](../webgpu-inference-kit/experiments/jax-gated-delta/README.md) also creates the library. To bring in an older run once, use `node training-library.mjs /path/to/browser-report.json`. The importer verifies the referenced bytes. Repeated saves of the same checkpoint are idempotent.

## Collect ablation examples

Open **Train → Ablation examples → Open example collections**. Name a behavior you can recognize and describe when it counts. Load Base Qwen3.5-9B, converse, and choose **Mark this reply** on a completed response. Mark **Present** when it shows the defined behavior, or **Absent** when the model had a comparable opportunity and continued differently. An optional note records what you saw.

Reserve fresh conversations for **Held-out evaluation**. A conversation and all its marks belong to one split within a collection. Select any saved reply to inspect its context, correct its label or note, or move its conversation between discovery and evaluation. **Export JSON** returns the collection with exact prompt and generated token IDs, the observed text and prior turns, the effective model package, generation settings, and finish reason. The server keeps collections in the local training library across browser sessions. Collection uses the installed native Qwen package and ordinary chat GPU admission. This step collects evidence for a later intervention.

For capture, the installed `qwen35` package manifest must identify the Qwen base and its source revision. When the shared registration points to the BFL upsampler, start the server with `KAMINOS_QWEN35_WEIGHTS_ROOT` set to the prepared native Qwen base package.
