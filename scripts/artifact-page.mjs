// Package dist-single/ for a host that serves only text/web types:
//   dist-artifact/page.html   body-only page (the host adds its own document skeleton)
//   dist-artifact/data/...    data, with binaries stored as base64 text (*.b64.txt) and indexes rewritten
//   dist-artifact/files.json  files map for publishing
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const src = 'dist-single', out = 'dist-artifact';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const html = readFileSync(join(src, 'index.html'), 'utf8');
const head = html.match(/<head>([\s\S]*?)<\/head>/)[1].replace(/<meta charset[^>]*>/, '').replace(/<meta name="viewport"[^>]*>/, '');
const body = html.match(/<body>([\s\S]*?)<\/body>/)[1];
writeFileSync(join(out, 'page.html'), `${head.trim()}\n${body.trim()}\n`);
cpSync(join(src, 'data'), join(out, 'data'), { recursive: true });

const BIN = /\.(bin|pmtiles)$/;
const posix = (p) => p.split(sep).join('/');
const walk = (d, f) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p, f) : f(p); } };
walk(join(out, 'data'), (p) => {
  if (!BIN.test(p)) return;
  writeFileSync(p + '.b64.txt', readFileSync(p).toString('base64'));
  rmSync(p);
});
for (const idxPath of [join(out, 'data/tiles/index.json'), join(out, 'data/graph/index.json')]) {
  const idx = JSON.parse(readFileSync(idxPath, 'utf8'));
  if (idx.base) idx.base += '.b64.txt';
  for (const a of idx.archives ?? []) a.file += '.b64.txt';
  for (const c of idx.chunks ?? []) c.file += '.b64.txt';
  writeFileSync(idxPath, JSON.stringify(idx));
}
const files = {};
walk(join(out, 'data'), (p) => { files[posix(relative(out, p))] = posix(p); });
writeFileSync(join(out, 'files.json'), JSON.stringify(files));
const sizes = Object.values(files).map((f) => statSync(f).size);
console.log(`page.html ${(statSync(join(out, 'page.html')).size / 1e6).toFixed(2)} MB; ${sizes.length} data files, ${(sizes.reduce((a, b) => a + b, 0) / 1e6).toFixed(1)} MB; largest ${(Math.max(...sizes) / 1e6).toFixed(2)} MB`);
