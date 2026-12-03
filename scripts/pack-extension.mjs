// Packs extension/ into public/videonote-extension.zip so the website can offer it for download.
// Run after changing the extension:  node scripts/pack-extension.mjs
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { zip } from '../extension/lib/zip.js';

const root = new URL('../extension/', import.meta.url).pathname;
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else files.push({ name: 'VideoNote-extension/' + relative(root, p).split('\\').join('/'), data: new Uint8Array(readFileSync(p)) });
  }
})(root);
const blob = zip(files);
const out = new URL('../public/videonote-extension.zip', import.meta.url).pathname;
writeFileSync(out, Buffer.from(await blob.arrayBuffer()));
console.log(`wrote ${out} (${files.length} files)`);
