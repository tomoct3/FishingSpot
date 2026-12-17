// 釣果の記録ページ。app.js から必要なもの(釣り場・魚・潮位など)を受け取って動く。
import { fetchPast, nowKey, tideName, weatherName } from './conditions.js';
import { compass } from './judge.js';
import { addCond, cleanCond, exportFile, importBackup, loadCatches, loadDrafts, removeCatch, removeDraft, saveCatch, saveDraft, shrinkPhoto, summarize } from './store.js';

const MAX_PHOTOS = 4;
const LIGHT = { day: '日中', twilight: '朝夕', night: '夜' };
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let ctx;
let records = [];
let available = true; // 記録を読み出せたか
let drafts = new Map(); // 書きかけ。'new' か、直している記録の id ごとに1つ
let draftTimer;
let form = null;
let urls = [];
const root = () => document.getElementById('log-view');
const photoUrl = (blob) => { const u = URL.createObjectURL(blob); urls.push(u); return u; };
const freeUrls = () => { urls.forEach((u) => URL.revokeObjectURL(u)); urls = []; };

const UNREADABLE = '記録を読み出せませんでした。記録は消えずに残っている可能性があります。アイコンやブラウザのデータは消さないでください。';

/** 記録を読み出す。起動直後は一時的に失敗することがあるので、少し待って読み直す。 */
async function loadRecords() {
  for (const wait of [0, 300, 1000]) {
    if (wait) await new Promise((r) => { setTimeout(r, wait); });
    try { records = await loadCatches(); available = true; return; } catch (err) { console.error(err); available = false; }
  }
}

export async function initLog(context) {
  ctx = context;
  await loadRecords();
  try { drafts = new Map((await loadDrafts()).map((d) => [d.id, d])); } catch (err) { console.error(err); }
}

/** 入力中の内容を書きかけとして残す。別の画面へ移っても、アプリが閉じられても続きから書ける。 */
function keepDraft() {
  if (!form || form.saved) return;
  const f = root().querySelector('form').elements;
  const texts = Object.fromEntries(['at', 'spotId', 'place', 'species', 'fish', 'count', 'size', 'method', 'bait', 'memo'].map((k) => [k, f[k].value]));
  const id = form.isNew ? 'new' : form.record.id;
  drafts.set(id, { id, base: form.record, record: { ...form.record, ...texts, caught: f.caught.value === 'yes', photos: [...form.photos] } });
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => writeDraft(id), 400);
}
const writeDraft = (id) => { if (drafts.has(id)) saveDraft(drafts.get(id)).catch(console.error); };
function dropDraft(id) {
  clearTimeout(draftTimer);
  drafts.delete(id);
  removeDraft(id).catch(console.error);
}

const spotName = (r) => ctx.spots.find((s) => s.id === r.spotId)?.name ?? (r.place || '場所の記録なし');
const fishName = (r) => ctx.all[r.species]?.name ?? (r.fish || '魚の種類は不明');
const dateText = (at) => `${at.slice(0, 4)}年${Number(at.slice(5, 7))}月${Number(at.slice(8, 10))}日 ${Number(at.slice(11, 13))}:${at.slice(14, 16)}`;
const result = (r) => (r.caught ? [r.count ? `${r.count}匹` : '釣れた', r.size && `${r.size}cm`].filter(Boolean).join('・') : '釣れず');

function condText(r) {
  const c = r.cond;
  if (!c) return ctx.spots.some((s) => s.id === r.spotId) ? '天気と潮は、通信できる時に自動で付きます' : '';
  const tide = c.tide == null ? null : `潮位${c.tide}cm（${c.flow == null ? '' : c.flow < 12 ? '止まり気味・' : c.tideDelta > 0 ? '上げ潮・' : '下げ潮・'}${tideName(r.at.slice(0, 10))}）`;
  return [weatherName(c.weatherCode), c.temp != null && `${c.temp.toFixed(1)}℃`, `${compass(c.windDir ?? 0)}の風${c.wind.toFixed(1)}m`, tide, c.seaTemp != null && `水温${c.seaTemp.toFixed(1)}℃`, LIGHT[c.light]].filter(Boolean).join(' / ');
}

