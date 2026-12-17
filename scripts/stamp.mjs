// 読み込むファイルの中身から番号を作り、index.html に書き込む。
// 更新直後に、ブラウザに残った古いファイルと新しいファイルが混ざるのを防ぐ。
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);

export async function stampedIndex() {
  const modules = (await readdir(new URL('src/', root))).filter((f) => f.endsWith('.js')).sort();
  const data = (await readdir(new URL('data/', root), { recursive: true })).filter((f) => f.endsWith('.json')).sort();
  const files = ['style.css', ...modules.map((f) => `src/${f}`), ...data.map((f) => `data/${f}`)];
  const hash = createHash('sha256');
  for (const f of files) hash.update(f).update('\0').update(await readFile(new URL(f, root))).update('\0');
  const v = hash.digest('hex').slice(0, 10);

  const imports = Object.fromEntries(modules.filter((f) => f !== 'app.js').map((f) => [`./src/${f}`, `./src/${f}?v=${v}`]));
  const html = await readFile(new URL('index.html', root), 'utf8');
  return html
    .replace(/href="style\.css[^"]*"/, `href="style.css?v=${v}"`)
    .replace(/src="src\/app\.js[^"]*"/, `src="src/app.js?v=${v}"`)
    .replace(/<script type="importmap">.*?<\/script>/s, `<script type="importmap">${JSON.stringify({ imports })}</script>`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await writeFile(new URL('index.html', root), await stampedIndex());
}
