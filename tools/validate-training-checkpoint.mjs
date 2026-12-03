// Use the same validator as the registered trainer without starting a browser.
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const [trainer, manifest, checkpoint] = process.argv.slice(2);
try {
  const {validateCheckpoint} = await import(pathToFileURL(trainer).href);
  const run = JSON.parse(await readFile(manifest, 'utf8'));
  const envelope = JSON.parse(await readFile(checkpoint, 'utf8'));
  await validateCheckpoint(run, envelope.state);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
