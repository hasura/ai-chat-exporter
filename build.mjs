// Builds the loadable extension into dist/ :  node build.mjs
import { build } from 'esbuild';
import { cp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { NAME } from './src/brand.js';
import { writeIcons } from './scripts/icons.mjs';

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
for (const file of ['content.js', 'background.js']) {
  await build({
    entryPoints: [`src/${file}`],
    bundle: true,
    format: 'iife',
    target: 'chrome111',
    outfile: `dist/${file}`,
    loader: { '.css': 'text' },
    legalComments: 'none',
    logLevel: 'warning',
  });
}
// The name shown by the browser comes from src/brand.js, like the name shown in the panel.
const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
manifest.name = NAME;
await writeFile('dist/manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
// The zip carries a short install note. The repository README stays out of the extension.
await cp('packaging/README.md', 'dist/README.md');
await writeIcons('dist/icons');
console.log('built dist/');