function card(r, withSpot) {
  return `<li><a class="catch" href="#/log/edit/${encodeURIComponent(r.id)}">
    ${r.photos[0] ? `<img src="${photoUrl(r.photos[0])}" alt="${esc(fishName(r))}の写真" loading="lazy">` : ''}
    <span><strong>${esc(fishName(r))}　${result(r)}</strong>
    <span>${dateText(r.at)}${withSpot ? `　${esc(spotName(r))}` : ''}</span>
    ${r.method || r.bait ? `<span>${esc([r.method, r.bait].filter(Boolean).join('・'))}</span>` : ''}
    ${r.memo ? `<span class="memo">${esc(r.memo)}</span>` : ''}
    <span class="sub">${condText(r)}</span></span></a></li>`;
}

/** 釣り場ページに出す、自分の釣果。 */
export function spotCatches(spot, speciesId) {
  const here = records.filter((r) => r.spotId === spot.id);
  const mine = here.filter((r) => r.species === speciesId);
  const s = summarize(mine);
  const name = ctx.all[speciesId].name;
  const span = ([a, b], digits, unit) => (a.toFixed(digits) === b.toFixed(digits) ? `${a.toFixed(digits)}${unit}` : `${a.toFixed(digits)}〜${b.toFixed(digits)}${unit}`);
  const found = s.conds >= 3 ? [
    s.seaTemp && `水温${span(s.seaTemp, 1, '℃')}`, s.wind && `風${span(s.wind, 0, 'm')}`,
    s.rising + s.falling > 0 && `上げ潮${s.rising}回・下げ潮${s.falling}回`,
  ].filter(Boolean).join('、') : '';
  if (!available) return `<h2>ここでの自分の釣果</h2><p>${UNREADABLE}</p><p class="actions"><a href="#/log">釣果のページで読み込み直す</a></p>`;
  return `<h2>ここでの自分の釣果</h2>
    ${mine.length ? `<p><strong>${name}は${s.tries}回の記録のうち${s.hits}回釣れています。</strong>${s.hits ? `合計${s.total}匹${s.maxSize ? `、最大${s.maxSize}cm` : ''}。` : ''}</p>` : `<p>${name}の記録はまだありません。</p>`}
    ${found ? `<p>釣れた時の条件: ${found}</p>` : ''}
    ${here.length ? `<ul class="catches">${here.slice(0, 3).map((r) => card(r, false)).join('')}</ul>` : ''}
    <p class="actions"><a class="button" href="#/log/new/${spot.id}/${speciesId}">ここでの釣果を記録する</a>${here.length ? '<a href="#/log">すべての記録を見る</a>' : ''}</p>`;
}
export const caughtMonths = (spotId, speciesId) => summarize(records.filter((r) => r.spotId === spotId && r.species === speciesId)).months;

const unsaved = () => {
  const last = Number(localStorage.getItem('backupAt') ?? 0);
  return records.filter((r) => r.updatedAt > last).length;
};

/** 直しかけの元になった記録が、その後変わっていないか。 */
const current = (d) => records.some((r) => r.id === d.id && r.updatedAt === d.base.updatedAt);

