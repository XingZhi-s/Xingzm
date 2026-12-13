// 新手引导：可跳过、可不再提示；完成后可在「我的」重新观看
// 依赖：02-core.js / 03-data.js / 19-daily.js（通过 window 调用页面入口）
import { $, dbGet, dbPut, toast } from './02-core.js';
import { openPage } from './03-data.js';

const GUIDE_KEY = 'guide_state_v1';
const STEPS = [
  {
    page: 'page-home',
    target: ['#page-home .home-header-card'],
    title: '首页大卡片',
    text: '这里是首页大卡片：点上方图片可以更换背景，点头像可以换头像和名字，头像下方的空白处可以直接写下今天的心情。'
  },
  {
    page: 'page-home',
    target: ['#page-home .home-row-two'],
    title: '贴纸与待办',
    text: '左边的小方块点一下可以换成喜欢的图片；右侧待办条点一下就能新增待办，最右边的箭头可以管理全部待办。'
  },
  {
    page: 'page-home',
    target: ['#page-home .home-swiper-page.page-1 .home-apps-grid .app-cell'],
    title: '第一页应用',
    text: '第一页固定放置四个入口：占卜、灵感随记、美化和公告。点图标即可打开对应功能。'
  },
  {
    page: 'page-home',
    target: ['#page-home .home-swiper-page.page-2 .home-apps-grid .app-cell'],
    title: '第二页应用',
    text: '在应用区域左右滑动可以切到第二页，这里有日常、阅读、音乐和经期记录的入口。'
  },
  {
    page: 'page-home',
    target: ['.bottom-nav', '.sidebar-bottom-nav'],
    title: '底部导航',
    text: '底部导航用于在联系人、写信、我的和设置之间切换；再次点击已经高亮的导航项会回到手机桌面。'
  },
  {
    page: 'page-daily',
    target: ['#page-daily .daily-composer'],
    title: '日常社区',
    text: '在日常页写下自己的动态，所有联系人都会看到；联系人也会发布他们的日常，慢慢组成一个只属于你的社区信息流。'
  },
  {
    page: 'page-daily',
    target: ['#page-daily .daily-head-actions'],
    title: '主页与总设置',
    text: '右上角是你的主页入口和日常功能总设置：主页可以装扮封面、头像和简介，总设置里可以调整互动可见性与主页装饰。'
  },
  {
    page: 'page-daily-profile',
    target: ['#daily-profile-cover'],
    title: '我的主页',
    text: '我的主页会使用你在「我的」里设置的头像；封面可以上传图片，也可以从主题色装饰里选一种，下面还能编辑简介。'
  },
  {
    page: 'page-me',
    target: ['#daily-settings-row'],
    title: '日常功能总设置',
    text: '「我的」里的这一项是日常功能总设置：在这里切换公开可见 / 互不可见，控制联系人主页是否自动更换装饰，也可以立即换一批。'
  }
];

let _index = 0;
let _steps = STEPS;
let _layer = null;
let _spot = null;
let _card = null;
let _masks = null;
let _visible = false;
let _seq = 0;
let _raf = 0;

