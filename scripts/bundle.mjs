// Packs the whole app into one HTML file, dist/globalboost-studio.html. That file needs no
// server and no installation: download it, double-click it, or upload it to any web host.
// Run with `npm run bundle`.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const { version } = JSON.parse(read('package.json'));

const result = await build({
  entryPoints: [`${root}src/main.js`],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  write: false,
});

// Text inside <script> and <style> must not contain their own closing tags.
const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const styles = read('src/styles.css').replace(/<\/style/gi, '<\\/style');

const source = read('index.html');
const icon = source.match(/<link rel="icon"[^>]*>/)?.[0] ?? '';
const description = source.match(/<meta name="description"[^>]*>/)?.[0] ?? '';

const html = `<!doctype html>
<!-- GlobalBoost Studio ${version}. MIT License. Built from source by scripts/bundle.mjs. -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
${description}
<title>GlobalBoost Studio</title>
${icon}
<script>try{var saved=JSON.parse(localStorage.getItem('gbstudio:settings')||'{}').theme;if(saved==='light'||saved==='dark')document.documentElement.dataset.theme=saved}catch(e){}</script>
<style>
${styles}
</style>
</head>
<body>
<div id="app"><div class="startup-note"><h1>GlobalBoost Studio</h1><noscript><p>The studio is an app that runs in your browser, so it needs JavaScript switched on.</p></noscript></div></div>
<script>
${script}
</script>
</body>
</html>
`;

mkdirSync(new URL('../dist/', import.meta.url), { recursive: true });
writeFileSync(new URL('../dist/globalboost-studio.html', import.meta.url), html);
console.log(`Wrote dist/globalboost-studio.html (${Math.round(html.length / 1024)} KB)`);
