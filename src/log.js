// 釣果の記録ページ。app.js から必要なもの(釣り場・魚・潮位など)を受け取って動く。
import { fetchPast, tideName, weatherName } from './conditions.js';
import { compass } from './judge.js';
import { addCond, cleanCond, exportFile, importBackup, loadCatches, parseBackup, loadDrafts, removeCatch, removeDraft, saveCatch, saveDraft, shrinkPhoto, summarize } from './store.js';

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
let who = 'all'; // 見る記録: all 全員 / me 自分 / friends 仲間
let pending = null; // 読み込む前に、誰の記録として入れるかを聞いているファイル
// 仲間ごとに、前に読み込んだファイルを書き出した時刻。古いファイルを選んで、新しい記録を消してしまわないように
const IMPORTED = 'importedAt';
const importedAt = () => { try { return JSON.parse(localStorage.getItem(IMPORTED)) ?? {}; } catch { return {}; } };
const when = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}月${d.getDate()}日 ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };

/** 仲間のファイルを読み込む前の注意。ファイルにない記録は消えるので、その件数と、前に読み込んだファイルより古くないかを出す。 */
function importNote({ data, gone, last }) {
  const name = esc(data.owner.name);
  const loses = gone ? `読み込むと、この端末にある${name}さんの記録のうち<strong>${gone}件が消えます</strong>。` : '';
  if (pending.older) {
    const made = data.exportedAt ? `${when(data.exportedAt)}に書き出したもの` : '書き出した時刻が入っていない、前の形のファイル';
    return `<p class="warn">このファイル（${made}）は、前に読み込んだ${name}さんのファイル（${when(last)}に書き出し）より古いものです。${loses}新しいファイルがないか確かめてください。</p>`;
  }
  const made = data.exportedAt ? `<p class="fine">${when(data.exportedAt)}に書き出したファイルです。</p>` : '';
  return `${made}${gone ? `<p>このファイルに入っていない${name}さんの記録${gone}件は、${name}さんが消したものとして、この端末からも消えます。</p>` : ''}`;
}
let naming = false; // 名前を変えている途中か

/** この端末の持ち主の名前と、見分け用の番号。書き出すファイルに入る。番号は名前を変えても変わらない。 */
const readMe = () => {
  try {
    const me = JSON.parse(localStorage.getItem('me'));
    return typeof me?.id === 'string' && typeof me.name === 'string' ? me : null;
  } catch { return null; }
};
let me = readMe();
const setMe = (value) => { me = value; localStorage.setItem('me', JSON.stringify(value)); };
/** 仲間から読み込んだ記録には owner が付く。付いていない記録は自分の記録。 */
const isMine = (r) => !r.owner || r.owner.id === me?.id;
const mine = () => records.filter(isMine);
const friends = () => [...new Map(records.filter((r) => !isMine(r)).map((r) => [r.owner.id, r.owner])).values()];
const shown = (list) => list.filter((r) => who === 'all' || (who === 'me') === isMine(r));
const whoButtons = () => (friends().length ? `<div class="picks who" role="group" aria-label="表示する記録">${[['all', '全員'], ['me', '自分'], ['friends', '仲間']]
  .map(([v, label]) => `<button type="button" data-who="${v}" aria-pressed="${who === v}">${label}</button>`).join('')}</div>` : '');
const whoLabel = () => (!friends().length ? '' : { all: '全員の記録', me: '自分の記録', friends: '仲間の記録' }[who]);
const root = () => document.getElementById('log-view');
// 読み直した直後などに写真がうまく読めないことがある。1枚のせいで画面全体が出なくならないよう、読めない写真は飛ばす
const blobUrl = (blob) => { try { return URL.createObjectURL(blob); } catch (err) { console.error(err); return ''; } };
const photoUrl = (blob) => { const u = blobUrl(blob); if (u) urls.push(u); return u; };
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
  // 仲間の記録はこの端末では直せないので、開けないようにする
  const [open, close] = isMine(r) ? [`<a class="catch" href="#/log/edit/${encodeURIComponent(r.id)}">`, '</a>'] : ['<div class="catch">', '</div>'];
  // 写真は押すと大きく見る。欄のほかの所は今までどおり直す画面へ
  const n = r.photos?.length ?? 0;
  const first = n ? photoUrl(r.photos[0]) : '';
  return `<li>${first ? `<button type="button" class="shot" data-photos="${esc(r.id)}" aria-label="${esc(fishName(r))}の写真を大きく見る${n > 1 ? `（${n}枚）` : ''}">
    <img src="${first}" alt="" loading="lazy">${n > 1 ? `<span class="count" aria-hidden="true">${n}枚</span>` : ''}</button>` : ''}${open}
    <span><strong>${esc(fishName(r))}　${result(r)}</strong>
    ${isMine(r) ? '' : `<span class="owner">${esc(r.owner.name)}さんの記録</span>`}
    <span>${dateText(r.at)}${withSpot ? `　${esc(spotName(r))}` : ''}</span>
    ${r.method || r.bait ? `<span>${esc([r.method, r.bait].filter(Boolean).join('・'))}</span>` : ''}
    ${r.memo ? `<span class="memo">${esc(r.memo)}</span>` : ''}
    <span class="sub">${condText(r)}</span></span>${close}</li>`;
}

