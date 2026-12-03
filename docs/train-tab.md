# Train tab

Open **Train** next to **Generate**, or open `/train.html` on the local Kaminos server. Pick a checkpoint JSON file to preview its saved update and loss in your browser. To continue training, register its original browser report on the server. The report connects the optimizer state and data cursor to the run manifest, trainer revision and runtime.

## Register a saved run

Use a browser report emitted by [the Q4 training runner](../webgpu-inference-kit/experiments/jax-gated-delta/README.md). The supported checkpoint is for one low-rank projection trained with AdamW. Point a local JSON profile at the exact trainer checkout that created it. Install the dependencies with `npm ci` in that checkout’s `webgpu-inference-kit/experiments/jax-gated-delta` directory.

```json
{
  "report": "/absolute/path/to/browser-report.json",
  "trainerRoot": "/absolute/path/to/matching/kaminos-checkout",
  "greenroomPython": "/absolute/path/to/python-with-gpu-greenroom",
  "chrome": "/absolute/path/to/independent/chrome-for-testing",
  "outputRoot": "/absolute/path/to/persistent/training-runs"
}
```

For a checkpoint created with a custom JAX bundle, add `jaxModule` with its absolute path. The default Node executable is `node` on the server PATH. Use `node` in the profile to select another executable. Keep checkpoint profiles and run outputs outside the served directory. Start the server with a local Greenroom worker servicing its configured queue.

```sh
KAMINOS_TRAIN_PROFILE=/absolute/path/to/profile.json KAMINOS_BIND_HOST=127.0.0.1 python3 serve.py 8090
```

Open [the local Train workspace](http://127.0.0.1:8090/train.html). **Resume training** queues the remaining optimizer updates and displays the Greenroom job ID. Reload the page to reconnect. Cooperative handoffs continue through the training supervisor. On completion, expand **Checkpoint file** for the new optimizer checkpoint. The input remains usable. A second submission of the same checkpoint returns the recorded job. After a failed attempt, inspect its report, address the cause and set a fresh output directory to retry.

**Try in chat** becomes useful when a trainer exports an adapter that the installed base model can load. The current Q4 checkpoint carries optimizer state for one projection and cannot be loaded into Qwen chat.
