import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

export async function buildU2NetModule(outDir, plugins = []) {
  if (typeof outDir !== 'string' || !outDir.trim()) throw Error('U2Net module output directory required');
  return build({
    entryPoints: { 'u2net-inference': path.resolve(import.meta.dirname, '../models/u2net/index.js') },
    bundle: true, format: 'esm', platform: 'browser', target: 'esnext',
    outdir: path.resolve(outDir), plugins,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { out: { type: 'string' } } });
  await buildU2NetModule(values.out);
}
