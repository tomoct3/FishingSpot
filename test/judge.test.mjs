import { moonAt } from '../src/scene.js';
import { scale } from '../src/view3d.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { judge, dangers, compass, outlook } from '../src/judge.js';
import { stampedIndex } from '../scripts/stamp.mjs';
import { parseBackup, summarize } from '../src/store.js';
import { FIT, lureTips, termsIn } from '../src/lure.js';
import { lightAt, tideFlow, tideName, weatherIcon, weatherName } from '../src/conditions.js';

const load = async (p) => JSON.parse(await readFile(new URL(`../data/${p}`, import.meta.url)));
const species = await load('species.json');
const tides = await load('tides/Q9.json');
const best = { month: 10, light: 'twilight', weatherCode: 1, wind: 2, windDir: 290, gust: 4, rain: 0, wave: 0.3, seaTemp: 22, flow: 40 };
const level = (id, over = {}) => judge(species[id], 110, { ...best, ...over }).level;

test('条件が揃えば好機、時期外れなら他が良くても見込み薄', () => {
  assert.equal(level('aoriika'), 3);
  assert.equal(level('aoriika', { month: 2 }), 0);
});
test('時期の端・低水温・強めの風では厳しめ以下に抑える', () => {
  assert.ok(level('aoriika', { month: 12 }) <= 1);
  assert.ok(level('aoriika', { seaTemp: 12 }) <= 1);
  assert.ok(level('aoriika', { wind: 8 }) <= 1);
});
test('向かい風は追い風より不利', () => {
  const score = (windDir) => judge(species.aoriika, 110, { ...best, wind: 5, windDir }).score;
  assert.ok(score(110) < score(290));
});
test('水温・潮位・波が欠けても判定できる', () => {
  const r = judge(species.aoriika, 110, { ...best, seaTemp: null, flow: null, wave: null });
  assert.equal(r.reasons.filter((x) => x.text.includes('判定に含めていません')).length, 2);
  assert.deepEqual(r.dangers, []);
});
test('危険条件', () => {
  assert.equal(dangers(best).length, 0);
  for (const over of [{ weatherCode: 95 }, { wind: 10 }, { gust: 15 }, { wave: 1.5 }, { rain: 10 }])
    assert.equal(dangers({ ...best, ...over }).length, 1);
});
test('その日の見込み: 段階が同じなら夜より明るい時間、危険な時間は除く', () => {
  const at = (hour, over) => ({ ...best, hour, ...over });
  const pick = (...hours) => outlook(hours, species.kasago, 110);
  const kasago = { month: 12, seaTemp: 17 };
  assert.equal(pick(at(1, { ...kasago, light: 'night' }), at(13, { ...kasago, light: 'day' })).h.hour, 13);
  assert.equal(pick(at(1, { ...kasago, light: 'night' }), at(13, { ...kasago, light: 'day', wind: 12 })).h.hour, 1);
  assert.deepEqual(pick(at(13, { wind: 12 })), { danger: true });
  assert.equal(pick(), null);
});
test('方位は16方位で、360度は北', () => {
  assert.equal(compass(360), '北');
  assert.equal(compass(112), '東南東');
});
test('明るさの区分', () => {
  const at = (t) => lightAt(`2026-12-17T${t}`, '2026-12-17T07:10', '2026-12-17T17:00');
  assert.deepEqual(['03:00', '07:00', '12:00', '18:00', '19:00'].map(at), ['night', 'twilight', 'day', 'twilight', 'night']);
});
test('潮の動きは日付と年をまたいで計算できる', () => {
  const h = (d, i) => tides.days[d].h[i];
  assert.equal(tideFlow(tides, '2026-12-31T23:00'), (h('2027-01-01', 0) - h('2026-12-31', 22)) / 2);
  assert.equal(tideFlow(tides, '2027-12-31T23:00'), null);
});
test('潮回り: 新月と満月は大潮、上弦は小潮', () => {
  assert.equal(tideName('2026-08-13'), '大潮'); // 新月
  assert.equal(tideName('2026-08-28'), '大潮'); // 満月
  assert.equal(tideName('2026-08-20'), '小潮'); // 上弦
});
test('ルアーの助言は風・明るさ・潮で変わり、エサ向きの魚には出さない', () => {
  const tips = (id, over) => lureTips(species[id], { ...best, ...over }).join();
  assert.match(tips('aji', { wind: 5 }), /重めのもの/);
  assert.match(tips('aji', { wind: 8 }), /別の時間/);
  assert.match(tips('aji', { light: 'night', flow: 5 }), /夜は.*潮が止まって/);
  assert.doesNotMatch(tips('aji', { flow: null }), /潮/);
  assert.equal(tips('karei', {}), '');
  assert.deepEqual(termsIn('ジグヘッドに、ワーム').map(([w]) => w), ['ジグヘッド', 'ワーム']);
});
test('3Dの目盛り: 24時間先まで、重ならない間隔で並び、日をまたいだ最初に「翌」が付く', () => {
  for (let start = 0; start < 24; start++) {
    const hours = Array.from({ length: 25 }, (_, i) => {
      const hour = (start + i) % 24;
      const date = start + i < 24 ? '2030-01-01' : '2030-01-02';
      return { hour, date, key: `${date}T${String(hour).padStart(2, '0')}:00` };
    });
    const marks = [...scale(hours).matchAll(/--at:([\d.]+)">([^<]+)</g)].map(([, at, text]) => [Math.round(at * 24), text]);
    assert.deepEqual([marks[0], marks.at(-1)[0]], [[0, `${start}時`], 24]);
    assert.ok(marks.every(([at], i) => !i || at - marks[i - 1][0] >= 4), String(start));
    assert.equal(marks.filter(([, text]) => text.startsWith('翌')).length, 1);
  }
});
test('天気アイコン: 予報の番号ごとに、天気の名前と食い違わない絵になる', () => {
  const part = { 快晴: 'sun', 晴れ: 'sun', 晴れ時々曇り: 'sun', 曇り: 'cloud', 霧: 'fog', 霧雨: 'rain', 雨: 'rain', 雪: 'snow', にわか雨: 'rain', にわか雪: 'snow', 雷雨: 'bolt' };
  for (const code of [0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99]) {
    const name = weatherName(code);
    assert.ok(weatherIcon(code, false).includes(`class="${part[name]}"`), `${code} ${name}`);
    assert.equal(weatherIcon(code, true).includes('class="moon"'), code <= 2);
  }
});
test('3Dの月: 高さと方位が、NASAの位置計算(JPL Horizons)と合う', () => {
  for (const [time, az, alt] of [['2026-12-18T00:00', 47.9, -38.7], ['2026-12-19T07:00', 100.4, 36.5], ['2026-12-21T21:00', 309, -10.5], ['2026-12-24T11:00', 77.2, 30.5], ['2026-12-27T01:00', 290.7, -2.6], ['2026-12-29T15:00', 97.2, 9.5]]) {
    const moon = moonAt(Date.parse(`${time}:00Z`), 34.2, 132.6);
    assert.ok(Math.abs(moon.alt - alt) < 1 && Math.abs(moon.az - az) < 1.2, `${time} ${JSON.stringify(moon)}`);
  }
});
test('釣果のまとめ: 釣れなかった記録も数え、条件は釣れた記録だけから出す', () => {
  const cond = (seaTemp, tideDelta) => ({ seaTemp, wind: 2, tideDelta, flow: Math.abs(tideDelta) });
  const s = summarize([
    { at: '2026-12-01T08:00', caught: true, count: 3, size: 18, cond: cond(17, 30) },
    { at: '2026-11-01T08:00', caught: true, count: null, size: null, cond: cond(19, -30) },
    { at: '2026-10-01T08:00', caught: false, count: null, size: null, cond: cond(25, 5) },
  ]);
  assert.deepEqual([s.tries, s.hits, s.total, s.maxSize], [3, 2, 4, 18]);
  assert.deepEqual([s.seaTemp, s.rising, s.falling, s.months], [[17, 19], 1, 1, [12, 11]]);
});
test('釣果のまとめ: 同じ日・同じ場所の記録は、何人分あっても1回の釣行と数える', () => {
  const r = (at, spotId, caught, owner) => ({ at, spotId, place: '', caught, count: null, size: null, cond: null, owner });
  const s = summarize([
    r('2026-12-01T06:00', 'a', false), r('2026-12-01T18:00', 'a', true, { id: 'x', name: '仲間' }),
    r('2026-12-01T07:00', 'b', false, { id: 'x', name: '仲間' }), r('2026-12-02T07:00', 'a', false),
  ]);
  assert.deepEqual([s.tries, s.hits, s.trips, s.tripHits], [4, 1, 3, 1]);
});
test('バックアップ: 別のファイルは断り、おかしな項目は捨てる', () => {
  assert.throws(() => parseBackup('{"a":1}'));
  const old = parseBackup(JSON.stringify({ app: 'FishingSpot', version: 1, catches: [] }));
  assert.equal(old.owner, null);
  assert.deepEqual(parseBackup(JSON.stringify({ app: 'FishingSpot', version: 2, owner: { id: 'u1', name: '  たろう  ' }, catches: [] })).owner, { id: 'u1', name: 'たろう' });
  assert.equal(parseBackup(JSON.stringify({ app: 'FishingSpot', version: 2, owner: { id: 5, name: '<b>' }, catches: [] })).owner, null);
  const { catches: [r, ...rest] } = parseBackup(JSON.stringify({ app: 'FishingSpot', version: 1, catches: [
    { id: 'a', at: '2026-12-01T08:00', caught: true, count: -1, size: 'x', memo: 5, photos: ['data:text/html;base64,AA', 'data:image/jpeg;base64,AA'], cond: { wind: '<b>' } },
    { id: 'b', at: 'きのう' }, null,
  ] }));
  assert.equal(rest.length, 0);
  assert.deepEqual([r.count, r.size, r.memo, r.cond, r.photos], [null, null, '', null, ['data:image/jpeg;base64,AA']]);
});
test('index.html の番号が最新で、すべてのファイルに付いている', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.equal(html, await stampedIndex(), 'npm run stamp を実行してください');
  const modules = (await readdir(new URL('../src/', import.meta.url))).filter((f) => f.endsWith('.js'));
  for (const f of ['style.css', ...modules]) assert.match(html, new RegExp(`${f.replace('.', '\\.')}\\?v=[0-9a-f]{10}`));
});
test('登録データの形が正しい', async () => {
  const index = await load('spots/index.json');
  const files = (await readdir(new URL('../data/spots/', import.meta.url))).filter((f) => f !== 'index.json');
  assert.deepEqual(files.sort(), index.map((id) => `${id}.json`).sort());
  for (const id of index) {
    const s = await load(`spots/${id}.json`);
    assert.equal(s.id, id);
    assert.ok(s.seaFacing >= 0 && s.seaFacing < 360);
    for (const sp of s.species) assert.ok(species[sp], sp);
    for (const sp of Object.keys(s.speciesNotes ?? {})) assert.ok(s.species.includes(sp), sp);
    for (const ref of s.references) assert.ok(ref.text && ref.url.startsWith('https://'));
    await load(`tides/${s.tideStation.id}.json`);
  }
  for (const s of Object.values(species)) {
    assert.equal(s.months.length, 12);
    assert.ok(FIT[s.lure.fit] && s.lure.gear && s.lure.action);
    assert.ok(s.months.every((m) => [0, 1, 2, 3].includes(m)));
  }
});

test('書き出した時刻を読み、無い・おかしい時は null にする', () => {
  const file = (extra) => JSON.stringify({ app: 'FishingSpot', version: 2, owner: { id: 'a', name: 'けん' }, catches: [], ...extra });
  assert.equal(parseBackup(file({ exportedAt: 1797662325980 })).exportedAt, 1797662325980);
  assert.equal(parseBackup(file({})).exportedAt, null);
  assert.equal(parseBackup(file({ exportedAt: '昨日' })).exportedAt, null);
});
