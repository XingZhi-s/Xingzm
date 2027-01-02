// 依赖：02-core.js, 03-data.js
// 进站动画 / 进站声明（纯本地，数据只存 IndexedDB）
import { $, dbGet, dbPut } from './02-core.js';

// 进站声明已确认状态：键升级到 v2，旧版的「已阅读」记录不再生效，
// 下次打开会重新弹出一次进站声明（重新确认后按新键记录）。
const NOTICE_KEY = 'entry_agreed_v2';
const AGREEMENT_WORD = '我已阅读';

const delay = (ms) => new Promise(r => setTimeout(r, ms));

/* ============ 本地数据 ============ */
async function getNoticeAgreed() {
  try {
    const r = await dbGet('meta', NOTICE_KEY);
    return !!(r && r.agreed);
  } catch (e) { return false; }
}
async function saveNoticeAgreed() {
  await dbPut('meta', { k: NOTICE_KEY, agreed: true, at: Date.now() });
}

/* ============ 进站动画：真实就绪驱动 ============
   进度条在初始化期间平滑推进到 92% 左右等待；数据与首屏真正就绪后才补满并过渡，
   不会再出现「动画播完还要再等页面」的空档。 */
const ENTRY_READY_TIMEOUT = 15000;
function setEntryProgress(n, subText) {
  const fill = $('entry-progress-fill');
  const pct = $('entry-percent');
  const sub = $('entry-sub');
  const v = Math.max(0, Math.min(100, Math.round(n)));
  if (fill) fill.style.width = v + '%';
  if (pct) pct.textContent = v + '%';
  if (sub && subText) sub.textContent = subText;
}
function animateProgressWhileWaiting(isReady) {
  return new Promise(resolve => {
    const start = performance.now();
    let last = -1;
    const tick = () => {
      const elapsed = performance.now() - start;
      let value;
      if (!isReady()) {
        // 前 1.4 秒快速到 72%，之后缓慢逼近 92%，等待真正就绪
        if (elapsed < 1400) value = (1 - Math.pow(1 - elapsed / 1400, 3)) * 72;
        else value = Math.min(92, 72 + ((elapsed - 1400) / 9000) * 20);
      } else {
        value = 100;
      }
      if (value !== last) {
        last = value;
        const sub = value < 40 ? '正在开启星门' : value < 78 ? '正在校准星轨' : value < 100 ? '正在准备本地数据' : '即将抵达';
        setEntryProgress(value, sub);
      }
      if (value >= 100) { setTimeout(resolve, 260); return; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
// 就绪后把进度条从当前位置补到 100%，保证过渡顺滑且不跳变
function animateProgressToFull() {
  return new Promise(resolve => {
    const fill = $('entry-progress-fill');
    const pct = $('entry-percent');
    const startWidth = fill ? (parseFloat(fill.style.width) || 0) : 0;
    const start = performance.now();
    const tick = (t) => {
      const p = Math.min(1, (t - start) / 320);
      const eased = 1 - Math.pow(1 - p, 3);
      const value = startWidth + (100 - startWidth) * eased;
      setEntryProgress(value, value >= 100 ? '即将抵达' : '正在准备本地数据');
      if (p < 1) requestAnimationFrame(tick);
      else setTimeout(resolve, 140);
    };
    requestAnimationFrame(tick);
  });
}

function hideEntryMain() {
  const main = $('entry-main');
  if (!main || main.classList.contains('hide')) return;
  main.classList.add('entry-fade-out');
  setTimeout(() => main.classList.add('hide'), 260);
}

function showPanel(id) {
  const panel = $(id);
  if (!panel) return null;
  panel.classList.remove('hide', 'entry-panel-out');
  requestAnimationFrame(() => panel.classList.add('entry-panel-in'));
  return panel;
}

/* ============ 进站声明 ============ */
function showStatement() {
  return new Promise(resolve => {
    const input = $('entry-agree-input');
    const btn = $('entry-agree-btn');
    const err = $('entry-agree-error');
    input.value = '';
    btn.disabled = true;
    err.textContent = '';
    hideEntryMain();
    setTimeout(() => {
      showPanel('entry-statement-panel');
      setTimeout(() => input.focus(), 120);
    }, 280);

    const check = () => {
      btn.disabled = input.value.trim() !== AGREEMENT_WORD;
      err.textContent = '';
    };
    const submit = () => {
      if (btn.disabled || input.value.trim() !== AGREEMENT_WORD) return;
      btn.disabled = true;
      saveNoticeAgreed().then(() => {
        const panel = $('entry-statement-panel');
        panel.classList.add('entry-panel-out');
        setTimeout(() => {
          panel.classList.add('hide');
          resolve();
        }, 260);
      }).catch(() => {
        btn.disabled = false;
        err.textContent = '保存失败，请重试';
      });
    };
    input.oninput = check;
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !btn.disabled) { e.preventDefault(); submit(); }
    };
    btn.onclick = submit;
  });
}

/* ============ 进站总流程 ============ */
// readyPromise：由 08-main 传入，表示 IndexedDB、主题、联系人、首屏渲染等全部完成
export async function bootEntry(readyPromise) {
  const screen = $('entry-screen');
  if (!screen) return;
  requestAnimationFrame(() => screen.classList.add('entry-active'));
  await delay(120);
  let ready = false;
  const readyTask = Promise.resolve(readyPromise)
    .catch(() => {})
    .then(() => { ready = true; });
  const timeoutTask = delay(ENTRY_READY_TIMEOUT).then(() => { ready = true; });
  // 进度条等待真实就绪；同时用超时兜底，避免异常时永远停在进站层
  await Promise.all([
    animateProgressWhileWaiting(() => ready),
    Promise.race([readyTask, timeoutTask])
  ]);
  await animateProgressToFull();
  // 初始化失败时进站层已被强制移除，不再弹声明
  if (!screen.isConnected) return;
  if (!await getNoticeAgreed()) await showStatement();
  screen.classList.add('entry-leave');
  await delay(560);
  screen.remove();
}

// 初始化异常时的兜底：直接收起进站层，避免用户卡在遮罩里
export function forceHideEntryScreen() {
  const screen = $('entry-screen');
  if (!screen) return;
  screen.classList.add('entry-leave');
  setTimeout(() => screen.remove(), 560);
}
