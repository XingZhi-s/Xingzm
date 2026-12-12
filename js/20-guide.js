// 新手引导：可跳过、可不再提示；完成后可在「我的」重新观看
// 依赖：02-core.js / 03-data.js
import { $, dbGet, dbPut, escapeHtml, toast } from './02-core.js';
import { openPage } from './03-data.js';

const GUIDE_KEY = 'guide_state_v1';
const STEPS = [
  {
    page: 'page-home',
    target: ['#page-home .home-apps-grid .app-cell', '.desktop-app-center'],
    title: '应用入口',
    text: '从这里打开占卜、灵感随记、美化、公告等应用；左右滑动还能看到第二页的阅读、音乐和经期记录。'
  },
  {
    page: 'page-home',
    target: ['#page-home .home-header-card'],
    title: '你的首页卡片',
    text: '点击卡片上的图片或头像可以更换背景与头像，下面的空白区域可以直接写下今天的心情。'
  },
  {
    page: 'page-home',
    target: ['#page-home .home-row-two'],
    title: '待办与贴纸',
    text: '中间的小方块可以换图片，右侧待办条点击即可新增待办，方便把每天要做的事放在手边。'
  },
  {
    page: 'page-home',
    target: ['.bottom-nav', '.sidebar-bottom-nav'],
    title: '页面导航',
    text: '底部导航可以在联系人、写信、我的和设置之间切换；再次点击已经打开的导航会回到手机桌面。'
  },
  {
    page: 'page-daily',
    target: ['#daily-mode-switch'],
    title: '日常动态的两种可见性',
    text: '日常动态支持「公开可见」和「互不可见」两种互动模式：公开时所有联系人的评论与互动互相可见，互不可见时各自仅你可见。'
  },
  {
    page: 'page-me',
    target: ['#page-me .setting-list'],
    title: '我的与更多设置',
    text: '在「我的」里可以设置头像、联系人头像设置、消息通知、后台保活和锁屏，也能随时重新观看本引导。'
  }
];

let _index = 0;
let _layer = null;
let _spot = null;
let _card = null;
let _visible = false;
let _seq = 0;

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
  _layer.innerHTML = `<div class="guide-spot hide" id="guide-spot"></div>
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
  $('guide-skip').addEventListener('click', skipGuide);
  $('guide-never').addEventListener('click', neverGuide);
  $('guide-prev').addEventListener('click', () => { if (_index > 0) { _index--; renderStep(); } });
  $('guide-next').addEventListener('click', () => {
    if (_index >= STEPS.length - 1) finishGuide();
    else { _index++; renderStep(); }
  });
}
async function showPageForStep(step) {
  if (step.page === 'page-daily' && typeof window.openDailyPage === 'function') {
    await window.openDailyPage();
  } else {
    openPage(step.page);
  }
  await new Promise(r => setTimeout(r, 160));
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
async function renderStep() {
  ensureLayer();
  const step = STEPS[_index];
  const mySeq = ++_seq;
  await showPageForStep(step);
  if (mySeq !== _seq) return;
  const target = findTarget(step);
  if (target) {
    try { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
    await new Promise(r => setTimeout(r, 220));
  }
  if (mySeq !== _seq) return;
  const rect = target ? target.getBoundingClientRect() : null;
  if (rect) {
    _spot.classList.remove('hide');
    const pad = 6;
    _spot.style.left = Math.max(4, rect.left - pad) + 'px';
    _spot.style.top = Math.max(4, rect.top - pad) + 'px';
    _spot.style.width = Math.min(window.innerWidth - 8, rect.width + pad * 2) + 'px';
    _spot.style.height = Math.min(window.innerHeight - 8, rect.height + pad * 2) + 'px';
  } else {
    _spot.classList.add('hide');
  }
  $('guide-step').textContent = `${_index + 1} / ${STEPS.length}`;
  $('guide-title').textContent = step.title;
  $('guide-text').textContent = step.text;
  $('guide-dots').innerHTML = STEPS.map((_, i) => `<span class="guide-dot${i === _index ? ' active' : ''}"></span>`).join('');
  $('guide-prev').classList.toggle('hide', _index === 0);
  $('guide-next').textContent = _index === STEPS.length - 1 ? '完成' : '下一步';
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
