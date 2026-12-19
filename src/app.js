import './update.js';
import { judge, LEVELS, compass, outlook } from './judge.js';
import { FIT, lureTips, termsIn } from './lure.js';
import { bindLog, caughtMonths, fillConditions, initLog, refreshLog, showLog, spotCatches } from './log.js';
import { buildHours, fetchForecasts, minuteNow, nowKey, tideName, weatherIcon, weatherName } from './conditions.js';

const $ = (id) => document.getElementById(id);
// index.html が app.js に付けた番号を、データの読み込みにも付ける(scripts/stamp.mjs)
const version = new URL(import.meta.url).search;
const json = async (path, options) => {
  const res = await fetch(path + version, options);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
};
const EVIDENCE = { here: 'この釣り場で紹介あり', area: '周辺の情報あり', prefecture: '県の情報あり', general: '一般的な目安' };
const SEASON = ['釣れない', '端の時期', '釣れる', '最盛期'];
const LIGHT = { day: '日中', twilight: '朝夕', night: '夜' };
const WEEK = '日月火水木金土';
const dayLabel = (date) => {
  const d = new Date(`${date}T00:00:00Z`);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${WEEK[d.getUTCDay()]}）`;
};

// data: 釣り場id → { hours, tides }。loaded になるまでは空
const state = { spots: [], all: {}, data: {}, loaded: false, missing: [], listDate: null, filter: '', spot: null, species: null, tides: null, hours: [], key: null };
const rate = (hour, id = state.species) => judge(state.all[id], state.spot.seaFacing, hour);
const selected = () => state.hours.find((h) => h.key === state.key);
const evidence = (id) => EVIDENCE[state.spot.speciesNotes?.[id]?.here ? 'here' : state.all[id].evidence];
const badge = (r) => (r.dangers.length
  ? { mark: '!', label: '中止を推奨', cls: 'danger' }
  : { ...LEVELS[r.level], cls: `l${r.level}` });

function renderSpot() {
  const { spot } = state;
  $('spot-name').textContent = spot.name;
  $('spot-area').textContent = spot.area;
  $('spot-summary').textContent = spot.summary;
  const z = 17;
  const n = 2 ** z;
  const x = ((spot.lon + 180) / 360) * n;
  const y = ((1 - Math.asinh(Math.tan((spot.lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const tiles = [];
  for (let dy = -2; dy <= 2; dy++) for (let dx = -4; dx <= 4; dx++) {
    const tx = Math.floor(x) + dx;
    const ty = Math.floor(y) + dy;
    tiles.push(`<img alt="" src="https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/${z}/${tx}/${ty}.jpg" style="left:calc(50% + ${Math.round((tx - x) * 256)}px);top:calc(50% + ${Math.round((ty - y) * 256)}px)">`);
  }
  $('aerial').innerHTML = `${tiles.join('')}<span class="pin"></span><a class="credit" href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>${spot.model ? '<button type="button" class="button open3d" data-open3d>3Dで見る</button>' : ''}`;
}

function renderSpecies() {
  const hour = selected();
  $('species').innerHTML = state.spot.species.map((id) => {
    const b = hour && badge(rate(hour, id));
    return `<button type="button" data-species="${id}" aria-pressed="${id === state.species}">
      ${b ? `<span class="mark ${b.cls}" aria-label="${b.label}">${b.mark}</span>` : ''}${state.all[id].name}</button>`;
  }).join('');
}

const remaining = (hours, date) => hours.filter((h) => h.date === date && h.key >= nowKey());

function bestOfDay(date, ok = () => true) {
  const best = outlook(remaining(state.hours, date).filter(ok), state.all[state.species], state.spot.seaFacing);
  return best?.r?.level > 0 ? best : null;
}

function renderVerdict() {
  const hour = selected();
  const sp = state.all[state.species];
  if (!state.loaded) {
    $('verdict').innerHTML = '<p class="when">天気と潮を調べています…</p>';
    return;
  }
  if (!hour) {
    const season = sp.months[Number(nowKey().slice(5, 7)) - 1];
    $('verdict').innerHTML = `<div><h2>${sp.name}</h2><p class="when">今月の時期: ${SEASON[season]}。天気が取得できないため、見込みは判定していません。</p></div>`;
    return;
  }
  const r = rate(hour);
  const b = badge(r);
  const best = bestOfDay(hour.date);
  const when = hour.key === nowKey() ? 'いま' : `${dayLabel(hour.date)} ${hour.hour}時`;
  const span = hour.date === nowKey().slice(0, 10) ? 'この日の残り時間' : 'この日';
  const jump = ({ h, r: x }) => `<button type="button" class="link" data-key="${h.key}">${h.hour}時ごろ（${LEVELS[x.level].mark}）</button>`;
  let tip = `${span}に、狙える時間帯はありません。`;
  if (best) {
    tip = best.h.key === hour.key ? `${span}では、いまの選択がいちばん見込みのある時間です。` : `${span}では${jump(best)}がいちばん見込みがあります。`;
    const lit = best.h.light === 'night' && bestOfDay(hour.date, (h) => h.light === 'day');
    if (lit) tip += `明るい時間なら${jump(lit)}です。`;
  }
  $('verdict').innerHTML = `
    <div class="big ${b.cls}"><span aria-hidden="true">${b.mark}</span><strong>${b.label}</strong></div>
    <div>
      <h2>${sp.name}</h2>
      <p class="when">${when}の見込み</p>
      ${r.dangers.length ? `<ul class="dangers">${r.dangers.map((d) => `<li>${d}</li>`).join('')}</ul>` : ''}
      <ul class="reasons">${r.reasons.map((x) => `<li class="${x.tone}">${x.text}</li>`).join('')}</ul>
      <p class="tip">${tip}</p>
    </div>`;
}

const W = 960;
const COL = W / 24;
const H = 150;

function renderTimeline() {
  const hour = selected();
  $('timeline').hidden = !hour;
  if (!hour) return;
  const dates = [...new Set(state.hours.map((h) => h.date))];
  $('days').innerHTML = dates.map((d) => `<button type="button" data-date="${d}" aria-pressed="${d === hour.date}">${dayLabel(d)}<small>${tideName(d)}</small></button>`).join('');

  const hours = state.hours.filter((h) => h.date === hour.date);
  const day = state.tides?.days[hour.date];
  const y = (cm) => H - 22 - (cm / 420) * (H - 50);
  const xAt = (h) => h * COL + COL / 2;
  let svg = '';
  if (day) {
    const points = day.h.map((cm, h) => `${xAt(h)},${y(cm).toFixed(1)}`);
    const label = (kind, dy) => ([t, cm]) => {
      const [hh, mm] = t.split(':').map(Number);
      const x = Math.min(W - 48, Math.max(48, xAt(hh + mm / 60)));
      return `<text x="${x}" y="${y(cm) + dy}" text-anchor="middle">${kind} ${t}・${cm}</text>`;
    };
    svg = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">
      <path class="fill" d="M${points[0]} L${points.join(' ')} L${xAt(23)},${H} L${xAt(0)},${H} Z"/>
      <polyline points="${points.join(' ')}"/>
      ${day.high.map(label('満潮', -10)).join('')}${day.low.map(label('干潮', 18)).join('')}</svg>`;
  }
  const now = nowKey();
  $('chart').innerHTML = `${svg}<div class="cols">${hours.map((h) => {
    const b = badge(rate(h));
    const text = `${h.hour}時 ${b.label} ${weatherName(h.weatherCode)} 風速${h.wind.toFixed(0)}m${h.tide == null ? '' : ` 潮位${h.tide}cm`}`;
    return `<button type="button" data-key="${h.key}" class="${h.light}${h.key < now ? ' past' : ''}" aria-pressed="${h.key === hour.key}" aria-label="${text}" title="${text}">
      <span class="mark ${b.cls}">${b.mark}</span>${weatherIcon(h.weatherCode, !h.sunUp)}<span class="wind">${h.wind.toFixed(0)}</span><span class="hour">${h.hour}${h.key === now ? '<i>いま</i>' : ''}</span></button>`;
  }).join('')}</div>`;
}