function renderRecords(message = '') {
  form = null;
  freeUrls();
  const s = summarize(records);
  const left = unsaved();
  root().innerHTML = `<header class="list-head"><h1>釣果の記録</h1>${available ? '<a class="button" href="#/log/new">記録する</a>' : ''}</header>
    <main>
      <p class="notice" role="status" ${message || !available ? '' : 'hidden'}>${available ? esc(message) : `${UNREADABLE}プライベートブラウズを使っている場合は、通常の画面で開いてください。`}</p>
      ${available ? '' : '<p class="actions"><button type="button" class="button main" data-log="reload">もう一度読み込む</button></p>'}
      ${available ? [...drafts.values()].filter((d) => d.id === 'new' || current(d)).map((d) => `<p class="notice calm"><a href="#/log/${d.id === 'new' ? 'new' : `edit/${encodeURIComponent(d.id)}`}">${d.id === 'new' ? 'まだ保存していない、書きかけの釣果があります' : `${dateText(d.base.at)}の記録に、まだ保存していない変更があります`}（続きを書く）</a></p>`).join('') : ''}
      ${records.length ? `<p>${s.tries}件の記録、うち釣れたのは${s.hits}件、合計${s.total}匹です。</p><ul class="catches">${records.map((r) => card(r, true)).join('')}</ul>`
    : available ? '<p>まだ記録がありません。釣れなかった日も残しておくと、釣れにくい条件が見えてきます。</p>' : ''}
      <section><h2>バックアップ</h2>
        <p>記録と写真は、この端末のブラウザの中だけに保存されます。ほかの人には見えませんが、ブラウザのデータを消すと記録も消えます。ときどきファイルに書き出してください。</p>
        ${left ? `<p><strong>まだ書き出していない記録が${left}件あります。</strong></p>` : ''}
        <p class="actions"><button type="button" class="button" data-log="export" ${records.length ? '' : 'hidden'}>ファイルに書き出す</button>
        <label class="button">ファイルから戻す<input type="file" accept=".json,application/json" data-log="import" class="visually-hidden"></label></p>
        <p><strong>iPhoneでは、ホーム画面に追加したアイコンから開いて使ってください。</strong>Safariの画面で記録すると、しばらく開かなかった時に自動で消されることがあります。アイコンから開いた画面とSafariの画面では、記録は別々に保存されます。<strong>アイコンを消すと、記録も消えることがあります。</strong>消す前に、必ずファイルに書き出してください。</p>
        <p class="fine">書き出したファイルには、写真とメモも入ります。</p>
      </section>
    </main>`;
}

const option = (value, label, current) => `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(label)}</option>`;

function fishOptions(spotId, current) {
  const first = ctx.spots.find((s) => s.id === spotId)?.species ?? [];
  const rest = Object.keys(ctx.all).filter((id) => !first.includes(id));
  const list = (ids) => ids.map((id) => option(id, ctx.all[id].name, current)).join('');
  return `${first.length ? `<optgroup label="この釣り場の対象">${list(first)}</optgroup>` : ''}<optgroup label="ほかの魚">${list(rest)}${option('', 'その他・わからない', current)}</optgroup>`;
}

function renderForm(original, isNew) {
  const kept = drafts.get(isNew ? 'new' : original.id);
  const draft = kept && (isNew || current(kept)) ? kept : null;
  const record = draft?.record ?? original;
  form = { record: draft?.base ?? original, isNew, photos: [...record.photos], busy: false, adding: null, saved: false };
  freeUrls();
  root().innerHTML = `<header class="list-head"><h1>${isNew ? '釣果を記録する' : '記録を直す'}</h1><a href="#/log">戻る</a></header>
    <main>${draft ? '<p class="notice calm">前に書きかけた内容を戻しました。 <button type="button" class="link" data-log="restart">書きかけを消す</button></p>' : ''}<form class="log-form" novalidate>
      <fieldset class="choice"><legend>結果</legend>
        <label><input type="radio" name="caught" value="yes" ${record.caught ? 'checked' : ''}><span>釣れた</span></label>
        <label><input type="radio" name="caught" value="no" ${record.caught ? '' : 'checked'}><span>釣れなかった</span></label></fieldset>
      <label>日時<input type="datetime-local" name="at" value="${record.at}" max="${ctx.minuteNow()}" required></label>
      <label>釣り場<select name="spotId">${ctx.spots.map((s) => option(s.id, s.name, record.spotId)).join('')}${option('', 'その他の場所', record.spotId)}</select></label>
      <label data-other="place">場所の名前<input name="place" maxlength="80" value="${esc(record.place)}"></label>
      <label><span data-fish-label></span><select name="species">${fishOptions(record.spotId, record.species)}</select></label>
      <label data-other="fish">魚の名前（わかれば）<input name="fish" maxlength="80" value="${esc(record.fish)}"></label>
      <div class="pair" data-caught><label>数（匹）<input type="number" name="count" inputmode="numeric" min="1" max="999" step="1" value="${record.count ?? ''}"></label>
        <label>大きさ（cm）<input type="number" name="size" inputmode="decimal" min="0.1" max="500" step="0.1" value="${record.size ?? ''}"></label></div>
      <label>釣り方<input name="method" maxlength="80" value="${esc(record.method)}" autocomplete="off"></label>
      <div class="picks" data-picks="method" role="group" aria-label="釣り方の候補"></div>
      <label>エサ・ルアー<input name="bait" maxlength="120" value="${esc(record.bait)}" autocomplete="off"></label>
      <div class="picks" data-picks="bait" role="group" aria-label="エサ・ルアーの候補"></div>
      <label>メモ<textarea name="memo" rows="4" maxlength="2000">${esc(record.memo)}</textarea></label>
      <div><p class="label">写真（${MAX_PHOTOS}枚まで）</p><div class="photos"></div>
        <label class="button" data-add-photo>写真を選ぶ<input type="file" accept="image/*" multiple data-log="photo" class="visually-hidden"></label></div>
      <p class="fine">天気・風・潮・水温は、日時と釣り場から自動で付きます。写真は縮小して保存し、写真に含まれる撮影場所の情報は取り除きます。</p>
      <p class="notice" id="log-error" role="alert" hidden></p>
      <p class="actions"><button class="button main">保存する</button>${isNew ? '' : '<button type="button" class="link remove" data-log="remove">この記録を消す</button>'}</p>
    </form></main>`;
  syncForm();
  renderPhotos();
}

