// 気象庁の潮位表(毎時・満干潮の予測値)を取り込み data/tides/<地点記号>.json を作る。
// 使い方: node scripts/build-tide.mjs Q9 2026 2027
import { writeFile } from 'node:fs/promises';

const [station, ...years] = process.argv.slice(2);
if (!station || !years.length) {
  console.error('使い方: node scripts/build-tide.mjs <地点記号> <年> [年...]');
  process.exit(1);
}

const days = {};
for (const year of years) {
  const url = `https://www.data.jma.go.jp/kaiyou/data/db/tide/suisan/txt/${year}/${station}.txt`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  for (const line of (await res.text()).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const num = (from, len) => Number(line.slice(from, from + len));
    const pad = (n) => String(n).padStart(2, '0');
    const date = `20${pad(num(72, 2))}-${pad(num(74, 2))}-${pad(num(76, 2))}`;
    if (line.slice(78, 80) !== station) throw new Error(`地点記号が一致しません: ${line}`);
    const extremes = (from) =>
      [0, 1, 2, 3]
        .map((i) => ({ t: line.slice(from + i * 7, from + i * 7 + 4), cm: num(from + i * 7 + 4, 3) }))
        .filter((e) => e.t !== '9999')
        .map((e) => [`${pad(Number(e.t.slice(0, 2)))}:${pad(Number(e.t.slice(2)))}`, e.cm]);
    days[date] = {
      h: Array.from({ length: 24 }, (_, i) => num(i * 3, 3)),
      high: extremes(80),
      low: extremes(108),
    };
  }
}
await writeFile(
  new URL(`../data/tides/${station}.json`, import.meta.url),
  JSON.stringify({ station, source: '気象庁 潮位表', days }),
);
console.log(`${station}: ${Object.keys(days).length}日分`);
