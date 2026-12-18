// 天気・海況・潮位を集め、1時間ごとの条件にまとめる。時刻はすべて日本時間の文字列 "YYYY-MM-DDTHH:00"。
const HOUR = 3600e3;
const toMs = (key) => Date.parse(`${key}:00+09:00`);
const toKey = (ms) => new Date(ms + 9 * HOUR).toISOString().slice(0, 16);

/** 日本時間の今を分まで "YYYY-MM-DDTHH:MM" で返す。 */
export const minuteNow = () => toKey(Date.now());
export const nowKey = () => `${toKey(Date.now()).slice(0, 13)}:00`;

async function getJson(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

const HOURLY = 'temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m';

/** 過ぎた日時の条件を1時間ぶん返す。天気が取れなければ null。 */
export async function fetchPast({ lat, lon }, key, tides) {
  const date = key.slice(0, 10);
  // 予報の取得先は約3か月前まで。それより前は過去データの取得先を使う
  const old = Date.now() - toMs(key) > 80 * 24 * HOUR;
  const base = old ? 'https://archive-api.open-meteo.com/v1/archive' : 'https://api.open-meteo.com/v1/forecast';
  const common = `latitude=${lat}&longitude=${lon}&timezone=Asia%2FTokyo&start_date=${date}&end_date=${date}`;
  const [weather, marine] = await Promise.allSettled([
    getJson(`${base}?${common}&wind_speed_unit=ms&daily=sunrise,sunset&hourly=${HOURLY}`),
    getJson(`https://marine-api.open-meteo.com/v1/marine?${common}&hourly=sea_surface_temperature,wave_height`),
  ]);
  if (weather.status !== 'fulfilled') return null;
  return buildHours({ weather: weather.value, marine: marine.value ?? null }, tides).find((h) => h.key === key) ?? null;
}

/** 全釣り場の予報をまとめて取得し、渡した順の配列で返す。 */
/** options は fetch にそのまま渡す(取り直しの時の待ち時間の上限など)。 */
export async function fetchForecasts(spots, options) {
  const list = (k) => spots.map((s) => s[k]).join(',');
  const common = `latitude=${list('lat')}&longitude=${list('lon')}&timezone=Asia%2FTokyo&forecast_days=7`;
  const [weather, marine] = await Promise.allSettled([
    getJson(`https://api.open-meteo.com/v1/forecast?${common}&wind_speed_unit=ms&daily=sunrise,sunset&hourly=${HOURLY}`, options),
    getJson(`https://marine-api.open-meteo.com/v1/marine?${common}&hourly=sea_surface_temperature,wave_height`, options),
  ]);
  // 1地点だけの時は配列でなく単体で返ってくる
  const at = (result, i) => (result.status === 'fulfilled' ? [].concat(result.value)[i] : null) ?? null;
  return spots.map((_, i) => ({ weather: at(weather, i), marine: at(marine, i) }));
}

export function tideAt(tides, key) {
  return tides?.days[key.slice(0, 10)]?.h[Number(key.slice(11, 13))] ?? null;
}

/** 前後1時間の潮位差から求めた、1時間あたりの変化(cm)。正なら上げ潮。 */
export function tideFlow(tides, key) {
  const before = tideAt(tides, toKey(toMs(key) - HOUR));
  const after = tideAt(tides, toKey(toMs(key) + HOUR));
  return before == null || after == null ? null : (after - before) / 2;
}

export function lightAt(key, sunrise, sunset) {
  const t = toMs(key);
  const rise = toMs(sunrise);
  const set = toMs(sunset);
  if (Math.abs(t - rise) <= HOUR || Math.abs(t - set) <= HOUR) return 'twilight';
  return t > rise && t < set ? 'day' : 'night';
}

/** 正午の月と太陽の黄経差から月齢を求め、潮回りに当てはめる。 */
export function tideName(date) {
  const d = Date.parse(`${date}T12:00:00+09:00`) / (24 * HOUR) - 10957.5; // 2000-01-01 12:00 UTC からの日数
  const sin = (deg) => Math.sin((deg * Math.PI) / 180);
  const D = 297.85 + 12.19074912 * d; // 平均離角
  const M = 357.529 + 0.98560028 * d; // 太陽の平均近点角
  const m = 134.963 + 13.06499295 * d; // 月の平均近点角
  const elongation = D + 6.289 * sin(m) - 2.1 * sin(M) + 1.274 * sin(2 * D - m) + 0.658 * sin(2 * D);
  const half = Math.floor(((((elongation % 360) + 360) % 360) / 360) * 29.530588) % 15;
  if (half <= 2 || half === 14) return '大潮';
  if (half <= 6 || half >= 12) return '中潮';
  if (half <= 9) return '小潮';
  return half === 10 ? '長潮' : '若潮';
}

export function buildHours({ weather, marine }, tides) {
  if (!weather) return [];
  const h = weather.hourly;
  const sea = new Map((marine?.hourly.time ?? []).map((t, i) => [t, i]));
  return h.time.flatMap((key, i) => {
    if (h.wind_speed_10m[i] == null || h.weather_code[i] == null) return [];
    const d = weather.daily.time.indexOf(key.slice(0, 10));
    const s = sea.get(key);
    const flow = tideFlow(tides, key);
    return [{
      key,
      date: key.slice(0, 10),
      hour: Number(key.slice(11, 13)),
      month: Number(key.slice(5, 7)),
      light: lightAt(key, weather.daily.sunrise[d], weather.daily.sunset[d]),
      sunUp: key >= weather.daily.sunrise[d] && key < weather.daily.sunset[d],
      temp: h.temperature_2m[i],
      humidity: h.relative_humidity_2m[i],
      rain: h.precipitation[i] ?? 0,
      weatherCode: h.weather_code[i],
      wind: h.wind_speed_10m[i],
      windDir: h.wind_direction_10m[i] ?? 0,
      gust: h.wind_gusts_10m[i] ?? 0,
      seaTemp: marine?.hourly.sea_surface_temperature[s] ?? null,
      wave: marine?.hourly.wave_height[s] ?? null,
      tide: tideAt(tides, key),
      tideDelta: flow,
      flow: flow == null ? null : Math.abs(flow),
    }];
  });
}

// 天気アイコンの部品。色は style.css の .wx で付ける
const CLOUD = '<path class="cloud" d="M7 18.5a4 4 0 0 1-.4-8 5.6 5.6 0 0 1 10.7-1.1A4.6 4.6 0 0 1 17.2 18.5z"/>';
const HIGH = `<g transform="translate(0 -3.5)">${CLOUD}</g>`;
const SUN = '<circle class="sun" cx="12" cy="12" r="4.6"/><path class="ray" d="M12 1.8v3M12 19.2v3M1.8 12h3M19.2 12h3M4.8 4.8l2.1 2.1M17.1 17.1l2.1 2.1M4.8 19.2l2.1-2.1M17.1 6.9l2.1-2.1"/>';
const MOON = '<path class="moon" d="M19.8 14.6A8.4 8.4 0 0 1 9.4 4.2a8.4 8.4 0 1 0 10.4 10.4z"/>';
const behind = (body) => `<g transform="translate(8.5 -.5) scale(.62)">${body}</g><g transform="translate(-.5 3.6) scale(.9)">${CLOUD}</g>`;

/** 天気のアイコン。晴れ間がある時は、夜なら月にする。 */
export function weatherIcon(code, night) {
  const clear = night ? MOON : SUN;
  const body = code <= 1 ? clear
    : code === 2 ? behind(clear)
    : code === 3 ? CLOUD
    : code <= 48 ? '<path class="fog" d="M4 7h16M2.5 12h16M6 17h15"/>'
    : code <= 67 || (code >= 80 && code <= 82) ? `${HIGH}<path class="rain" d="M8 18l-1.3 3.6M12.6 18l-1.3 3.6M17.2 18l-1.3 3.6"/>`
    : code <= 86 ? `${HIGH}<path class="snow" d="M7 19.6h.01M12 21.6h.01M17 19.6h.01"/>`
    : `${HIGH}<path class="bolt" d="M13.4 12.5l-4.6 5.9h3l-1.2 4.4 5-6.2h-3.1z"/>`;
  return `<svg class="wx" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
}

export function weatherName(code) {
  if (code === 0) return '快晴';
  if (code === 1) return '晴れ';
  if (code === 2) return '晴れ時々曇り';
  if (code === 3) return '曇り';
  if (code <= 48) return '霧';
  if (code <= 57) return '霧雨';
  if (code <= 67) return '雨';
  if (code <= 77) return '雪';
  if (code <= 82) return 'にわか雨';
  if (code <= 86) return 'にわか雪';
  return '雷雨';
}
