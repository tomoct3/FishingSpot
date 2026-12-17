import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { judge, dangers, compass } from '../src/judge.js';
import { lightAt, tideFlow, tideName } from '../src/conditions.js';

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
test('登録データの形が正しい', async () => {
  const index = await load('spots/index.json');
  const files = (await readdir(new URL('../data/spots/', import.meta.url))).filter((f) => f !== 'index.json');
  assert.deepEqual(files.sort(), index.map((id) => `${id}.json`).sort());
  for (const id of index) {
    const s = await load(`spots/${id}.json`);
    assert.equal(s.id, id);
    assert.ok(s.seaFacing >= 0 && s.seaFacing < 360);
    for (const sp of s.species) assert.ok(species[sp], sp);
    await load(`tides/${s.tideStation.id}.json`);
  }
  for (const s of Object.values(species)) {
    assert.equal(s.months.length, 12);
    assert.ok(s.months.every((m) => [0, 1, 2, 3].includes(m)));
  }
});
