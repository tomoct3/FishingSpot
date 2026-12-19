// 公開中の版が新しくなっていたら、下の固定バーの上に「更新する」を出す。
// ホーム画面のアプリは、戻ってきても前の画面の続きが出るだけで読み込み直されないため。
const box = document.getElementById('update');
const current = new URL(import.meta.url).search;
let found = false;
let last = 0;

// 釣果の入力中に押すと入力が消えるので、その間は隠しておく
const show = () => { box.hidden = !found || /^#\/log\/(new|edit)/.test(location.hash); };

async function check() {
  if (found || document.hidden || Date.now() - last < 60e3) return;
  last = Date.now();
  try {
    // reload: 一時保存を使わずに取りに行き、次に開く時のための一時保存も新しくする
    const res = await fetch(location.pathname + location.search, { cache: 'reload' });
    const latest = res.ok && (await res.text()).match(/src="src\/app\.js(\?v=\w+)"/)?.[1];
    found = Boolean(latest) && latest !== current;
    show();
  } catch { last = 0; } // 電波がない時は、次に戻ってきた時に確かめる
}

// 下まで動かした位置のまま読み直すと、iPhone のホーム画面アプリでは中身が出ず白いままになることがあった。先頭に戻してから読み直す
box.querySelector('button').addEventListener('click', () => { window.scrollTo(0, 0); location.reload(); });
window.addEventListener('hashchange', show);
window.addEventListener('pageshow', check);
window.addEventListener('online', check);
document.addEventListener('visibilitychange', check);
check();