/** 釣り場ページに出す釣果。仲間の記録があれば、全員・自分・仲間で切り替えられる。 */
export function spotCatches(spot, speciesId) {
  const here = shown(records).filter((r) => r.spotId === spot.id);
  const target = here.filter((r) => r.species === speciesId);
  const s = summarize(target);
  const name = ctx.all[speciesId].name;
  const span = ([a, b], digits, unit) => (a.toFixed(digits) === b.toFixed(digits) ? `${a.toFixed(digits)}${unit}` : `${a.toFixed(digits)}〜${b.toFixed(digits)}${unit}`);
  const found = s.conds >= 3 ? [
    s.seaTemp && `水温${span(s.seaTemp, 1, '℃')}`, s.wind && `風${span(s.wind, 0, 'm')}`,
    s.rising + s.falling > 0 && `上げ潮${s.rising}回・下げ潮${s.falling}回`,
  ].filter(Boolean).join('、') : '';
  if (!available) return `<h2>ここでの釣果</h2><p>${UNREADABLE}</p><p class="actions"><a href="#/log">釣果のページで読み込み直す</a></p>`;
  return `<h2>ここでの釣果</h2>${whoButtons()}
    ${target.length ? `<p>${whoLabel() ? `${whoLabel()}で、` : ''}<strong>${name}は${s.trips}回の釣行のうち${s.tripHits}回釣れています。</strong>${s.hits ? `合計${s.total}匹${s.maxSize ? `、最大${s.maxSize}cm` : ''}。` : ''}</p>` : `<p>${name}の記録はまだありません。</p>`}
    ${found ? `<p>釣れた時の条件: ${found}</p>` : ''}
    ${here.length ? `<ul class="catches">${here.slice(0, 3).map((r) => card(r, false)).join('')}</ul>` : ''}
    <p class="actions"><a class="button" href="#/log/new/${spot.id}/${speciesId}">ここでの釣果を記録する</a>${here.length ? '<a href="#/log">すべての記録を見る</a>' : ''}</p>`;
}
export const caughtMonths = (spotId, speciesId) => summarize(records.filter((r) => r.spotId === spotId && r.species === speciesId)).months;

const unsaved = () => {
  const last = Number(localStorage.getItem('backupAt') ?? 0);
  return mine().filter((r) => r.updatedAt > last).length;
};

/** 直しかけの元になった記録が、その後変わっていないか。 */
const current = (d) => records.some((r) => r.id === d.id && r.updatedAt === d.base.updatedAt);

