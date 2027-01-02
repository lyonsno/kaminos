import { readFileSync } from 'node:fs';

const { name, version } = JSON.parse(readFileSync(new URL('../webgpu-inference-kit/package.json', import.meta.url)));
export const kitDependencies = { [name]: '^' + version };

// Publish the model, not a private runtime. A direct browser build omits
// this plugin. The CPU worker is copied as-is, so bundle its schema constant.
export const installedKit = {
  name: 'installed-kit',
  setup(build) {
    build.onResolve({ filter: /\/webgpu-inference-kit\/src\// }, ({ path, importer }) => {
      if (path.endsWith('/src/core.js')) return { path: name + '/core', external: true };
      if (importer.endsWith('/supermat-cpu-worker.js') && path.endsWith('/src/worker-phase.js')) return;
      throw Error(`Use the public Kit entry in ${importer} instead of ${path}`);
    });
  },
};