function raf2() {
  return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
}
function isVisible(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  const st = getComputedStyle(el);
  return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
}
function findTarget(step) {
  for (const sel of step.target) {
    const el = document.querySelector(sel);
    if (isVisible(el)) return el;
  }
  return null;
}
function ensureLayer() {
  if (_layer) return;
  _layer = document.createElement('div');
  _layer.id = 'guide-layer';
  _layer.className = 'guide-layer hide';
  _layer.innerHTML = `<div class="guide-mask" id="guide-mask-top"></div>
    <div class="guide-mask" id="guide-mask-left"></div>
    <div class="guide-mask" id="guide-mask-right"></div>
    <div class="guide-mask" id="guide-mask-bottom"></div>
    <div class="guide-spot hide" id="guide-spot"></div>
    <div class="guide-card" id="guide-card" role="dialog" aria-modal="true">
      <div class="guide-step" id="guide-step"></div>
      <div class="guide-title" id="guide-title"></div>
      <div class="guide-text" id="guide-text"></div>
      <div class="guide-dots" id="guide-dots"></div>
      <div class="guide-actions">
        <button class="guide-link" id="guide-skip" type="button">跳过</button>
        <button class="guide-link" id="guide-never" type="button">不再提示</button>
        <span class="grow"></span>
        <button class="btn btn-outline guide-prev" id="guide-prev" type="button">上一步</button>
        <button class="btn guide-next" id="guide-next" type="button">下一步</button>
      </div>
    </div>`;
  document.body.appendChild(_layer);
  _spot = $('guide-spot');
  _card = $('guide-card');
  _masks = {
    top: $('guide-mask-top'),
    left: $('guide-mask-left'),
    right: $('guide-mask-right'),
    bottom: $('guide-mask-bottom')
  };
  $('guide-skip').addEventListener('click', skipGuide);
  $('guide-never').addEventListener('click', neverGuide);
  $('guide-prev').addEventListener('click', () => { if (_index > 0) { _index--; renderStep(); } });
  $('guide-next').addEventListener('click', () => {
    if (_index >= _steps.length - 1) finishGuide();
    else { _index++; renderStep(); }
  });
  window.addEventListener('resize', scheduleViewportSync);
  window.addEventListener('scroll', scheduleViewportSync, true);
}
function scheduleViewportSync() {
  if (!_visible || _raf) return;
  _raf = requestAnimationFrame(() => {
    _raf = 0;
    if (!_visible) return;
    const step = _steps[_index];
    if (!step) return;
    const target = findTarget(step);
    const rect = target ? target.getBoundingClientRect() : null;
    updateGeometry(rect);
    placeCard(rect);
  });
}
async function showPageForStep(step) {
  if (step.page === 'page-daily') {
    if (typeof window.openDailyPage === 'function') await window.openDailyPage();
    else openPage('page-daily');
  } else if (step.page === 'page-daily-profile') {
    if (typeof window.openDailyProfile === 'function') await window.openDailyProfile('me');
    else openPage('page-daily-profile');
  } else {
    openPage(step.page);
  }
  await raf2();
}
async function waitForTarget(step, timeout = 1000) {
  const t0 = performance.now();
  for (;;) {
    const el = findTarget(step);
    if (el) return el;
    if (performance.now() - t0 > timeout) return null;
    await new Promise(r => requestAnimationFrame(r));
  }
}
function placeCard(targetRect) {
  if (!_card) return;
  const vw = window.innerWidth, vh = window.innerHeight;
  const cardW = Math.min(380, vw - 32);
  _card.style.width = cardW + 'px';
  _card.style.left = Math.max(16, (vw - cardW) / 2) + 'px';
  _card.style.top = 'auto';
  _card.style.bottom = 'auto';
  if (!targetRect) {
    _card.style.top = Math.max(16, (vh - 280) / 2) + 'px';
    return;
  }
  const spaceBelow = vh - targetRect.bottom;
  const spaceAbove = targetRect.top;
  if (spaceBelow > 240 || spaceBelow >= spaceAbove) {
    _card.style.top = Math.min(vh - 220, targetRect.bottom + 14) + 'px';
  } else {
    _card.style.top = Math.max(16, targetRect.top - 14 - 230) + 'px';
  }
}
function setMask(el, x, y, w, h) {
  if (!el) return;
  if (w <= 0 || h <= 0) { el.style.display = 'none'; return; }
  el.style.display = 'block';
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  el.style.width = w + 'px';
  el.style.height = h + 'px';
}
// 用四块遮罩围出高亮区域，避免超大 box-shadow 带来的重绘卡顿
function updateGeometry(rect) {
  const vw = window.innerWidth, vh = window.innerHeight;
  if (!rect) {
    setMask(_masks.top, 0, 0, vw, vh);
    setMask(_masks.left, 0, 0, 0, 0);
    setMask(_masks.right, 0, 0, 0, 0);
    setMask(_masks.bottom, 0, 0, 0, 0);
    if (_spot) _spot.classList.add('hide');
    return;
  }
  const pad = 6;
  let x1 = Math.max(0, Math.min(vw, rect.left - pad));
  let y1 = Math.max(0, Math.min(vh, rect.top - pad));
  let x2 = Math.max(0, Math.min(vw, rect.right + pad));
  let y2 = Math.max(0, Math.min(vh, rect.bottom + pad));
  if (x2 < x1) x2 = x1;
  if (y2 < y1) y2 = y1;
  setMask(_masks.top, 0, 0, vw, y1);
  setMask(_masks.left, 0, y1, x1, y2 - y1);
  setMask(_masks.right, x2, y1, vw - x2, y2 - y1);
  setMask(_masks.bottom, 0, y2, vw, vh - y2);
  _spot.classList.remove('hide');
  _spot.style.left = x1 + 'px';
  _spot.style.top = y1 + 'px';
  _spot.style.width = Math.max(0, x2 - x1) + 'px';
  _spot.style.height = Math.max(0, y2 - y1) + 'px';
}
async function renderStep() {
  ensureLayer();
  const step = _steps[_index];
  const mySeq = ++_seq;
  await showPageForStep(step);
  if (mySeq !== _seq) return;
  let target = await waitForTarget(step);
  if (mySeq !== _seq) return;
  if (target) {
    try { target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' }); } catch (e) {}
    await raf2();
    if (mySeq !== _seq) return;
  }
  const rect = target ? target.getBoundingClientRect() : null;
  updateGeometry(rect);
  $('guide-step').textContent = `${_index + 1} / ${_steps.length}`;
  $('guide-title').textContent = step.title;
  $('guide-text').textContent = step.text;
  $('guide-dots').innerHTML = _steps.map((_, i) => `<span class="guide-dot${i === _index ? ' active' : ''}"></span>`).join('');
  $('guide-prev').classList.toggle('hide', _index === 0);
  $('guide-next').textContent = _index === _steps.length - 1 ? '完成' : '下一步';
  placeCard(rect);
}
async function loadState() {
  try {
    const r = await dbGet('meta', GUIDE_KEY);
    return { done: !!(r && r.done), never: !!(r && r.never) };
  } catch (e) { return { done: false, never: false }; }
}
async function saveState(state) {
  await dbPut('meta', { k: GUIDE_KEY, done: !!state.done, never: !!state.never });
}
export async function maybeShowGuide() {
  const st = await loadState();
  if (st.done || st.never) return false;
  return startGuide(true);
}
export async function startGuide(force = true) {
  if (!force) {
    const st = await loadState();
    if (st.never) return false;
  }
  ensureLayer();
  // 电脑端首页被隐藏，跳过只针对手机桌面的步骤
  const mobile = window.matchMedia('(max-width: 899px)').matches;
  _steps = mobile ? STEPS : STEPS.filter(s => !(s.page === 'page-home' && s.target.every(t => t.indexOf('#page-home') === 0)));
  _visible = true;
  _index = 0;
  _layer.classList.remove('hide');
  await renderStep();
  return true;
}
function closeLayer() {
  _visible = false;
  _seq++;
  if (_layer) _layer.classList.add('hide');
  if (_spot) _spot.classList.add('hide');
}
export function skipGuide() {
  closeLayer();
  toast('已跳过引导，可在「我的」中重新观看');
}
export async function neverGuide() {
  await saveState({ done: true, never: true });
  closeLayer();
  toast('已设置不再提示');
}
export async function finishGuide() {
  await saveState({ done: true, never: false });
  closeLayer();
  toast('引导已完成');
}
export async function resetGuide() {
  await saveState({ done: false, never: false });
  return startGuide(true);
}
export function isGuideVisible() { return _visible; }

// 内联事件入口
window.startGuide = startGuide;
window.resetGuide = resetGuide;
window.maybeShowGuide = maybeShowGuide;
