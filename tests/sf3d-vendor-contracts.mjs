import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {SF3D_PRODUCER_COMMIT} from '../src/sf3d-host-device.mjs';

// Pin the code consumed by the app, independently of its build manifest.
const root = new URL('../lib/sf3d/', import.meta.url);
const bundle = readFileSync(new URL('sf3d-producer.js', root));
const digest = createHash('sha256').update(bundle).digest('hex');
assert.equal(digest, 'a10ed500aeb00c6629dd5ff4a2e18710dcea20e4f41f0d314ecef09abc728b4c', 'consumer must use the pinned 0.1.61 producer build');
assert.ok(bundle.toString().includes("WEBGPU_INFERENCE_KIT_VERSION = '0.1.61'"));
const build = readFileSync(new URL('BUILD.txt', root), 'utf8');
assert.ok(build.includes(SF3D_PRODUCER_COMMIT));
assert.ok(build.includes('@kaminos/webgpu-inference-kit 0.1.61'));
assert.ok(build.includes('sf3d-producer.js sha256: ' + digest));
const workers = [...bundle.toString().matchAll(/new URL\('assets\/([\w-]+\.js)'/g)].map(match => match[1]);
assert.equal(new Set(workers).size, 5);
const files = readdirSync(new URL('assets/', root)).filter(file => file.endsWith('.js'));
assert.deepEqual(files.sort(), [...new Set(workers)].sort(), 'ship exactly the worker scripts referenced by the producer');
console.log('SF3D pinned vendor identity and worker presence passed');