function renderConditions() {
  const h = selected();
  $('conditions').hidden = !h;
  if (!h) return;
  const value = (v, unit, digits = 0) => (v == null ? '取得できず' : `${v.toFixed(digits)}<small>${unit}</small>`);
  const moving = h.tideDelta == null ? '' : h.flow < 12 ? 'ほぼ止まっている' : h.tideDelta > 0 ? '上げ潮' : '下げ潮';
  const items = [
    ['天気', weatherName(h.weatherCode), `雨 ${h.rain.toFixed(1)}mm／時`],
    ['気温', value(h.temp, '℃', 1), `湿度 ${h.humidity ?? '—'}%`],
    ['風', value(h.wind, 'm', 1), `${compass(h.windDir)}から・最大瞬間 ${h.gust.toFixed(0)}m`, h.windDir],
    ['潮位', value(h.tide, 'cm'), `${moving}・${tideName(h.date)}`],
    ['水温', value(h.seaTemp, '℃', 1), '沖合の予測値'],
    ['波の高さ', value(h.wave, 'm', 1), '沖合の予測値'],
  ];
  $('conditions').innerHTML = `<h2>${dayLabel(h.date)} ${h.hour}時の海と空</h2><dl>${items.map(([k, v, sub, dir]) => `
    <div><dt>${k}</dt><dd>${v}${dir == null ? '' : `<svg class="arrow" viewBox="0 0 20 20" aria-hidden="true" style="transform:rotate(${dir + 180}deg)"><path d="M10 2 L15 17 L10 13.5 L5 17 Z"/></svg>`}</dd><dd class="sub">${sub}</dd></div>`).join('')}</dl>`;
}

