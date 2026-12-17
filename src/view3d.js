// 3D表示の画面(時刻のつまみ、魚の一覧、閉じる)。中身の描画は scene.js。
import { minuteNow } from './conditions.js';
import { LEVELS } from './judge.js';
import { startScene, summary } from './scene.js';

const $ = (id) => document.getElementById(id);
let close = null;
const warning = (dangers) => `中止を推奨: ${dangers.join('、')}`;

export async function openView({ spot, names, hours, start, rate, title, version, pressed }) {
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
  const setPlaying = (on) => { playing = on; play.textContent = on ? '止める' : '時間を進める'; play.setAttribute('aria-pressed', on); };
  const show = (at, jump) => {
    range.value = at;
    range.setAttribute('aria-valuetext', `${hours[Math.floor(at)].hour}時`);
    scene.setTime(at, jump);
    const h = hours[Math.floor(at)];
    $('v3-time').textContent = `${title} ${h.hour}:${String(Math.floor((at % 1) * 60)).padStart(2, '0')}`;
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
  // 目盛りは6時間ごとと最後の時刻。今日なら現在の時刻に「いま」の印も付ける
  const [today, clock] = minuteNow().split('T');
  const [hh, mm] = clock.split(':').map(Number);
  const nowAt = hours[0].date === today ? hours.findIndex((h) => h.hour === hh) + mm / 60 : -1;
  const mark = (at, text, name = '') => `<span class="${name}" style="--at:${Math.min(1, at / (hours.length - 1))}">${text}</span>`;
  $('v3-scale').innerHTML = hours.map((h, i) => (h.hour % 6 === 0 || i === hours.length - 1 ? mark(i, `${h.hour}時`) : '')).join('') + (nowAt >= 0 ? mark(nowAt, 'いま', 'now') : '');
  // この日に出る警告を全部重ねて置き、今の時刻のものだけ見せる。枠の高さは一番長い警告に合い、時刻を変えても動かない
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
    const next = Number(range.value) + dt * 0.8;
    // つまみの刻みで丸められて進まなくなるのを防ぐため、細かい値のまま持つ
    range.step = 'any';
    if (next >= hours.length - 1) { show(hours.length - 1); setPlaying(false); } else show(next);
  };
  const took = ((performance.now() - pressed) / 1000).toFixed(1);
  const timer = setInterval(() => { $('v3-load').textContent = `読み込み${took}秒・毎秒${scene.stats.fps}コマ　`; }, 1000);
  stop.signal.addEventListener('abort', () => clearInterval(timer));
}
