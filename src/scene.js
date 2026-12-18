// 釣り場の3D表示。ボタンを押した時だけ読み込む。地形と魚の形は scripts/build-3d.py(Blender)で作り、ここでは動かす。
// 座標は x=東、y=標高(m)、z=南。原点は釣り場。
import {
  BackSide, BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, Fog, GLTFLoader, Group, HemisphereLight,
  IcosahedronGeometry, InstancedMesh, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, MeshLambertMaterial, Object3D,
  OrbitControls, PerspectiveCamera, PlaneGeometry, Scene, ShaderMaterial, SphereGeometry, Vector2, Vector3, WebGLRenderer,
} from '../vendor/three.js';
import { compass } from './judge.js';
import { weatherName } from './conditions.js';

const RAD = Math.PI / 180;
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };

/** 太陽の高さと方位(北から時計回り)。単位は度。ms は世界時のミリ秒。 */
export function sunAt(ms, lat, lon) {
  const d = ms / 864e5 - 10957.5;
  const g = (357.529 + 0.98560028 * d) * RAD;
  const L = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const e = 23.439 * RAD;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  return horizon(d, ra, dec, lat, lon);
}

/** 月の高さと方位。主な揺れだけを入れた計算で、誤差は1度ほど。 */
export function moonAt(ms, lat, lon) {
  const d = ms / 864e5 - 10957.5;
  const D = (297.85 + 12.19074912 * d) * RAD;
  const M = (357.529 + 0.98560028 * d) * RAD;
  const m = (134.963 + 13.06499295 * d) * RAD;
  const F = (93.272 + 13.22935024 * d) * RAD;
  const l = (218.316 + 13.17639648 * d + 6.289 * Math.sin(m) + 1.274 * Math.sin(2 * D - m) + 0.658 * Math.sin(2 * D) - 0.186 * Math.sin(M)) * RAD;
  const b = (5.128 * Math.sin(F) + 0.281 * Math.sin(m + F) + 0.278 * Math.sin(m - F) + 0.173 * Math.sin(2 * D - F)) * RAD;
  const e = 23.439 * RAD;
  const dec = Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l));
  const ra = Math.atan2(Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(l));
  const { alt, az } = horizon(d, ra, dec, lat, lon);
  return { alt: alt - 0.95 * Math.cos(alt * RAD), az }; // 月は近いので、地球の中心から見るより低く見える
}

/** 空の座標(赤経・赤緯)を、その場所から見た高さと方位に直す。 */
function horizon(d, ra, dec, lat, lon) {
  const ha = (280.46062 + 360.98564737 * d + lon) * RAD - ra;
  const alt = Math.asin(Math.sin(lat * RAD) * Math.sin(dec) + Math.cos(lat * RAD) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(lat * RAD) - Math.sin(lat * RAD) * Math.cos(ha));
  return { alt: alt / RAD, az: ((az / RAD) + 360) % 360 };
}

// 太陽の高さごとの色: [高さ, 空の上, 空の下, 海, 光の色, 光の強さ, 全体の明るさ]
const SKY = [
  [-14, '#0b1430', '#1d2c50', '#12303f', '#9db8ff', 0.7, 0.75],
  [-5, '#26386b', '#a8647a', '#24485a', '#b9b4ff', 0.6, 0.95],
  [1, '#4f74b0', '#ffab73', '#3a6a78', '#ffb27a', 1.7, 1.2],
  [9, '#4f94d4', '#ffe2b8', '#2f7f90', '#ffe0b0', 2.6, 1.6],
  [26, '#3187d8', '#cfeaf6', '#1f8799', '#fff6e4', 3, 1.9],
].map(([a, top, low, sea, light, power, amb]) => ({ a, top: new Color(top), low: new Color(low), sea: new Color(sea), light: new Color(light), power, amb }));

const cloudiness = (code) => (code >= 45 ? 1 : [0, 0.2, 0.5, 0.95][code] ?? 0.6);

// 魚を見せる大きさ(m)。実物よりずっと大きい。居場所は釣り場のデータの model.homes にあり、どちらも見やすさで決めている
const SIZES = { mebaru: 6, kasago: 6.4, chinu: 7.6, aji: 5.4, aoriika: 6.6, kouika: 6.4, kisu: 5.4, karei: 6.4, ako: 7.4, tachiuo: 8 };

