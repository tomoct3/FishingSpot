// 釣れる見込みの判定。点数は内部だけで使い、画面には段階と理由を出す。
export const LEVELS = [
  { mark: '×', label: '見込み薄' },
  { mark: '△', label: '厳しめ' },
  { mark: '○', label: '狙える' },
  { mark: '◎', label: '好機' },
];

const COMPASS = ['北', '北北東', '北東', '東北東', '東', '東南東', '南東', '南南東', '南', '南南西', '南西', '西南西', '西', '西北西', '北西', '北北西'];
export const compass = (deg) => COMPASS[Math.round(deg / 22.5) % 16];

/** 中止すべき条件。魚の見込みより優先する。 */
export function dangers(c) {
  const out = [];
  if (c.weatherCode >= 95) out.push('雷の予報です。竿は電気を通しやすく危険です');
  if (c.wind >= 10) out.push(`風速${c.wind.toFixed(0)}mの強風です`);
  else if (c.gust >= 15) out.push(`最大瞬間風速${c.gust.toFixed(0)}mの突風の予報です`);
  if (c.wave >= 1.5) out.push(`波の高さ${c.wave.toFixed(1)}mの予報です`);
  if (c.rain >= 10) out.push(`1時間に${c.rain.toFixed(0)}mmの強い雨の予報です`);
  return out;
}

/**
 * 渡した時間帯の中で、いちばん見込みのある時間を選ぶ。
 * 同じ段階なら夜を後回しにする。全部の時間が危険なら { danger: true }、時間がなければ null。
 */
export function outlook(hours, species, seaFacing) {
  if (!hours.length) return null;
  const safe = hours.map((h) => ({ h, r: judge(species, seaFacing, h) })).filter(({ r }) => !r.dangers.length);
  if (!safe.length) return { danger: true };
  const night = ({ h }) => Number(h.light === 'night');
  return safe.sort((a, b) => b.r.level - a.r.level || night(a) - night(b) || b.r.score - a.r.score)[0];
}

/**
 * c: { month(1-12), light, weatherCode, wind(m/s), windDir, gust, rain, wave, seaTemp, flow(cm/h) }
 * 波・水温・潮位が取れない時は null。風と天気は必須。
 */
export function judge(species, seaFacing, c) {
  const reasons = [];
  const add = (tone, text) => reasons.push({ tone, text });
  let cap = 3;
  let score = 0;

  const season = species.months[c.month - 1];
  if (season === 0) { cap = 0; add('bad', `${c.month}月は時期外れです`); }
  else if (season === 1) { cap = 1; score += 1; add('bad', `${c.month}月は釣れる時期の端です`); }
  else if (season === 2) { cap = 2; score += 2; add('good', `${c.month}月は釣れる時期です`); }
  else { score += 3; add('good', `${c.month}月は最盛期です`); }

  const { min, ideal, max } = species.temp;
  if (c.seaTemp == null) add('neutral', '水温が取得できず、判定に含めていません');
  else {
    const t = `水温${c.seaTemp.toFixed(1)}℃`;
    if (c.seaTemp < min || c.seaTemp > max) { cap = Math.min(cap, 1); score -= 2; add('bad', `${t}は${c.seaTemp < min ? '低' : '高'}すぎます`); }
    else if (c.seaTemp >= ideal[0] && c.seaTemp <= ideal[1]) { score += 1; add('good', `${t}は適温です`); }
    else add('neutral', `${t}は適温から少し外れています`);
  }

  const lightName = { day: '日中', twilight: '朝夕の薄暗い時間', night: '夜' }[c.light];
  if (c.light === species.light[0]) { score += 1; add('good', `${lightName}は一番の狙い目です`); }
  else if (species.light.includes(c.light)) add('neutral', `${lightName}でも狙えます`);
  else { cap = Math.min(cap, 1); score -= 1; add('bad', `${lightName}は釣れにくい時間帯です`); }

  if (c.flow == null) add('neutral', '潮位データがなく、判定に含めていません');
  else if (c.flow >= 30) { score += 1; add('good', '潮がよく動いています'); }
  else if (c.flow < 12) { score -= 1; add('bad', '潮がほぼ止まっています'); }
  else add('neutral', '潮の動きはゆるやかです');

  const onshore = Math.cos(((c.windDir - seaFacing) * Math.PI) / 180) > 0.5;
  const w = `${compass(c.windDir)}の風${c.wind.toFixed(1)}m`;
  if (c.wind >= 7) { cap = Math.min(cap, 1); score -= 2; add('bad', `${w}。仕掛けを扱いにくい強さです`); }
  else if (c.wind >= 4 && onshore) { score -= 1; add('bad', `${w}。海からの向かい風で投げにくいです`); }
  else if (c.wind >= 4) add('neutral', `${w}。やや風があります`);
  else add('good', `${w}。釣りやすい弱さです`);

  const raw = score >= 5 ? 3 : score >= 3 ? 2 : score >= 1 ? 1 : 0;
  return { level: Math.min(raw, cap), score, reasons, dangers: dangers(c) };
}