const BAITS = ['アオイソメ', 'オキアミ', 'アミエビ', 'ジグヘッドとワーム', 'エギ', 'メタルジグ'];
const MAX_PICKS = 5;

/** 入力欄の下に候補を並べる。自分が使ったものを新しい順に先に出し、文字を打つと絞り込む。 */
function renderPicks(name) {
  const f = root().querySelector('form').elements;
  const typed = f[name].value.trim();
  const usual = name === 'bait' ? BAITS : [ctx.all[f.species.value]?.method, ...Object.values(ctx.all).map((s) => s.method)];
  const all = [...new Set([...records.map((r) => r[name]), ...usual])].filter(Boolean);
  const list = !typed || all.includes(typed) ? all : all.filter((v) => v.toLowerCase().includes(typed.toLowerCase()));
  root().querySelector(`[data-picks="${name}"]`).innerHTML = list.slice(0, MAX_PICKS)
    .map((v) => `<button type="button" data-log="pick" data-name="${name}" data-value="${esc(v)}" aria-pressed="${v === typed}">${esc(v)}</button>`).join('');
}

function syncForm() {
  const f = root().querySelector('form');
  const caught = f.elements.caught.value === 'yes';
  f.querySelector('[data-other="place"]').hidden = f.elements.spotId.value !== '';
  f.querySelector('[data-other="fish"]').hidden = f.elements.species.value !== '';
  f.querySelector('[data-caught]').hidden = !caught;
  f.querySelector('[data-fish-label]').textContent = caught ? '釣れた魚' : '狙った魚';
  renderPicks('method');
  renderPicks('bait');
}

function renderPhotos() {
  freeUrls();
  root().querySelector('.photos').innerHTML = form.photos.map((p, i) => `<figure><img src="${photoUrl(p)}" alt="写真${i + 1}"><button type="button" class="link" data-log="drop" data-index="${i}">外す</button></figure>`).join('') + (form.adding ? '<p role="status">写真を準備しています…</p>' : '');
  root().querySelector('[data-add-photo]').hidden = form.adding || form.photos.length >= MAX_PHOTOS;
}

function say(message) {
  const el = document.getElementById('log-error');
  el.hidden = !message;
  el.textContent = message;
  if (message) el.scrollIntoView({ block: 'center' });
}

async function conditionsFor(record) {
  const spot = ctx.spots.find((s) => s.id === record.spotId);
  if (!spot) return null;
  return cleanCond(await fetchPast(spot, `${record.at.slice(0, 13)}:00`, ctx.tides(spot.id)).catch(() => null));
}

function backToRecords() {
  location.hash = '#/log';
  window.scrollTo(0, 0);
}

