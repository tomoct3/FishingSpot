// 釣果の保存。記録と写真は、この端末のブラウザの中(IndexedDB)だけに置く。
const DB = 'fishingspot';
const STORE = 'catches';

let opening;
function open() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { opening = undefined; reject(req.error); };
  });
  return opening;
}

async function run(mode, action) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const newestFirst = (a, b) => b.at.localeCompare(a.at) || b.updatedAt - a.updatedAt;
export const loadCatches = async () => (await run('readonly', (s) => s.getAll())).sort(newestFirst);
export const saveCatch = (record) => run('readwrite', (s) => s.put(record));
export const removeCatch = (id) => run('readwrite', (s) => s.delete(id));

const toDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

export async function exportFile(records) {
  const catches = await Promise.all(records.map(async (r) => ({ ...r, photos: await Promise.all(r.photos.map(toDataUrl)) })));
  return new Blob([JSON.stringify({ app: 'FishingSpot', version: 1, catches })], { type: 'application/json' });
}

const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const positive = (v) => (Number.isFinite(v) && v > 0 ? v : null);
const COND = ['weatherCode', 'temp', 'humidity', 'rain', 'wind', 'windDir', 'gust', 'seaTemp', 'wave', 'tide', 'tideDelta', 'flow'];

export function cleanCond(c) {
  if (!c || typeof c !== 'object') return null;
  const out = Object.fromEntries(COND.map((k) => [k, Number.isFinite(c[k]) ? c[k] : null]));
  out.light = ['day', 'twilight', 'night'].includes(c.light) ? c.light : null;
  return out.weatherCode == null || out.wind == null ? null : out;
}

/** バックアップの中身を確かめ、使える項目だけにする。写真は data URL のまま返す。 */
export function parseBackup(json) {
  const data = JSON.parse(json);
  if (data?.app !== 'FishingSpot' || !Array.isArray(data.catches)) throw new Error('FishingSpotのバックアップではありません');
  return data.catches.filter((r) => r && typeof r.id === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(r.at)).map((r) => ({
    id: r.id.slice(0, 64),
    at: r.at,
    spotId: text(r.spotId, 64),
    place: text(r.place, 80),
    species: text(r.species, 64),
    fish: text(r.fish, 80),
    caught: r.caught === true,
    count: positive(r.count),
    size: positive(r.size),
    method: text(r.method, 80),
    bait: text(r.bait, 120),
    memo: text(r.memo, 2000),
    cond: cleanCond(r.cond),
    updatedAt: positive(r.updatedAt) ?? 0,
    photos: (Array.isArray(r.photos) ? r.photos : []).filter((p) => typeof p === 'string' && p.startsWith('data:image/jpeg;base64,')).slice(0, 4),
  }));
}

/** 同じ記録があれば新しいほうを残す。取り込んだ件数を返す。 */
export async function importBackup(json) {
  const current = new Map((await loadCatches()).map((r) => [r.id, r]));
  let added = 0;
  for (const r of parseBackup(json)) {
    if ((current.get(r.id)?.updatedAt ?? -1) >= r.updatedAt) continue;
    const photos = await Promise.all(r.photos.map(async (p) => (await fetch(p)).blob()));
    await saveCatch({ ...r, photos });
    added += 1;
  }
  return added;
}

/** 写真を縮小して保存用にする。描き直すので、写真に埋め込まれた撮影場所などの情報は残らない。 */
export async function shrinkPhoto(file, max = 1600) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('写真を変換できませんでした'))), 'image/jpeg', 0.82);
  });
}

const range = (values) => {
  const v = values.filter((x) => x != null);
  return v.length ? [Math.min(...v), Math.max(...v)] : null;
};

/** 記録をまとめる。条件の幅は、天気が付いている「釣れた」記録だけから出す。 */
export function summarize(records) {
  const hits = records.filter((r) => r.caught);
  const conds = hits.map((r) => r.cond).filter(Boolean);
  const moving = conds.filter((c) => c.flow != null && c.flow >= 12);
  return {
    tries: records.length,
    hits: hits.length,
    total: hits.reduce((n, r) => n + (r.count ?? 1), 0),
    maxSize: range(hits.map((r) => r.size))?.[1] ?? null,
    months: [...new Set(hits.map((r) => Number(r.at.slice(5, 7))))],
    conds: conds.length,
    seaTemp: range(conds.map((c) => c.seaTemp)),
    wind: range(conds.map((c) => c.wind)),
    rising: moving.filter((c) => c.tideDelta > 0).length,
    falling: moving.filter((c) => c.tideDelta < 0).length,
  };
}
