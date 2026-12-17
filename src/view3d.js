// 3D表示の画面(時刻のつまみ、魚の一覧、閉じる)。中身の描画は scene.js。
import { minuteNow } from './conditions.js';
import { LEVELS } from './judge.js';
import { startScene, summary, sunAt } from './scene.js';

const $ = (id) => document.getElementById(id);
let close = null;
const ICON = { play: '<path d="M7 4.5v15l12.5-7.5z"/>', stop: '<path d="M6 5h4.2v14H6zM13.8 5H18v14h-4.2z"/>' };

/** 目盛り。両端の時刻と、その間の6時間ごと。両端に近い物は文字が重なるので省く。日をまたいだ最初の目盛りには「翌」を付ける。 */
export function scale(hours) {
  const end = hours.length - 1;
  const marks = hours.map((h, i) => ({ i, h })).filter(({ i, h }) => i === 0 || i === end || (h.hour % 6 === 0 && i >= 4 && end - i >= 4));
  const next = marks.find(({ h }) => h.date !== hours[0].date);
  const span = (at, text, name = '') => `<span class="${name}" style="--at:${end ? at / end : 0}">${text}</span>`;
  const now = minuteNow();
  const nowAt = hours.findIndex((h) => h.key.slice(0, 13) === now.slice(0, 13));
  return marks.map((m) => span(m.i, `${m === next ? '翌' : ''}${m.h.hour}時`)).join('') + (nowAt >= 0 ? span(Math.min(end, nowAt + Number(now.slice(14, 16)) / 60), 'いま', 'now') : '');
}
/** 時間を進める速さ(1秒あたりの時間)。日の出・日の入りの前後はゆっくりにする。 */
export function pace(key, at, spot) {
  const { alt } = sunAt(Date.parse(`${key}:00+09:00`) + (at % 1) * 36e5, spot.lat, spot.lon);
  return 0.25 + 0.55 * Math.min(1, Math.max(0, Math.abs(alt) - 4) / 6);
}
const warning = (dangers) => `中止を推奨: ${dangers.join('、')}`;

export async function openView({ spot, names, hours, start, rate, dayLabel, version, pressed }) {
  close?.();
  const dialog = $('view3d');
  const range = $('v3-range');
  const play = dialog.querySelector('[data-v3="play"]');
  dialog.showModal();
  document.documentElement.classList.add('locked');
  let scene = null;
  let playing = false;
  let shown = -1;
  const stop = new AbortController();
  close = () => {
    close = null;
    stop.abort();
    scene?.dispose();
    // 使い終えた描画面は再利用できないので、新しい物に替える
    $('v3-canvas').replaceWith($('v3-canvas').cloneNode());
    document.documentElement.classList.remove('locked');
    if (dialog.open) dialog.close();
  };
  const setPlaying = (on) => { playing = on; play.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">${on ? ICON.stop : ICON.play}</svg>`; play.setAttribute('aria-label', on ? '止める' : '時間を進める'); };
  const show = (at, jump) => {
    range.value = at;
    range.setAttribute('aria-valuetext', `${dayLabel(hours[Math.floor(at)].date)} ${hours[Math.floor(at)].hour}時`);
    scene.setTime(at, jump);
    const h = hours[Math.floor(at)];
    $('v3-time').textContent = `${dayLabel(h.date)} ${h.hour}:${String(Math.floor((at % 1) * 60)).padStart(2, '0')}`;
    if (shown === Math.floor(at)) return;
    shown = Math.floor(at);
    const { dangers } = rate(spot.species[0], h);
    $('v3-info').innerHTML = summary(h).map((row) => `<p>${row.map(([label, value, em, word]) => `<span><i>${label}</i><b style="width:${em}em">${value}</b>${word ?? ''}</span>`).join('')}</p>`).join('');
    for (const el of $('v3-danger').children) el.classList.toggle('on', dangers.length > 0 && el.textContent === warning(dangers));
    $('v3-fish').innerHTML = spot.species.map((id) => { const r = rate(id, h); return `<span data-level="${dangers.length ? 0 : r.level}"><b>${dangers.length ? '!' : LEVELS[r.level].mark}</b>${names[id]}</span>`; }).join('');
  };
  const on = (target, type, fn) => target.addEventListener(type, fn, { signal: stop.signal });
  on(dialog, 'close', () => close?.());
  on(dialog.querySelector('[data-v3="close"]'), 'click', () => close?.());
  on(play, 'click', () => setPlaying(!playing));
  on(range, 'input', () => { setPlaying(false); if (scene) show(Number(range.value)); });
  range.max = hours.length - 1;
  $('v3-scale').innerHTML = scale(hours);
  // この24時間に出る警告を全部重ねて置き、今の時刻のものだけ見せる。枠の高さは一番長い警告に合い、時刻を変えても動かない
  const warnings = new Set(hours.map((h) => rate(spot.species[0], h).dangers).filter((d) => d.length).map(warning));
  $('v3-danger').innerHTML = [...(warnings.size ? warnings : ['中止を推奨'])].map((s) => `<span>${s}</span>`).join('');
  setPlaying(false);
  $('v3-load').textContent = '読み込み中… ';
  try {
    const made = await startScene({ canvas: $('v3-canvas'), labels: $('v3-labels'), spot, names, hours, rate, version, calm: matchMedia('(prefers-reduced-motion: reduce)').matches });
    if (stop.signal.aborted) { made.dispose(); return; }
    scene = made;
  } catch (err) { close?.(); throw err; }
  show(start, true);
  scene.onTick = (dt) => {
    if (!playing) return;
    // 終わりまで進んだ後にもう一度押した時は、最初から
    const at = Number(range.value) >= hours.length - 1 ? 0 : Number(range.value);
    const next = at + dt * pace(hours[Math.floor(at)].key, at, spot);
    // つまみの刻みで丸められて進まなくなるのを防ぐため、細かい値のまま持つ
    range.step = 'any';
    if (next >= hours.length - 1) { show(hours.length - 1); setPlaying(false); } else show(next);
  };
  const took = ((performance.now() - pressed) / 1000).toFixed(1);
  const timer = setInterval(() => { $('v3-load').textContent = `読み込み${took}秒・毎秒${scene.stats.fps}コマ　`; }, 1000);
  stop.signal.addEventListener('abort', () => clearInterval(timer));
}
