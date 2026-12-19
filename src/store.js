// 釣果の保存。記録と写真は、この端末のブラウザの中(IndexedDB)だけに置く。
const CATCHES = 'fishingspot';
const DRAFTS = 'fishingspot-draft'; // 書きかけ。記録とは別に置き、記録の保存先の作りは変えない
const STORE = 'catches';

const opened = new Map();
function open(name) {
  if (!opened.has(name)) {
    const opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => { req.result.onclose = forget; resolve(req.result); };
      req.onerror = () => reject(req.error);
    });
    const forget = () => { if (opened.get(name) === opening) opened.delete(name); };
    opening.catch(forget);
    opened.set(name, opening);
  }
  return opened.get(name);
}

async function attempt(name, mode, action) {
  const db = await open(name);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req?.result);
    tx.onabort = () => reject(tx.error ?? new DOMException('中断されました', 'AbortError'));
  });
}

/** iPhoneでは裏に回している間に接続が切れることがあるので、失敗したら一度だけつなぎ直す。同じ書き込みを繰り返しても結果は変わらない。 */
async function run(name, mode, action) {
  try { return await attempt(name, mode, action); } catch (err) {
    if (err?.name === 'QuotaExceededError') throw err;
    opened.get(name)?.then((db) => db.close(), () => {});
    opened.delete(name);
    return attempt(name, mode, action);
  }
}

const newestFirst = (a, b) => b.at.localeCompare(a.at) || b.updatedAt - a.updatedAt;
export const loadCatches = async () => (await run(CATCHES, 'readonly', (s) => s.getAll())).sort(newestFirst);
export const saveCatch = (record) => run(CATCHES, 'readwrite', (s) => s.put(record));
export const removeCatch = (id) => run(CATCHES, 'readwrite', (s) => s.delete(id));
/** 天気を後から付ける。待っている間に直された・消された記録には触らないよう、保存先の今の内容を見てから足す。 */
export const addCond = ({ id, updatedAt }, cond) => run(CATCHES, 'readwrite', (s) => {
  const req = s.get(id);
  req.onsuccess = () => { const now = req.result; if (now && now.updatedAt === updatedAt && !now.cond) s.put({ ...now, cond }); };
});

export const loadDrafts = () => run(DRAFTS, 'readonly', (s) => s.getAll());
export const saveDraft = (draft) => run(DRAFTS, 'readwrite', (s) => s.put(draft));
export const removeDraft = (id) => run(DRAFTS, 'readwrite', (s) => s.delete(id));

const toDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** 書き出す。owner は書き出した人(名前と、端末ごとの見分け用の番号)。 */
export async function exportFile(records, owner) {
  const catches = await Promise.all(records.map(async ({ owner: _, ...r }) => ({ ...r, photos: await Promise.all(r.photos.map(toDataUrl)) })));
  return new Blob([JSON.stringify({ app: 'FishingSpot', version: 2, owner, exportedAt: Date.now(), catches })], { type: 'application/json' });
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

const parseOwner = (o) => (o && typeof o.id === 'string' && o.id && typeof o.name === 'string'
  ? { id: o.id.slice(0, 64), name: o.name.trim().slice(0, 20) || '名前なし' } : null);

/** バックアップの中身を確かめ、使える項目だけにする。写真は data URL のまま返す。名前のない古いファイルは owner が null、書き出した時刻(exportedAt)のない古いファイルは exportedAt が null。 */
export function parseBackup(json) {
  const data = JSON.parse(json);
  if (data?.app !== 'FishingSpot' || !Array.isArray(data.catches)) throw new Error('FishingSpotのバックアップではありません');
  return { owner: parseOwner(data.owner), exportedAt: positive(data.exportedAt), catches: data.catches.filter((r) => r && typeof r.id === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(r.at)).map((r) => ({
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
  })) };
}

/**
 * 読み込む。owner が null なら自分の記録として足し、同じ記録は新しいほうを残す。
 * owner があれば仲間の記録として、その人の記録をファイルの内容に入れ替える(ファイルにない記録は消す)。
 * 持ち主の違う記録は上書きしない。{ added, removed } を返す。途中で失敗したら、そこまでの件数を err.added に入れる。
 */
export async function importBackup({ catches }, owner = null) {
  const current = new Map((await loadCatches()).map((r) => [r.id, r]));
  const whose = (r) => r?.owner?.id ?? null;
  let added = 0;
  let removed = 0;
  try {
    for (const r of catches) {
      const now = current.get(r.id);
      if (now && whose(now) !== (owner?.id ?? null)) continue;
      if ((now?.updatedAt ?? -1) >= r.updatedAt && now?.owner?.name === owner?.name) continue;
      const photos = await Promise.all(r.photos.map(async (p) => (await fetch(p)).blob()));
      await saveCatch(owner ? { ...r, photos, owner } : { ...r, photos });
      if (!now || now.updatedAt < r.updatedAt) added += 1;
    }
    if (owner) {
      const kept = new Set(catches.map((r) => r.id));
      for (const r of current.values()) {
        if (whose(r) === owner.id && !kept.has(r.id)) { await removeCatch(r.id); removed += 1; }
      }
    }
  } catch (cause) { throw Object.assign(new Error('途中で止まりました', { cause }), { added }); }
  return { added, removed };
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
  // 同じ日に同じ場所で付けた記録は、何人分・何件あっても1回の釣行と数える
  const trips = new Map();
  for (const r of records) {
    const key = `${r.at.slice(0, 10)}|${r.spotId || r.place}`;
    trips.set(key, trips.get(key) || r.caught);
  }
  return {
    trips: trips.size,
    tripHits: [...trips.values()].filter(Boolean).length,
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