async function save() {
  if (form.busy) return;
  const editing = form;
  const here = location.hash;
  const button = root().querySelector('button.main');
  const refuse = (message) => {
    editing.busy = false;
    button.textContent = '保存する';
    if (form === editing) say(message);
    else if (!form) renderRecords(message);
  };
  editing.busy = true;
  button.textContent = '保存しています…';
  // 写真の準備が終わる前に保存すると、その写真が抜けてしまう
  const failed = await editing.adding;
  if (form !== editing) return; // 待つ間に別の画面へ移った。内容は書きかけに残っている
  if (failed) { refuse(failed); return; }
  const f = root().querySelector('form').elements;
  const at = f.at.value.slice(0, 16);
  if (!at) { refuse('日時を入れてください。'); return; }
  if (at > ctx.minuteNow()) { refuse('日時が未来になっています。'); return; }
  const caught = f.caught.value === 'yes';
  const number = (input) => (caught && input.value !== '' ? Number(input.value) : null);
  const [count, size] = [number(f.count), number(f.size)];
  if (count != null && !(Number.isInteger(count) && count > 0)) { refuse('数は1以上の整数で入れてください。'); return; }
  if (size != null && !(size > 0)) { refuse('大きさは0より大きい数で入れてください。'); return; }
  const old = editing.record;
  const next = {
    id: old.id, at, spotId: f.spotId.value, place: f.spotId.value ? '' : f.place.value.trim(),
    species: f.species.value, fish: f.species.value ? '' : f.fish.value.trim(),
    caught, count, size, method: f.method.value.trim(), bait: f.bait.value.trim(), memo: f.memo.value.trim(),
    photos: editing.photos, cond: old.cond, updatedAt: Date.now(),
  };
  if (old.at.slice(0, 13) !== at.slice(0, 13) || old.spotId !== next.spotId) next.cond = null;
  try {
    // 先に記録だけ保存し、天気は後から付ける(電波が弱くても入力を失わないため)
    await saveCatch(next);
    navigator.storage?.persist?.().catch(() => {});
    records = await loadCatches();
  } catch (err) {
    console.error(err);
    refuse(err?.name === 'QuotaExceededError'
      ? '保存できませんでした。端末の空き容量を確認してください。'
      : '保存できませんでした。もう一度「保存する」を押してください。それでもだめなら、アプリを開き直すと続きから書けます。');
    return;
  }
  editing.saved = true;
  dropDraft(editing.isNew ? 'new' : old.id);
  if (location.hash === here) backToRecords();
  else ctx.refresh();
  if (!next.cond) await fillConditions();
}

/** 天気がまだ付いていない記録に、条件を付ける。 */
export async function fillConditions() {
  let changed = false;
  for (const r of records.filter((x) => !x.cond && ctx.spots.some((s) => s.id === x.spotId)).slice(0, 10)) {
    const cond = await conditionsFor(r);
    if (!cond) continue;
    await addCond(r, cond);
    changed = true;
  }
  if (!changed) return;
  records = await loadCatches();
  ctx.refresh();
}

export const refreshLog = () => { if (!form) renderRecords(); };

export function showLog([action, a, b]) {
  if (action === 'new' && available) {
    const last = records[0];
    const spot = ctx.spots.find((s) => s.id === a) ?? ctx.spots.find((s) => s.id === last?.spotId) ?? ctx.spots[0];
    return renderForm({
      id: crypto.randomUUID(), at: ctx.minuteNow(), spotId: spot.id, place: '', species: ctx.all[b] ? b : spot.species[0], fish: '',
      caught: true, count: null, size: null, method: '', bait: '', memo: '', photos: [], cond: null, updatedAt: 0,
    }, true);
  }
  const record = action === 'edit' && records.find((r) => r.id === decodeURIComponent(a ?? ''));
  return record ? renderForm(record, false) : renderRecords();
}

async function writeBackup() {
  const at = Date.now();
  const file = new File([await exportFile(records)], `fishingspot-${nowKey().slice(0, 10)}.json`, { type: 'application/json' });
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); } catch (err) { if (err.name === 'AbortError') return; throw err; }
  } else {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60e3);
  }
  localStorage.setItem('backupAt', at);
  renderRecords('書き出しました。保存先にファイルがあるか確認してください。');
}

