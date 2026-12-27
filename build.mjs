import { build } from 'esbuild';
import { cp, mkdir, rm, copyFile, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(process.cwd());
const dist = join(root, 'dist');
const t0 = Date.now();

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, 'assets', 'models'), { recursive: true });
await mkdir(join(dist, 'fonts'), { recursive: true });

await build({
  entryPoints: [join(root, 'src', 'main.js')],
  bundle: true,
  format: 'esm',
  target: ['es2020', 'chrome100', 'firefox110', 'safari15'],
  outfile: join(dist, 'bundle.js'),
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
});

await copyFile(join(root, 'index.html'), join(dist, 'index.html'));
await copyFile(join(root, 'src', 'style.css'), join(dist, 'style.css'));
await copyFile(join(root, 'assets', 'models', 'apex_gt.glb'), join(dist, 'assets', 'models', 'apex_gt.glb'));
await copyFile(
  join(root, 'assets', 'models', 'apex_gt.glb.attribution.json'),
  join(dist, 'assets', 'models', 'apex_gt.glb.attribution.json'),
);

const fontDir = join(root, 'assets', 'fonts');
for (const f of await readdir(fontDir)) {
  if (f.endsWith('.woff2')) await copyFile(join(fontDir, f), join(dist, 'fonts', f));
}

// Third-party notices shipped with the build
const notices = `Apex GP — Riviera Coast Circuit
================================

3D car model: "3d model Supercar GT" by zizian (https://sketchfab.com/zizian)
License: Creative Commons Attribution (CC BY 4.0) — https://creativecommons.org/licenses/by/4.0/
Source: https://sketchfab.com/3d-models/none-7900878b89b24523a4cafdb4eeb3b9c1
The model has been re-scaled, re-oriented and its paint has been recoloured in code for the different liveries.

Fonts: Barlow Condensed and Manrope (via @fontsource), licensed under the SIL Open Font License 1.1.

Rendering: Three.js (MIT License) — https://threejs.org

All other geometry, trackside textures, sky, audio and gameplay are generated procedurally in code.
`;
const { writeFile } = await import('node:fs/promises');
await writeFile(join(dist, 'THIRD-PARTY-NOTICES.txt'), notices);

const size = (await stat(join(dist, 'bundle.js'))).size;
console.log(`Built dist/ in ${Date.now() - t0} ms (bundle ${(size / 1024).toFixed(0)} kB)`);