function renderCatches() {
  $('catches').innerHTML = spotCatches(state.spot, state.species);
}

function renderCalendar() {
  const mine = Object.fromEntries(state.spot.species.map((id) => [id, caughtMonths(state.spot.id, id)]));
  const month = Number(nowKey().slice(5, 7));
  $('calendar').innerHTML = `<h2>時期ごとに釣れるもの</h2>
    <div class="scroll"><table><thead><tr><th scope="col">魚種</th>${Array.from({ length: 12 }, (_, i) => `<th scope="col" class="${i + 1 === month ? 'now' : ''}">${i + 1}月</th>`).join('')}<th scope="col">釣れる根拠</th></tr></thead>
    <tbody>${state.spot.species.map((id) => {
    const s = state.all[id];
    return `<tr class="${id === state.species ? 'current' : ''}"><th scope="row"><button type="button" class="link" data-species="${id}">${s.name}</button></th>${s.months.map((m, i) => `<td class="${i + 1 === month ? 'now' : ''}"><span class="season s${m}" role="img" aria-label="${SEASON[m]}" title="${i + 1}月: ${SEASON[m]}"></span>${mine[id].includes(i + 1) ? '<span class="hit" role="img" aria-label="記録で釣れた月"></span>' : ''}</td>`).join('')}<td class="ev">${evidence(id)}</td></tr>`;
  }).join('')}</tbody></table></div>
    <p class="legend">${[3, 2, 1].map((m) => `<span><i class="season s${m}"></i>${SEASON[m]}</span>`).join('')}${Object.values(mine).some((m) => m.length) ? '<span><i class="hit"></i>記録で釣れた月</span>' : ''}</p>
    <p class="fine">この釣り場に限った月別の記録は見つかっていないため、時期は周辺や県の情報と一般的な傾向から置いた目安です。</p>`;
}

function lureHtml(s) {
  const hour = selected();
  const tips = hour && !rate(hour).dangers.length ? lureTips(s, hour) : [];
  const when = hour && `${dayLabel(hour.date)} ${hour.hour}時`;
  const { lureNote } = state.spot;
  const terms = termsIn(s.lure.gear + s.lure.action);
  return `<h3>ルアーで狙うなら</h3>
    <p><strong>${FIT[s.lure.fit]}</strong></p>
    <p>使うもの: ${s.lure.gear}</p>
    <p>${s.lure.action}</p>
    ${terms.length ? `<details><summary>言葉の意味</summary><ul>${terms.map(([w, d]) => `<li><strong>${w}</strong>: ${d}</li>`).join('')}</ul></details>` : ''}
    ${lureNote && s.lure.fit !== 'hard' ? `<p>${state.spot.name}では: ${lureNote}</p>` : ''}
    ${tips.length ? `<p>${when}の条件なら</p><ul>${tips.map((t) => `<li>${t}</li>`).join('')}</ul>` : ''}`;
}