export function bindLog() {
  const view = root();
  view.addEventListener('submit', (e) => { e.preventDefault(); save(); });
  view.addEventListener('input', (e) => {
    if (['method', 'bait'].includes(e.target.name)) renderPicks(e.target.name);
    if (e.target.name) keepDraft();
  });
  // 裏に回るとそのまま閉じられることがあるので、待たずに書き込む
  document.addEventListener('visibilitychange', () => { if (document.hidden) { clearTimeout(draftTimer); drafts.forEach((d) => writeDraft(d.id)); } });
  view.addEventListener('change', async (e) => {
    const kind = e.target.dataset.log;
    if (kind === 'photo') {
      const editing = form;
      const files = [...e.target.files];
      e.target.value = '';
      editing.adding = (async () => {
        let failed = files.length > MAX_PHOTOS - editing.photos.length ? `写真は${MAX_PHOTOS}枚までです。` : '';
        for (const file of files.slice(0, MAX_PHOTOS - editing.photos.length)) {
          try { editing.photos.push(await shrinkPhoto(file)); } catch { failed = '読み込めない写真がありました。'; }
        }
        return failed;
      })();
      renderPhotos();
      keepDraft();
      const failed = await editing.adding;
      editing.adding = null;
      // 一度離れて同じ書きかけに戻っている時は、今の入力画面のほうに写真を渡す
      if (form && form.record === editing.record) { form.photos = editing.photos; renderPhotos(); say(failed); keepDraft(); } else {
        // 準備中に別の画面へ移った時も、書きかけに写真を加える
        const draft = drafts.get(editing.isNew ? 'new' : editing.record.id);
        if (draft?.base === editing.record) { draft.record.photos = [...editing.photos]; writeDraft(draft.id); }
      }
    } else if (kind === 'import') {
      try {
        const added = await importBackup(await e.target.files[0].text());
        records = await loadCatches();
        renderRecords(added ? `${added}件の記録を戻しました。` : '新しく戻す記録はありませんでした。');
      } catch (err) {
        console.error(err);
        if (err.added === undefined) { renderRecords('ファイルを読み込めませんでした。FishingSpotで書き出したファイルか確認してください。'); return; }
        await loadRecords();
        renderRecords(`途中で止まりました。${err.added}件は戻せています。空き容量を確認して、同じファイルをもう一度選ぶと続きから戻せます。`);
      }
    } else if (form && !['method', 'bait'].includes(e.target.name)) {
      // 釣り方とエサは input で描き直し済み。ここでも描き直すと、押しかけた候補のボタンが消えてしまう
      if (e.target.name === 'spotId') {
        const select = view.querySelector('[name="species"]');
        select.innerHTML = fishOptions(e.target.value, select.value);
      }
      syncForm();
      keepDraft();
    }
  });
  view.addEventListener('click', async (e) => {
    const el = e.target.closest('button[data-log]');
    if (!el) return;
    if (el.dataset.log === 'pick') {
      const { name, value } = el.dataset;
      const input = view.querySelector(`[name="${name}"]`);
      input.value = input.value.trim() === value ? '' : value; // もう一度押すと取り消し
      renderPicks(name);
      [...view.querySelectorAll(`[data-picks="${name}"] button`)].find((b) => b.dataset.value === value)?.focus({ preventScroll: true });
      keepDraft();
    }
    if (el.dataset.log === 'reload') { el.disabled = true; await loadRecords(); if (!form) renderRecords(); if (available) fillConditions().catch(console.error); }
    if (el.dataset.log === 'restart' && window.confirm('書きかけの内容を消します。保存済みの記録は消えません。')) { dropDraft(form.isNew ? 'new' : form.record.id); showLog(location.hash.split('/').slice(2)); }
    if (el.dataset.log === 'drop') { form.photos.splice(Number(el.dataset.index), 1); renderPhotos(); keepDraft(); }
    if (el.dataset.log === 'export') writeBackup().catch((err) => { console.error(err); renderRecords('書き出せませんでした。'); });
    if (el.dataset.log === 'remove' && window.confirm('この記録と写真を消します。元に戻せません。')) {
      const { id } = form.record;
      try { await removeCatch(id); records = await loadCatches(); } catch (err) { console.error(err); say('消せませんでした。もう一度試してください。'); return; }
      form.saved = true;
      dropDraft(id);
      backToRecords();
    }
  });
}