const WAVES = [[34, 0.5, 0], [19, 0.3, 0.6], [12, 0.2, -0.8]]; // 波長(m)、割合、向きのずれ
const waveGLSL = WAVES.map(([len, part], i) => `h += ${part.toFixed(2)} * sin(dot(p, uWave[${i}]) * ${(2 * Math.PI / len).toFixed(4)} - uTime * ${Math.sqrt(9.8 * 2 * Math.PI / len).toFixed(4)});`).join('\n');

function makeSea() {
  const geo = new PlaneGeometry(2, 2, 150, 150).rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) { // 手前ほど細かく
    for (const set of ['X', 'Z']) { const v = pos[`get${set}`](i); pos[`set${set}`](i, Math.sign(v) * (60 * Math.abs(v) + 640 * Math.abs(v) ** 3.2)); }
  }
  const mat = new ShaderMaterial({
    transparent: true,
    uniforms: { uTime: { value: 0 }, uAmp: { value: 0.2 }, uWave: { value: WAVES.map(() => new Vector2(1, 0)) }, uSea: { value: new Color() }, uLow: { value: new Color() }, uLight: { value: new Color() }, uSun: { value: new Vector3(0, 1, 0) }, uChop: { value: 0 }, uBright: { value: 1 }, uDay: { value: 1 }, uMoon: { value: new Vector3(0, 1, 0) }, uMoonLit: { value: 0 } },
    vertexShader: `uniform float uTime, uAmp; uniform vec2 uWave[3]; varying vec3 vPos; varying float vH;
      void main() { vec2 p = position.xz; float h = 0.; ${waveGLSL}
        h *= 1. - smoothstep(150., 420., length(p)); vH = h; vPos = vec3(p.x, position.y + h * uAmp, p.y);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(vPos, 1.); }`,
    fragmentShader: `uniform vec3 uSea, uLow, uLight, uSun, uMoon; uniform vec2 uWave[3]; uniform float uMoonLit, uTime, uChop, uBright, uDay, uAmp; varying vec3 vPos; varying float vH;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
        return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x), mix(hash(i + vec2(0., 1.)), hash(i + 1.), f.x), f.y); }
      // 白波: 波の高い所にだけ出る、風を横切る向きの細い筋。遠くでは線がちらつかないよう幅を広げて薄くする
      float foam() {
        vec2 p = vec2(dot(vPos.xz, uWave[0]) - uTime * 1.5, dot(vPos.xz, vec2(-uWave[0].y, uWave[0].x)));
        float n = noise(p * vec2(.55, .13)) + .25 * noise(p * vec2(1.3, .5));
        float w = max(.035, fwidth(n));
        return (1. - smoothstep(w * .5, w * 1.5, abs(n - .62))) * min(1., .05 / w) * smoothstep(.3, .65, noise(p * vec2(.12, .3) + 40.)) * smoothstep(.35, .7, vH);
      }
      void main() {
        vec3 n = normalize(cross(dFdx(vPos), dFdy(vPos))); if (n.y < 0.) n = -n;
        n = normalize(vec3(n.x * 1.8, n.y, n.z * 1.8));
        vec3 eye = normalize(cameraPosition - vPos);
        float fresnel = pow(1. - max(dot(n, eye), 0.), 3.);
        float glint = pow(max(dot(reflect(-uSun, n), eye), 0.), 60.);
        vec3 c = uSea * (.72 + .5 * max(dot(n, uSun), 0.)) + uSea * vH * .22;
        c = mix(c, uLow, clamp(fresnel * .5, 0., .55)) + uLight * glint * .55 * uBright
          + vec3(.8, .87, 1.) * pow(max(dot(reflect(-uMoon, n), eye), 0.), 60.) * .6 * uMoonLit;
        c = mix(c, vec3(.93, .97, .98) * mix(.4, 1., uDay), foam() * uChop);
        c = mix(c, uLow, smoothstep(130., 520., length(vPos.xz)));
        gl_FragColor = vec4(c, mix(.84, 1., smoothstep(60., 160., length(vPos.xz))));
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}

function makeSky() {
  const mat = new ShaderMaterial({
    side: BackSide, depthWrite: false,
    uniforms: { uTop: { value: new Color() }, uLow: { value: new Color() }, uSun: { value: new Vector3() }, uLight: { value: new Color() }, uStars: { value: 0 }, uDisc: { value: 1 }, uGlow: { value: 1 }, uMoon: { value: new Vector3(0, -1, 0) }, uMoonLit: { value: 1 } },
    vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `uniform vec3 uTop, uLow, uSun, uLight; uniform vec3 uMoon; uniform float uStars, uDisc, uGlow, uMoonLit; varying vec3 vDir;
      float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
      void main() { vec3 d = normalize(vDir);
        vec3 c = mix(uLow, uTop, pow(clamp(d.y * 1.6, 0., 1.), .6));
        float s = max(dot(d, uSun), 0.);
        float above = smoothstep(-.004, .004, d.y); // 太陽と月は、水平線より下の部分を隠す
        c += uLight * (smoothstep(.9988, .9993, s) * above + pow(s, 60.) * .22 * uGlow) * uDisc;
        // 月。太陽の方向から照らされた球として描くので、満ち欠けと傾きがその日の形になる
        vec3 side = normalize(cross(vec3(0., 1., 0.), uMoon));
        vec2 p = vec2(dot(d, side), dot(d, cross(uMoon, side))) / .035;
        float r = length(p), front = step(0., dot(d, uMoon)) * above, disc = (1. - smoothstep(.94, 1., r)) * front;
        vec3 n = p.x * side + p.y * cross(uMoon, side) - sqrt(max(0., 1. - r * r)) * uMoon;
        float shine = smoothstep(-.05, .15, dot(n, uSun));
        float marks = .2 * (smoothstep(.5, .1, length(p - vec2(-.3, .35))) + smoothstep(.4, .1, length(p - vec2(.3, .3))) + smoothstep(.45, .1, length(p - vec2(-.45, -.2))));
        c += vec3(.75, .82, 1.) * exp(-max(r - 1., 0.) * 1.1) * .16 * uMoonLit * uStars * front;
        c = mix(c, vec3(1., .97, .86) * (1. - marks), disc * shine * uDisc * mix(.5, 1., uStars));
        vec3 q = d * 300., g = floor(q); float lit = hash(g);
        c += step(.982, lit) * smoothstep(.5, .15, length(q - g - .5)) * (.35 + .65 * fract(lit * 7919.)) * uStars * (1. - disc) * smoothstep(.03, .12, d.y);
        gl_FragColor = vec4(c, 1.);
        #include <colorspace_fragment>
      }`,
  });
  const sky = new Mesh(new SphereGeometry(900, 24, 16), mat);
  sky.renderOrder = -1;
  return sky;
}

/**
 * 3D表示を始める。止める時は返り値の dispose() を呼ぶ。
 * spot: 釣り場、hours: 1時間ごとの条件、rate(id, hour): 判定、labels: 魚の名札を置く要素
 */
export async function startScene({ canvas, labels, spot, names, hours, rate, version, calm }) {
  const loader = new GLTFLoader();
  const [place, fishes] = await Promise.all([loader.loadAsync(`models/${spot.id}.glb${version}`), loader.loadAsync(`models/fish.glb${version}`)]);

  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new Scene();
  scene.fog = new Fog(0xffffff, 130, 520); // 地形データの端を遠くのかすみに溶け込ませる
  const camera = new PerspectiveCamera(48, 1, 1, 2200);
  // 指の操作は rig に受け、camera はそれを写す。水平近くまで下げた後もさらに動かすと、その場で空を見上げる
  // 見上げは指の動きの範囲を広く取り、始めはゆっくり、上ほど速く傾ける(少しのドラッグで空ばかりにならないように)
  const LOWEST = 86 * RAD, LIFT = 90 * RAD, TILT = 62 * RAD;
  const lookUp = (over) => TILT * (over / LIFT) ** 2;
  const rig = new PerspectiveCamera(48, 1, 1, 2200);
  const controls = new OrbitControls(rig, canvas);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.08, minDistance: 14, maxDistance: 230, maxPolarAngle: LOWEST + LIFT, enablePan: false });
  // 横の回転も、ひと続きのドラッグの始めは半分の速さで回し、60度ぶん動かすまでに元の速さへ戻す
  let swept = 0;
  controls.addEventListener('start', () => { swept = 0; });
  const turn = controls._rotateLeft.bind(controls);
  const EASE = 60 * RAD;
  const eased = (x) => (x < EASE ? 0.5 * x + (0.25 * x * x) / EASE : x - 0.25 * EASE); // 速さ 0.5→1 を積み上げた角度
  controls._rotateLeft = (angle) => {
    const from = swept;
    swept += Math.abs(angle);
    turn(Math.sign(angle) * (eased(swept) - eased(from)));
  };

  const sky = makeSky();
  const sea = makeSea();
  const ambient = new HemisphereLight(0xffffff, 0x556655, 1.5);
  const sun = new DirectionalLight(0xffffff, 2);
  const moonlight = new DirectionalLight('#b9ccff', 0);
  scene.add(sky, sea, ambient, sun, moonlight, place.scene);
  const paint = new MeshLambertMaterial({ vertexColors: true, flatShading: true });
  for (const root of [place.scene, fishes.scene]) root.traverse((o) => { if (o.isMesh) o.material = paint; });
  const afloat = place.scene.getObjectByName('afloat');
  const angler = place.scene.getObjectByName('angler');
  const home = angler.position.clone();
  angler.rotation.y = -spot.seaFacing * RAD;

  // 風: 吹き流しの旗と、海の上を流れる線
  const pole = new Group();
  pole.position.set(home.x + spot.model.flag[0], home.y, home.z + spot.model.flag[1]);
  const mast = new Mesh(new SphereGeometry(1, 6, 4), new MeshLambertMaterial({ color: '#dfe3e2' }));
  mast.scale.set(0.07, 3.4, 0.07); mast.position.y = 3.2;
  const flagGeo = new PlaneGeometry(3.4, 1.1, 10, 1).translate(1.7, 0, 0);
  const flag = new Mesh(flagGeo, new MeshLambertMaterial({ color: '#ff6b3d', side: DoubleSide }));
  flag.position.y = 5.9;
  pole.add(mast, flag);
  const streaks = new InstancedMesh(new PlaneGeometry(1, 0.07), new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.5, side: DoubleSide, depthWrite: false }), 46);
  streaks.frustumCulled = false;
  const gusts = Array.from({ length: streaks.count }, () => ({ a: Math.random() * 130 - 65, b: Math.random() * 110 - 55, y: 2 + Math.random() ** 1.6 * 16, v: 0.7 + Math.random() * 0.6 }));
  scene.add(pole, streaks);

  // 雲と雨
  const clouds = new InstancedMesh(new IcosahedronGeometry(1, 1), new MeshLambertMaterial({ flatShading: true, transparent: true, opacity: 0.94 }), 70);
  clouds.frustumCulled = false;
  const puffs = Array.from({ length: 14 }, (_, i) => ({ x: Math.random() * 900 - 450, z: Math.random() * 900 - 450, y: 115 + Math.random() * 50, s: 14 + Math.random() * 16, order: (i + 0.5) / 14, parts: Array.from({ length: 5 }, (__, k) => [(k - 2) * 0.85, Math.random() * 0.5, Math.random() - 0.5, 0.65 + Math.random() * 0.5]) }));
  const drops = new Float32Array(700 * 6);
  const rainSeeds = Array.from({ length: 700 }, () => [Math.random() * 120 - 60, Math.random() * 50, Math.random() * 120 - 60]);
  const rainGeo = new BufferGeometry();
  rainGeo.setAttribute('position', new BufferAttribute(drops, 3));
  const rain = new LineSegments(rainGeo, new LineBasicMaterial({ color: '#dbe9f2', transparent: true, opacity: 0.45 }));
  rain.frustumCulled = false;
  scene.add(clouds, rain);

  // 水しぶき
  const spray = new InstancedMesh(new IcosahedronGeometry(0.34, 0), new MeshBasicMaterial({ color: '#f4fbff' }), 160);
  spray.frustumCulled = false;
  const bits = Array.from({ length: spray.count }, () => ({ life: 0, p: new Vector3(), v: new Vector3() }));
  let nextBit = 0;
  const splash = (x, y, z, n, power) => {
    for (let i = 0; i < n; i++) {
      const b = bits[nextBit++ % bits.length];
      const a = Math.random() * 2 * Math.PI;
      b.life = 1; b.p.set(x + Math.cos(a) * 0.6, y, z + Math.sin(a) * 0.6);
      b.v.set(Math.cos(a) * power * Math.random(), power * (1 + Math.random()), Math.sin(a) * power * Math.random());
    }
  };
  scene.add(spray);

  // 魚。1種類につき3匹まで用意し、見込みに合わせて動かす
  const shoals = spot.species.map((id, i) => {
    const model = fishes.scene.getObjectByName(id);
    const [x, z] = spot.model.homes[id];
    const size = SIZES[id];
    const label = document.createElement('span');
    label.className = 'fish-label';
    labels.append(label);
    const group = Array.from({ length: 3 }, (_, k) => {
      const o = new Object3D();
      if (model) { const m = model.clone(); m.position.set(0, 0, 0); o.add(m); }
      o.rotation.order = 'YXZ';
      o.scale.setScalar(size * (k ? 0.72 : 1));
      scene.add(o);
      return { o, k, seed: i * 1.37 + k * 0.9, wet: true };
    });
    return { id, x, z, size, group, label, level: 0, show: 0 };
  });

  const now = { tide: 0, wind: 0, dir: new Vector2(0, 1), amp: 0.2, cloud: 0, rain: 0, code: 0 };
  let at = 0;
  let current = null;
  const level = (cm) => (cm == null ? 0 : cm / 100 + spot.tideStation.datum);

  function setTime(index, jump = false) {
    at = clamp(index, 0, hours.length - 1);
    const h = hours[Math.floor(at)];
    if (h !== current) {
      current = h;
      for (const s of shoals) {
        const r = rate(s.id, h);
        s.level = r.dangers.length ? 0 : r.level;
        s.label.textContent = `${names[s.id]} ${'×△○◎'[s.level]}`;
        s.label.dataset.level = s.level;
      }
      angler.visible = !rate(spot.species[0], h).dangers.length;
    }
    if (jump) ease(1);
  }

  function ease(k) {
    const i = Math.floor(at);
    const [a, b] = [hours[i], hours[Math.min(i + 1, hours.length - 1)]];
    const f = at - i;
    const to = (key) => mix(a[key] ?? 0, b[key] ?? a[key] ?? 0, f);
    now.tide = mix(now.tide, a.tide == null ? 0 : mix(level(a.tide), level(b.tide ?? a.tide), f), k);
    now.wind = mix(now.wind, to('wind'), k);
    now.amp = mix(now.amp, clamp(0.1 + to('wave') * 0.45 + to('wind') * 0.025, 0.1, 1.5), k);
    now.cloud = mix(now.cloud, mix(cloudiness(a.weatherCode), cloudiness(b.weatherCode), f), k);
    now.rain = mix(now.rain, a.weatherCode >= 51 ? clamp(0.15 + to('rain') / 6) : 0, k);
    now.code = a.weatherCode;
    // 風向は「吹いてくる方角」なので、流れる向きは逆になる
    now.dir.lerp(new Vector2(-Math.sin(a.windDir * RAD), Math.cos(a.windDir * RAD)), k);
    if (now.dir.lengthSq() < 0.01) now.dir.set(0.1, 0.1);
  }

  const wind = new Vector2();
  const waveAt = (x, z, t) => WAVES.reduce((h, [len, part], i) => {
    const d = sea.material.uniforms.uWave.value[i];
    return h + part * Math.sin(((x * d.x + z * d.y) * 2 * Math.PI) / len - t * Math.sqrt((9.8 * 2 * Math.PI) / len));
  }, 0) * now.amp + now.tide;

  const sunDir = new Vector3();
  const moonDir = new Vector3();
  const aim = (to, alt, az) => to.set(Math.sin(az * RAD) * Math.cos(alt * RAD), Math.sin(alt * RAD), -Math.cos(az * RAD) * Math.cos(alt * RAD));
  // 太陽と月は実物より大きく描くので、水平線の近くでは少し低く置き、沈みきる時刻を実際に合わせる
  const seen = (alt) => alt - 1.6 * smooth(12, 0, alt);
  const fillAz = Math.atan2(spot.model.camera[0], -spot.model.camera[2]) / RAD + 60;
  const tmp = new Color();
  function paintSky(t) {
    const base = Date.parse(`${hours[Math.floor(at)].key}:00+09:00`) + (at % 1) * 36e5;
    const { alt, az } = sunAt(base, spot.lat, spot.lon);
    let i = SKY.findIndex((s) => s.a > alt);
    i = i < 0 ? SKY.length - 1 : Math.max(i, 1);
    const [a, b] = [SKY[i - 1], SKY[i]];
    const f = clamp((alt - a.a) / (b.a - a.a));
    // 地形を照らす光。日が沈んだ後は、真っ暗にならないよう見る側の斜め上から弱い光を当てる。向きが変わる瞬間は光を絞る
    const night = alt < -3;
    const turn = smooth(0, 1.5, Math.abs(alt + 3));
    const [la, lz] = night ? [42, fillAz] : [Math.max(alt, 4), az];
    aim(sunDir, la, lz);
    const moon = moonAt(base, spot.lat, spot.lon);
    aim(moonDir, seen(moon.alt), moon.az);
    const bright = mix(a.amb, b.amb, f) / 1.9;
    const grey = now.cloud * 0.75;
    const overcast = new Color().setRGB(0.46, 0.53, 0.58).multiplyScalar(bright * bright);
    const u = sky.material.uniforms;
    u.uTop.value.lerpColors(a.top, b.top, f).lerp(overcast, grey);
    u.uLow.value.lerpColors(a.low, b.low, f).lerp(tmp.copy(overcast).multiplyScalar(1.35), grey);
    scene.fog.color.copy(u.uLow.value);
    u.uLight.value.lerpColors(a.light, b.light, f);
    aim(u.uSun.value, seen(alt), az);
    u.uGlow.value = smooth(-9, -1, alt);
    u.uMoon.value.copy(moonDir);
    // 月明かりの強さ。満月で1、新月で0
    const lit = (1 - u.uSun.value.dot(moonDir)) / 2;
    u.uMoonLit.value = lit * smooth(-2.5, 1.5, seen(moon.alt)); // 月のまわりのぼんやりした光
    const moonshine = lit * smooth(-1, 6, moon.alt) * smooth(-3, -9, alt) * (1 - now.cloud * 0.9);
    u.uStars.value = smooth(-4, -12, alt) * (1 - now.cloud);
    u.uDisc.value = 1 - now.cloud * 0.95;
    const w = sea.material.uniforms;
    w.uSea.value.lerpColors(a.sea, b.sea, f).lerp(tmp.copy(overcast).multiplyScalar(0.45), grey * 0.4);
    w.uLow.value.copy(u.uLow.value);
    w.uLight.value.copy(u.uLight.value);
    w.uSun.value.copy(sunDir);
    w.uBright.value = bright * (1 - now.cloud * 0.7) * smooth(-3, 0, alt);
    w.uMoon.value.copy(moonDir);
    w.uMoonLit.value = moonshine;
    w.uDay.value = smooth(-8, 8, alt);
    w.uChop.value = smooth(4, 9, now.wind);
    w.uAmp.value = now.amp;
    w.uTime.value = t;
    const flash = now.code >= 95 && !calm && Math.sin(t * 1.7) + Math.sin(t * 4.3) > 1.86 ? 4 : 0;
    sun.position.copy(sunDir).multiplyScalar(100);
    sun.color.copy(u.uLight.value);
    sun.intensity = mix(a.power, b.power, f) * (1 - now.cloud * 0.6) * turn + flash;
    moonlight.position.copy(moonDir).multiplyScalar(100);
    moonlight.intensity = moonshine * 0.9;
    ambient.intensity = mix(a.amb, b.amb, f) * (1 + now.cloud * 0.15) + flash;
    ambient.color.lerpColors(a.low, b.low, f).lerp(tmp.setRGB(1, 1, 1), 0.65);
    clouds.material.color.copy(u.uLow.value).lerp(tmp.setRGB(1, 1, 1), 0.55 * bright).multiplyScalar(mix(1, 0.75, now.cloud));
  }

  const dummy = new Object3D();
  const hide = () => { dummy.scale.setScalar(0); };
  function moveAir(t, dt) {
    wind.copy(now.dir).normalize();
    const yaw = Math.atan2(-wind.y, wind.x);
    sea.material.uniforms.uWave.value.forEach((v, i) => { const c = Math.cos(WAVES[i][2]); const s = Math.sin(WAVES[i][2]); v.set(wind.x * c - wind.y * s, wind.x * s + wind.y * c); });
    // 旗は弱い風では垂れ、強いほど水平になびく
    flag.rotation.set(0, yaw, -mix(1.35, 0.05, smooth(0.5, 7, now.wind)));
    const p = flagGeo.attributes.position;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i); p.setZ(i, Math.sin(x * 2.2 - t * (3 + now.wind)) * 0.16 * x * smooth(0.5, 4, now.wind)); }
    p.needsUpdate = true; flagGeo.computeVertexNormals();

    streaks.visible = now.wind > 0.8;
    streaks.material.opacity = clamp(0.1 + now.wind * 0.05, 0, 0.6);
    gusts.forEach((g, i) => {
      g.a += dt * now.wind * 2 * g.v; if (g.a > 65) g.a -= 130;
      if (i / gusts.length > clamp(now.wind / 9, 0.2)) hide();
      else {
        dummy.position.set(wind.x * g.a - wind.y * g.b, now.tide + g.y, wind.y * g.a + wind.x * g.b);
        dummy.rotation.set(0, yaw, 0); dummy.scale.set(1 + now.wind * 0.7, 1, 1);
      }
      dummy.updateMatrix(); streaks.setMatrixAt(i, dummy.matrix);
    });
    streaks.instanceMatrix.needsUpdate = true;

    puffs.forEach((c, i) => {
      c.x += wind.x * dt * now.wind; c.z += wind.y * dt * now.wind;
      for (const a of ['x', 'z']) if (Math.abs(c[a]) > 450) c[a] = -Math.sign(c[a]) * 449;
      const s = c.s * smooth(c.order - 0.1, c.order + 0.1, now.cloud + 0.02);
      c.parts.forEach(([x, y, z, r], k) => {
        dummy.position.set(c.x + x * s, c.y + y * s, c.z + z * s); dummy.rotation.set(0, 0, 0); dummy.scale.set(r * s, r * s * 0.55, r * s);
        dummy.updateMatrix(); clouds.setMatrixAt(i * 5 + k, dummy.matrix);
      });
    });
    clouds.instanceMatrix.needsUpdate = true;

    rain.visible = now.rain > 0.02;
    if (rain.visible) {
      const n = Math.floor(rainSeeds.length * now.rain);
      rainGeo.setDrawRange(0, n * 2);
      for (let i = 0; i < n; i++) {
        const s = rainSeeds[i];
        s[1] -= dt * 34; if (s[1] < 0) s[1] += 50;
        const [x, y, z] = [s[0] - wind.x * now.wind * s[1] * 0.04, s[1] + now.tide, s[2] - wind.y * now.wind * s[1] * 0.04];
        drops.set([x, y, z, x - wind.x * now.wind * 0.06, y + 1.5, z - wind.y * now.wind * 0.06], i * 6);
      }
      rainGeo.attributes.position.needsUpdate = true;
    }
  }

  const head = new Vector3();
  const limit = new Vector3();
  function moveFish(t, dt) {
    for (const s of shoals) {
      s.show = mix(s.show, s.level, clamp(dt * 3));
      const count = s.level === 3 ? 3 : 1;
      head.set(s.x, now.tide + 1, s.z);
      s.group.forEach((f) => {
        const { o, k, seed } = f;
        o.visible = s.level > 0 && k < count;
        if (!o.visible) return;
        const x0 = s.x + [0, 3.4, -3][k];
        const z0 = s.z + [0, 2.2, 2.8][k];
        const facing = Math.atan2(-(camera.position.z - z0), camera.position.x - x0);
        if (s.level === 3 && !calm) { // 好機: 波から飛び上がる
          const T = 3.6;
          const run = (((t + seed * 1.9) % T) + T) % T / 1.35;
          const yaw = seed * 1.3 + Math.floor((t + seed * 1.9) / T) * 2.1;
          const q = run < 1 ? run : 0;
          const reach = (q - 0.5) * 8;
          const [x, z] = [x0 + Math.cos(yaw) * reach, z0 - Math.sin(yaw) * reach];
          const surf = waveAt(x, z, t);
          const y = run < 1 ? surf - 1.6 + 4 * q * (1 - q) * 7.4 : surf - 3;
          o.position.set(x, y, z);
          o.rotation.set(Math.sin(t * 14) * 0.12, yaw, run < 1 ? Math.atan2((1 - 2 * q) * 4 * 7.4, 8) * 0.9 : 0);
          const wet = y < surf;
          if (wet !== f.wet) splash(x, surf, z, 16, 3.6);
          f.wet = wet;
          if (k === 0) head.set(x, Math.max(y, surf) + 1, z);
        } else if (s.level >= 2) { // 狙える: 顔を出してこちらを見る
          const surf = waveAt(x0, z0, t);
          const dip = calm ? 0 : smooth(0.72, 0.95, Math.sin(t * 0.55 + seed * 2)) * 3;
          o.position.set(x0, surf + s.size * 0.1 + Math.sin(t * 1.6 + seed) * 0.22 - dip, z0);
          o.rotation.set(Math.sin(t * 1.1 + seed) * 0.12, facing + Math.sin(t * 0.7 + seed) * 0.35, 0.95 + Math.sin(t * 1.3 + seed) * 0.08);
          if (k === 0) head.set(x0, o.position.y + s.size * 0.45, z0);
        } else { // 厳しめ: 水面のすぐ下をうろうろする
          const a = t * 0.35 + seed * 3;
          const [x, z] = [x0 + Math.cos(a) * 2.6, z0 + Math.sin(a) * 2.6];
          o.position.set(x, waveAt(x, z, t) - s.size * 0.17, z);
          o.rotation.set(0, -a - Math.PI / 2 + Math.sin(t * 5 + seed) * 0.12, 0);
          if (k === 0) head.set(x, now.tide + 0.8, z);
        }
      });
      limit.copy(head).project(camera);
      const on = s.level > 0 && limit.z < 1 && Math.abs(limit.x) < 0.98 && Math.abs(limit.y) < 0.98;
      s.label.hidden = !on;
      if (on) s.label.style.transform = `translate(${((limit.x + 1) / 2) * width}px, ${((1 - limit.y) / 2) * height}px) translate(-50%, -110%)`;
    }
    bits.forEach((b, i) => {
      if (b.life > 0) {
        b.life -= dt * 1.1; b.v.y -= dt * 11; b.p.addScaledVector(b.v, dt);
        dummy.position.copy(b.p); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(Math.max(b.life, 0));
      } else hide();
      dummy.updateMatrix(); spray.setMatrixAt(i, dummy.matrix);
    });
    spray.instanceMatrix.needsUpdate = true;
  }

  let width = 1;
  let height = 1;
  function resize() {
    width = canvas.clientWidth || 1; height = canvas.clientHeight || 1;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  const watcher = new ResizeObserver(resize);
  watcher.observe(canvas);
  resize();
  // 縦長の画面では横が狭くなるので、少し離れて見る
  const far = camera.aspect < 0.6 ? 1.4 : camera.aspect < 0.9 ? 1.2 : 1;
  const [cx, cy, cz] = spot.model.camera; // 見る先からの距離
  controls.target.set(...spot.model.target);
  rig.position.set(cx * far, cy * far, cz * far).add(controls.target);
  setTime(0, true);

  let last = null;
  let clock = 0;
  let frames = 0;
  let mark = performance.now();
  const stats = { fps: 0, triangles: 0 };
  let onTick = null;
  renderer.setAnimationLoop((ms) => {
    const dt = Math.min((ms - (last ?? ms)) / 1000, 0.1);
    last = ms;
    onTick?.(dt);
    clock += dt * (calm ? 0.35 : 1);
    ease(clamp(dt * 4));
    paintSky(clock);
    moveAir(clock, dt * (calm ? 0.35 : 1));
    sea.position.y = now.tide;
    controls.update();
    const over = Math.max(0, controls.getPolarAngle() - LOWEST);
    camera.position.copy(rig.position);
    if (over) camera.position.sub(controls.target).setFromSphericalCoords(controls.getDistance(), LOWEST, controls.getAzimuthalAngle()).add(controls.target);
    camera.lookAt(controls.target);
    camera.rotateX(lookUp(over));
    sky.position.copy(camera.position);
    moveFish(clock, dt);
    if (afloat) { afloat.position.y = now.tide + Math.sin(clock * 1.3) * now.amp * 0.15; }
    renderer.render(scene, camera);
    frames += 1;
    if (ms - mark > 1000) { stats.fps = Math.round((frames * 1000) / (ms - mark)); stats.triangles = renderer.info.render.triangles; frames = 0; mark = ms; }
  });

  return {
    setTime,
    stats,
    set onTick(fn) { onTick = fn; },
    dispose() {
      renderer.setAnimationLoop(null);
      watcher.disconnect();
      controls.dispose();
      scene.traverse((o) => { o.geometry?.dispose(); if (o.material) [o.material].flat().forEach((m) => m.dispose()); });
      renderer.dispose();
      renderer.forceContextLoss();
      labels.replaceChildren();
    },
  };
}

/**
 * 時刻の下に出す2行。[見出し, 数字, 数字の枠の幅(em), 後ろに続く言葉] の並び。幅は「-10℃」「-12cm」「18.5m」が収まる広さ。
 * 長さの変わる言葉(天気と風向き)は行の最後に置き、時刻を動かしてもほかの文字がずれないようにする。
 */
export const summary = (h) => {
  const num = (v, digits, unit) => `${v == null ? '－' : v.toFixed(digits)}${unit}`;
  return [
    [['気温', num(h.temp, 0, '℃'), 3.5, weatherName(h.weatherCode)]],
    [['潮位', num(h.tide, 0, 'cm'), 4.3], ['波', num(h.wave, 1, 'm'), 3.3], ['風', num(h.wind, 1, 'm'), 3.9, `${compass(h.windDir)}から`]],
  ];
};