function renderHowto() {
  const s = state.all[state.species];
  const note = state.spot.speciesNotes?.[state.species];
  $('howto').innerHTML = `<h2>${s.name}の釣り方</h2><p><strong>${s.method}</strong>　${s.howto}</p>${note ? `<p>${state.spot.name}では: ${note.text}</p>` : ''}<p>${s.caution}</p>
    ${lureHtml(s)}
    <p class="fine">狙い目の時間: ${s.light.map((l) => LIGHT[l]).join(' → ')}　適温: ${s.temp.ideal.join('〜')}℃　時期の根拠: <a href="${s.source.url}">${s.source.text}</a></p>`;
}

function renderAbout() {
  const { spot } = state;
  const list = (items) => `<ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul>`;
  $('about').innerHTML = `<h2>行く前に</h2>${list(spot.cautions)}
    <h3>まだ確認できていないこと</h3>${list(spot.unverified)}
    <p><a href="https://www.google.com/maps/search/?api=1&query=${spot.lat},${spot.lon}">地図アプリで開く</a></p>
    <h3>参考にした情報</h3>${list(spot.references.map((r) => `<a href="${r.url}">${r.text}</a>`))}
    <p class="fine">見込みは目安で、釣果や安全を保証するものではありません。海況は約5km四方以上の粗い予測で、島の近くでは実際と異なることがあります。航海には使わないでください。<br>
    天気・海況: <a href="https://open-meteo.com/">Open-Meteo</a>　潮位: <a href="https://www.data.jma.go.jp/kaiyou/db/tide/suisan/index.php">気象庁 潮位表</a>（${spot.tideStation.name}、${spot.tideStation.note}）を加工　規則: <a href="https://www.pref.hiroshima.lg.jp/soshiki/88/1170384237453.html">広島県</a></p>`;
}

function render() {
  renderSpecies(); renderVerdict(); renderTimeline(); renderConditions(); renderCatches(); renderCalendar(); renderHowto();
}

const shortName = (id) => state.all[id].name.replace(/（.*/, '');