let note = ''; // 最後に出した知らせ。天気が後から付いて描き直しても消さない
function renderRecords(message = '') {
  note = message;
  form = null;
  freeUrls();
  const s = summarize(records);
  const left = unsaved();
  const list = shown(records);
  const others = friends();
  root().innerHTML = `<header class="list-head"><h1>釣果の記録</h1>${available ? '<a class="button" href="#/log/new">記録する</a>' : ''}</header>
    <main>
      <p class="notice" role="status" ${message || !available ? '' : 'hidden'}>${available ? esc(message) : `${UNREADABLE}プライベートブラウズを使っている場合は、通常の画面で開いてください。`}</p>
      ${available ? '' : '<p class="actions"><button type="button" class="button main" data-log="reload">もう一度読み込む</button></p>'}
      ${available ? [...drafts.values()].filter((d) => d.id === 'new' || current(d)).map((d) => `<p class="notice calm"><a href="#/log/${d.id === 'new' ? 'new' : `edit/${encodeURIComponent(d.id)}`}">${d.id === 'new' ? 'まだ保存していない、書きかけの釣果があります' : `${dateText(d.base.at)}の記録に、まだ保存していない変更があります`}（続きを書く）</a></p>`).join('') : ''}
      ${pending ? `<div class="notice calm" role="status"><p>このファイルは「<strong>${esc(pending.data.owner.name)}</strong>」さんの記録です（${pending.data.catches.length}件）。</p>
        ${importNote(pending)}
        <p class="actions"><button type="button" class="button${pending.older ? '' : ' main'}" data-log="as-friend">${esc(pending.data.owner.name)}さんの記録として読み込む</button>
        <button type="button" class="button" data-log="as-mine">自分の記録として戻す</button><button type="button" class="link" data-log="cancel-import">やめる</button></p>
        <p class="fine">「自分の記録として戻す」は、機種変更などで自分が前に書き出したファイルを戻す時だけ選んでください。</p></div>` : ''}
      ${records.length ? `${whoButtons()}<p>${whoLabel() ? `${whoLabel()}は` : ''}${s.tries}件、うち釣れたのは${s.hits}件、合計${s.total}匹です。</p><ul class="catches">${list.map((r) => card(r, true)).join('')}</ul>`
    : available ? '<p>まだ記録がありません。釣れなかった日も残しておくと、釣れにくい条件が見えてきます。</p>' : ''}
      ${available ? `<section><h2>あなたの名前</h2>
        ${me && !naming ? `<p>書き出すファイルに「<strong>${esc(me.name)}</strong>」の名前が入ります。 <button type="button" class="link" data-log="rename">変える</button></p>`
    : `<form class="name-form" data-log="name"><label>名前（あだ名でかまいません）<input name="name" maxlength="20" required value="${esc(me?.name ?? '')}" autocomplete="nickname"></label><button class="button">決める</button></form>
        <p class="fine">仲間に渡すファイルに入り、仲間の画面でだれの記録かを見分けるのに使います。公開ページには出ません。</p>`}</section>` : ''}
      ${others.length ? `<section><h2>仲間の記録</h2><ul class="friends">${others.map((o) => `<li>${esc(o.name)}　${records.filter((r) => r.owner?.id === o.id).length}件 <button type="button" class="link" data-log="forget" data-owner="${esc(o.id)}">消す</button></li>`).join('')}</ul>
        <p class="fine">同じ人の新しいファイルを読み込むと、その人の記録は新しい内容に入れ替わります。仲間の記録はこの端末では直せません。</p></section>` : ''}
      <section><h2>書き出し・読み込み</h2>
        <p>記録と写真は、この端末のブラウザの中だけに保存されます。ほかの人には見えませんが、ブラウザのデータを消すと記録も消えます。ときどきファイルに書き出してください。</p>
        ${left ? `<p><strong>まだ書き出していない記録が${left}件あります。</strong></p>` : ''}
        <p class="actions"><button type="button" class="button" data-log="export" ${mine().length ? '' : 'hidden'}>ファイルに書き出す</button>
        <label class="button">ファイルから読み込む<input type="file" accept=".json,application/json" data-log="import" class="visually-hidden"></label></p>
        <p><strong>iPhoneでは、ホーム画面に追加したアイコンから開いて使ってください。</strong>Safariの画面で記録すると、しばらく開かなかった時に自動で消されることがあります。アイコンから開いた画面とSafariの画面では、記録は別々に保存されます。<strong>アイコンを消すと、記録も消えることがあります。</strong>消す前に、必ずファイルに書き出してください。</p>
        <p>仲間と見せ合う時は、書き出したファイルを渡し、受け取ったファイルを「ファイルから読み込む」で選びます。仲間の記録は、自分の記録とは分けて並びます。</p>
        <p class="fine">書き出すのは自分の記録だけで、写真・メモ・場所もすべて入ります。仲間から読み込んだ記録は入りません。</p>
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
  const all = [...new Set([...mine().map((r) => r[name]), ...usual])].filter(Boolean);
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

export const refreshLog = () => { if (!form) renderRecords(note); };

export function showLog([action, a, b]) {
  note = '';
  if (action === 'new' && available) {
    const last = mine()[0];
    const spot = ctx.spots.find((s) => s.id === a) ?? ctx.spots.find((s) => s.id === last?.spotId) ?? ctx.spots[0];
    return renderForm({
      id: crypto.randomUUID(), at: ctx.minuteNow(), spotId: spot.id, place: '', species: ctx.all[b] ? b : spot.species[0], fish: '',
      caught: true, count: null, size: null, method: '', bait: '', memo: '', photos: [], cond: null, updatedAt: 0,
    }, true);
  }
  const record = action === 'edit' && mine().find((r) => r.id === decodeURIComponent(a ?? ''));
  return record ? renderForm(record, false) : renderRecords();
}

/** 読み込んで、結果を伝える。owner があれば、その人の記録として入れ替える。 */
async function bring(data, owner, older = false) {
  try {
    const { added, removed } = await importBackup(data, owner);
    records = await loadCatches();
    renderRecords(owner
      ? `${owner.name}さんの記録を読み込みました（新しい記録${added}件${removed ? (older ? `、古いファイルに無かった記録${removed}件を消しました` : `、${owner.name}さんが消した記録${removed}件をこちらでも消しました`) : ''}）。`
      : added ? `${added}件の記録を戻しました。` : '新しく戻す記録はありませんでした。');
    if (records.some((r) => !r.cond)) fillConditions().catch(console.error);
    return true;
  } catch (err) {
    console.error(err);
    await loadRecords();
    renderRecords(`途中で止まりました。${err.added ?? 0}件は読み込めています。空き容量を確認して、同じファイルをもう一度選ぶと続きから読み込めます。`);
    if (records.some((r) => !r.cond)) fillConditions().catch(console.error);
    return false;
  }
}

async function writeBackup() {
  if (!me) {
    renderRecords('書き出す前に、あなたの名前を決めてください。');
    root().querySelector('.name-form input').focus();
    return;
  }
  const at = Date.now();
  const label = me.name.replace(/[\\/:*?"<>|\s.]/g, '') || 'me';
  // Google ドライブなどは同じ名前のファイルも別々に残すので、どれが新しいか分かるよう時刻(分まで)も付ける。例: fishingspot-けん-2026-12-19-1432.json
  const stamp = ctx.minuteNow().replace('T', '-').replace(':', '');
  const file = new File([await exportFile(mine(), me)], `fishingspot-${label}-${stamp}.json`, { type: 'application/json' });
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

/**
 * 釣果の写真を画面いっぱいに出す。2枚以上は左右にめくる。
 * 開く時に履歴を1つ足し、ブラウザの「戻る」(画面の左端から右へなぞる)でも閉じられるようにする。
 */
let viewer;
function showPhotos(record) {
  if (!viewer) {
    viewer = document.createElement('dialog');
    viewer.className = 'photo-view';
    viewer.setAttribute('aria-label', '釣果の写真');
    viewer.innerHTML = `<div class="pv-strip"></div>
      <button type="button" class="pv-step" data-pv="-1" aria-label="前の写真">‹</button><button type="button" class="pv-step" data-pv="1" aria-label="次の写真">›</button>
      <div class="pv-top"><span class="pv-count" aria-live="polite"></span><button type="button" class="button" data-pv="close">閉じる</button></div>`;
    document.body.append(viewer);
    const strip = viewer.querySelector('.pv-strip');
    const count = () => {
      const total = strip.children.length;
      const at = Math.round(strip.scrollLeft / strip.clientWidth) + 1;
      viewer.querySelector('.pv-count').textContent = total > 1 ? `${Math.min(at, total)} / ${total}` : '';
      viewer.querySelector('[data-pv="-1"]').disabled = at <= 1;
      viewer.querySelector('[data-pv="1"]').disabled = at >= total;
    };
    // マウスではめくれないので、Mac 用に前後のボタンと矢印キーでも動かす
    const step = (d) => strip.scrollBy({ left: d * strip.clientWidth, behavior: 'smooth' });
    viewer.querySelectorAll('.pv-step').forEach((b) => b.addEventListener('click', () => step(Number(b.dataset.pv))));
    viewer.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); step(e.key === 'ArrowLeft' ? -1 : 1); } });
    strip.addEventListener('scroll', count, { passive: true });
    viewer.count = count;
    viewer.querySelector('[data-pv="close"]').addEventListener('click', () => viewer.close());
    viewer.addEventListener('close', () => {
      viewer.querySelectorAll('img').forEach((img) => { if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src); });
      strip.innerHTML = '';
      // 自分が足した履歴の上にいる時だけ戻す(読み直しで残った古い印では戻さない)
      if (history.state?.photos === viewer.mark) history.back();
    });
    window.addEventListener('popstate', () => { if (viewer.open) viewer.close(); });
  }
  const strip = viewer.querySelector('.pv-strip');
  const total = record.photos.length;
  // 一覧の描き直しで消える URL と分けるため、ここで使う分は別に作り、閉じる時に片付ける
  strip.innerHTML = record.photos.map((p, i) => `<figure><img src="${blobUrl(p)}" alt="${esc(fishName(record))}の写真${total > 1 ? `（${i + 1}枚目）` : ''}"></figure>`).join('');
  viewer.mark = Date.now();
  history.pushState({ ...history.state, photos: viewer.mark }, '');
  viewer.showModal();
  strip.scrollLeft = 0;
  viewer.classList.toggle('many', total > 1);
  viewer.count();
}

export function bindLog() {
  const view = root();
  // 釣り場ページにも釣果の欄があるので、画面全体で受ける
  document.addEventListener('click', (e) => {
    const el = e.target.closest('button[data-photos]');
    const record = el && records.find((r) => r.id === el.dataset.photos);
    if (record?.photos.length) showPhotos(record);
  });
  view.addEventListener('submit', (e) => {
    e.preventDefault();
    if (e.target.dataset.log !== 'name') { save(); return; }
    const name = e.target.elements.name.value.trim().slice(0, 20);
    if (!name) return;
    setMe({ id: me?.id ?? crypto.randomUUID(), name });
    naming = false;
    renderRecords('名前を決めました。');
  });
  // 全員・自分・仲間の切り替え。釣り場ページにもあるので、画面全体で受ける
  document.addEventListener('click', (e) => {
    const el = e.target.closest('button[data-who]');
    if (!el) return;
    who = el.dataset.who;
    ctx.refresh();
  });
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
      const file = e.target.files[0];
      e.target.value = '';
      let data;
      try { data = parseBackup(await file.text()); } catch (err) {
        console.error(err);
        renderRecords('ファイルを読み込めませんでした。FishingSpotで書き出したファイルか確認してください。');
        return;
      }
      // 名前のない古いファイルと、自分が書き出したファイルは、自分の記録として戻す
      if (!data.owner || data.owner.id === me?.id) { await bring(data, null); return; }
      const ids = new Set(data.catches.map((r) => r.id));
      const gone = records.filter((r) => r.owner?.id === data.owner.id && !ids.has(r.id)).length;
      const last = importedAt()[data.owner.id] ?? null;
      pending = { data, gone, last, older: Boolean(last) && (!data.exportedAt || data.exportedAt < last) };
      renderRecords();
      root().querySelector('[data-log="as-friend"]').focus();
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
    if (el.dataset.log === 'as-friend' && pending) {
      const { data, older } = pending;
      pending = null;
      if (await bring(data, data.owner, older) && data.exportedAt) {
        const seen = importedAt();
        seen[data.owner.id] = Math.max(seen[data.owner.id] ?? 0, data.exportedAt);
        try { localStorage.setItem(IMPORTED, JSON.stringify(seen)); } catch (err) { console.error(err); }
      }
    }
    if (el.dataset.log === 'as-mine' && pending) {
      const { data } = pending;
      pending = null;
      // 新しい端末で前の端末のファイルを戻した時は、前の名前と番号を引き継ぐ。仲間の画面で同じ人のままになる
      if (!me) setMe(data.owner);
      await bring(data, null);
    }
    if (el.dataset.log === 'cancel-import') { pending = null; renderRecords(); }
    if (el.dataset.log === 'rename') { naming = true; renderRecords(); root().querySelector('.name-form input').focus(); }
    if (el.dataset.log === 'forget') {
      const owner = friends().find((o) => o.id === el.dataset.owner);
      if (!owner || !window.confirm(`${owner.name}さんの記録を、この端末から消します。${owner.name}さんの端末の記録は消えません。`)) return;
      try {
        for (const r of records.filter((x) => x.owner?.id === owner.id)) await removeCatch(r.id);
      } catch (err) { console.error(err); }
      await loadRecords();
      if (!friends().length) who = 'all';
      renderRecords(`${owner.name}さんの記録を消しました。`);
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