function renderList() {
  const today = nowKey().slice(0, 10);
  const dates = [...new Set(Object.values(state.data).flatMap(({ hours }) => hours.map((h) => h.date)))].filter((d) => d >= today);
  if (!dates.includes(state.listDate)) state.listDate = dates[0] ?? null;
  const date = state.listDate;
  const month = Number((date ?? today).slice(5, 7));
  const listed = Object.keys(state.all).filter((id) => state.spots.some((s) => s.species.includes(id)));

  $('fish-filter').innerHTML = `<option value="">すべて</option>${listed.map((id) => `<option value="${id}" ${id === state.filter ? 'selected' : ''}>${state.all[id].name}</option>`).join('')}`;
  $('list-days').innerHTML = dates.map((d) => `<button type="button" data-list-date="${d}" aria-pressed="${d === date}">${d === today ? '今日' : dayLabel(d)}<small>${tideName(d)}</small></button>`).join('');
  $('list-notice').hidden = !state.missing.length;
  $('list-notice').textContent = missingText();

  // 釣り場×獲物の1マスぶん。天気がない時は見込みを出さず、時期だけを示す
  const cell = (spot, id) => {
    const hours = state.data[spot.id]?.hours ?? [];
    const best = date && outlook(remaining(hours, date), state.all[id], spot.seaFacing);
    const href = `#/${spot.id}/${id}`;
    if (!best) {
      const m = state.all[id].months[month - 1];
      return { rank: m - 10, href, label: `${month}月は${SEASON[m]}`, html: `<span class="season s${m}"></span>` };
    }
    if (best.danger) return { rank: -20, href: `${href}/${remaining(hours, date)[0].key}`, label: '中止を推奨', html: '<span class="mark danger">!</span>', cls: 'danger', mark: '!' };
    const { mark, label } = LEVELS[best.r.level];
    const show = best.r.level > 0;
    return {
      rank: best.r.level * 100 + best.r.score, href: `${href}/${best.h.key}`, cls: `l${best.r.level}`, mark,
      label: show ? `${label}、${best.h.hour}時ごろ` : label,
      detail: show ? `${best.h.hour}時ごろ・風${best.h.wind.toFixed(0)}m・${weatherName(best.h.weatherCode)}` : best.r.reasons.find((x) => x.tone === 'bad')?.text ?? '',
      html: `<span class="mark l${best.r.level}">${mark}</span>${show ? `<small>${best.h.hour}時</small>` : ''}`,
    };
  };

  if (state.filter) {
    const rows = state.spots.filter((s) => s.species.includes(state.filter))
      .map((s) => ({ s, c: cell(s, state.filter) })).sort((a, b) => b.c.rank - a.c.rank);
    $('list').innerHTML = `<ol class="rank">${rows.map(({ s, c }) => `<li><a href="${c.href}">
      <span class="rank-mark ${c.cls ?? ''}">${c.mark ?? c.html}</span>
      <span><strong>${s.name}</strong><span class="sub">${s.area}</span><span>${c.mark ? `${c.cls === 'danger' ? c.label : LEVELS[Number(c.cls[1])].label}${c.detail ? `　${c.detail}` : ''}` : c.label}</span></span></a></li>`).join('')}</ol>`;
  } else {
    $('list').innerHTML = `<div class="scroll"><table class="matrix"><thead><tr><th scope="col">釣り場</th>${listed.map((id) => `<th scope="col"><button type="button" data-filter="${id}" aria-label="${state.all[id].name}で絞る"><span>${shortName(id)}</span></button></th>`).join('')}</tr></thead>
      <tbody>${state.spots.map((s) => `<tr><th scope="row"><a href="#/${s.id}">${s.name}</a></th>${listed.map((id) => {
    if (!s.species.includes(id)) return '<td aria-label="対象外"></td>';
    const c = cell(s, id);
    return `<td><a href="${c.href}" aria-label="${s.name} ${state.all[id].name}: ${c.label}" title="${c.label}">${c.html}</a></td>`;
  }).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  const seasonLegend = `<p class="legend">${[3, 2, 1].map((m) => `<span><i class="season s${m}"></i>${SEASON[m]}</span>`).join('')}</p><p class="fine">${month}月に釣れる時期かどうかだけを示しています。</p>`;
  if (!state.loaded) $('list').innerHTML += '<p class="when">天気と潮を調べています…</p>';
  else if (!date) $('list').innerHTML += seasonLegend;
  else $('list').innerHTML += `<p class="legend">${[...LEVELS].reverse().map((l) => `<span><b>${l.mark}</b>${l.label}</span>`).join('')}<span><b class="mark danger">!</b>中止を推奨</span></p>
    <p class="fine">その日のうちで、いちばん見込みのある時間の記号です。見込みが同じなら明るい時間を優先しています。空欄は、その釣り場の対象に入れていない魚です。</p>`;
}

function showSelectedHour() {
  const el = $('chart').querySelector('[aria-pressed="true"]');
  if (el) $('scroll').scrollLeft = el.offsetLeft - $('scroll').clientWidth / 2 + el.offsetWidth / 2;
}

const missingText = () => `${state.missing.join('・')}のデータを取得できませんでした。時間をおいて再読み込みしてください。`;

// 天気・海況を最後に全部取れた時刻と、最後に取りに行った時刻(ms)
let fetchedAt = 0;
let triedAt = 0;
let fetching = false;

/** 天気・海況・潮位を取る。again(取り直し)の時は、天気か海況が1か所でも取れなければ何も変えずに false を返す。 */
async function loadConditions(again = false) {
  // no-cache: ブラウザに残った前の答えを使わず、新しい予報を取りに行く
  const options = again ? { cache: 'no-cache', signal: AbortSignal.timeout(20e3) } : { cache: 'no-cache' };
  const ids = [...new Set(state.spots.map((s) => s.tideStation.id))];
  const [forecasts, tides] = await Promise.all([
    fetchForecasts(state.spots, options),
    Promise.all(ids.map((id) => json(`data/tides/${id}.json`, options).catch(() => null))),
  ]);
  const complete = forecasts.every((f) => f.weather && f.marine);
  if (again && !complete) return false;
  const today = nowKey().slice(0, 10);
  state.spots.forEach((spot, i) => {
    // 潮位の表は手元の固定データ。読めなかった時は前の分を使い続ける
    const tide = tides[ids.indexOf(spot.tideStation.id)] ?? state.data[spot.id]?.tides ?? null;
    state.data[spot.id] = { tides: tide, hours: buildHours(forecasts[i], tide) };
  });
  state.missing = [
    forecasts.some((f) => !f.weather) && '天気',
    forecasts.some((f) => !f.marine) && '水温と波',
    state.spots.some((s) => !state.data[s.id].tides?.days[today]) && '潮位',
  ].filter(Boolean);
  state.loaded = true;
  if (complete) fetchedAt = Date.now();
  return true;
}

// 釣果の入力中に描き直すと、入力した内容が消えてしまう。釣果の画面は予報を出さないので、次の画面移動で新しい分が出る
const redraw = () => { if ($('log-view').hidden) route(); };

/**
 * ホーム画面のアプリは裏で開いたままになりやすい。戻ってきた時、最後に取ってから30分たっていれば取り直す。
 * 開いたまま定期的には取りに行かない。取れていない物がある時は、30分を待たずに次に戻った時に試す(続けて試すのは1分おき)。
 */
async function refreshConditions() {
  const due = state.missing.length ? 0 : 30 * 60e3;
  if (!state.loaded || fetching || document.hidden || Date.now() - fetchedAt < due || Date.now() - triedAt < 60e3) return;
  fetching = true;
  triedAt = Date.now();
  try {
    if (await loadConditions(true)) { redraw(); fillConditions().catch(console.error); }
  } catch (err) {
    console.error(err); // 電波がない時などは、今の天気をそのまま出しておく
  } finally {
    fetching = false;
  }
}

/** 釣り場と魚のデータ。電波が弱い所でも記録を見たり書いたりできるよう、前回の分を端末に残しておき、読めない時に使う。 */
async function loadBasics() {
  const kept = localStorage.getItem('basics');
  try {
    const options = kept ? { signal: AbortSignal.timeout(10e3) } : undefined;
    const ids = await json('data/spots/index.json', options);
    const basics = await Promise.all([Promise.all(ids.map((id) => json(`data/spots/${id}.json`, options))), json('data/species.json', options)]);
    try { localStorage.setItem('basics', JSON.stringify(basics)); } catch (err) { console.error(err); }
    return basics;
  } catch (err) {
    if (!kept) throw err;
    console.error(err);
    return JSON.parse(kept);
  }
}

/**
 * 画面を作る途中で止まった時、白いままにせず、見えている画面にお知らせを出す。
 * 原因を突き止められるよう、エラーの文も添える。
 */
function fail(err) {
  console.error(err);
  const view = ['log', 'spot', 'list'].map((v) => $(`${v}-view`)).find((el) => !el.hidden) ?? $('list-view');
  view.hidden = false;
  view.querySelector('.oops')?.remove();
  const box = document.createElement('div');
  box.className = 'notice oops';
  box.setAttribute('role', 'alert');
  box.innerHTML = '<p>画面を表示できませんでした。下のボタンで読み込み直してください。</p><p class="actions"><button type="button" class="button main">読み込み直す</button></p><p class="fine"></p>';
  box.querySelector('.fine').textContent = `エラーの内容: ${err?.message ?? err}`;
  box.querySelector('button').addEventListener('click', () => { window.scrollTo(0, 0); location.reload(); });
  view.prepend(box);
  window.scrollTo(0, 0);
}

/** URLの # 以降で画面を切り替える。 #/ は一覧、 #/釣り場/魚/日時 は詳細。 */
function route() {
  try { showView(); } catch (err) { fail(err); }
}

function showView() {
  const [, id, ...rest] = location.hash.split('/');
  const [species, key] = rest;
  const spot = state.spots.find((s) => s.id === id);
  const view = spot ? 'spot' : id === 'log' ? 'log' : 'list';
  for (const v of ['list', 'log', 'spot']) $(`${v}-view`).hidden = v !== view;
  for (const a of document.querySelectorAll('.bar-links a')) {
    if (a.dataset.view === view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = spot ? `${spot.name} | FishingSpot` : view === 'log' ? '釣果の記録 | FishingSpot' : 'FishingSpot';
  state.spot = spot ?? null;
  if (view === 'log') { showLog(rest); return; }
  if (view === 'list') { renderList(); return; }

  const { hours = [], tides = null } = state.data[spot.id] ?? {};
  Object.assign(state, { spot, hours, tides });
  if (spot.species.includes(species)) state.species = species;
  if (!spot.species.includes(state.species)) [state.species] = spot.species;
  state.key = (hours.find((h) => h.key === key) ?? hours.find((h) => h.key >= nowKey()) ?? hours[0])?.key ?? null;
  $('notice').hidden = !state.missing.length;
  $('notice').textContent = missingText();
  renderSpot(); renderAbout(); render(); showSelectedHour();
  const chip = $('species').querySelector('[aria-pressed="true"]');
  $('species').scrollLeft = chip.offsetLeft - $('species').clientWidth / 2 + chip.offsetWidth / 2;
}

document.addEventListener('click', (e) => {
  // 一覧へ移る時は先頭から見せる(「戻る」の時はブラウザが元の位置に戻す)
  if (e.target.closest('a[href="#/"], a[href="#/log"]')) { window.scrollTo(0, 0); return; }
  const el = e.target.closest('button');
  if (!el) return;
  const { species, date, key, listDate, filter, top, open3d } = el.dataset;
  if (open3d !== undefined) { open3D(el); return; }
  if (top !== undefined) {
    // 端末で「視差効果を減らす」を選んでいる人には、動かさずに移す
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' });
    return;
  }
  if (listDate || filter) {
    const left = $('list-days').scrollLeft;
    if (listDate) state.listDate = listDate;
    if (filter) state.filter = filter;
    renderList();
    $('list-days').scrollLeft = left;
    (listDate ? $('list-days').querySelector('[aria-pressed="true"]') : $('fish-filter')).focus({ preventScroll: true });
    return;
  }
  if (!species && !date && !key) return;
  if (species) state.species = species;
  if (key) state.key = key;
  if (date) {
    const hour = selected().hour;
    const sameDay = state.hours.filter((h) => h.date === date);
    state.key = (sameDay.find((h) => h.hour === hour) ?? sameDay[0]).key;
  }
  const left = [$('species').scrollLeft, $('days').scrollLeft];
  render();
  // 共有や再読み込みで同じ画面に戻れるようにする
  history.replaceState(null, '', `#/${state.spot.id}/${state.species}${state.key ? `/${state.key}` : ''}`);
  [$('species').scrollLeft, $('days').scrollLeft] = left;
  const attr = species ? `[data-species="${species}"]` : date ? `[data-date="${date}"]` : `.cols [data-key="${key}"]`;
  document.querySelector(attr)?.focus({ preventScroll: true });
  if (date || (el.classList.contains('link') && key)) showSelectedHour();
});
/** 3D表示は重いので、押された時に初めて読み込む。 */
async function open3D(button) {
  // 選んでいる時刻から24時間先まで。予報の終わりに近い時は、24時間ぶんになるよう手前から始める
  const picked = Math.max(0, state.hours.findIndex((h) => h.key === state.key));
  const from = Math.max(0, Math.min(picked, state.hours.length - 25));
  const hours = state.hours.slice(from, from + 25);
  if (!hours.length) { button.textContent = '天気の読み込み後に使えます'; return; }
  button.disabled = true;
  button.textContent = '読み込み中…';
  const pressed = performance.now();
  try {
    const { openView } = await import('./view3d.js');
    await openView({ spot: state.spot, names: Object.fromEntries(state.spot.species.map((id) => [id, shortName(id)])), hours, start: picked - from, rate: (id, h) => rate(h, id), dayLabel, version, pressed });
    button.textContent = '3Dで見る';
  } catch (err) {
    console.error(err);
    button.textContent = '3Dを表示できませんでした';
  }
  button.disabled = false;
}

$('fish-filter').addEventListener('change', (e) => { state.filter = e.target.value; renderList(); });
window.addEventListener('hashchange', () => { route(); if (state.spot || /^#\/log\/./.test(location.hash)) window.scrollTo(0, 0); });

try {
  [state.spots, state.all] = await loadBasics();
  await initLog({
    spots: state.spots, all: state.all, minuteNow,
    tides: (spotId) => state.data[spotId]?.tides ?? null,
    refresh: () => { if (state.spot) renderCatches(); else if (!$('log-view').hidden) refreshLog(); },
  });
  bindLog();
  route();
  await loadConditions();
  redraw();
  fillConditions().catch(console.error);
  document.addEventListener('visibilitychange', refreshConditions);
  window.addEventListener('pageshow', refreshConditions);
} catch (err) {
  fail(err);
}
