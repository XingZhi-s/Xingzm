// 日常动态：本地动态流 + 两种互动可见性（公开可见 / 互不可见）
// 依赖：01-state.js / 02-core.js / 03-data.js / 17-background.js
import { state, uid } from './01-state.js';
import { $, dbGet, dbPut, escapeHtml, formatTime, now, pick, randInt, toast } from './02-core.js';
import { getAllContacts, getMe, openPage } from './03-data.js';
import { notifyInteraction } from './17-background.js';

const FEED_KEY = 'daily_feed_v1';
const MODE_PUBLIC = 'public';
const MODE_PRIVATE = 'private';
const MAX_POSTS = 80;

const DEFAULT_POST_TEXTS = [
  '今天的风很轻，适合慢慢走一段路。',
  '把想做的事情写下来，心里就安静了一点。',
  '忙里偷闲的一小会儿，也很珍贵。',
  '天气变了，记得给自己添一件外套。',
  '今天也有好好吃饭，认真生活。'
];
const DEFAULT_COMMENT_TEXTS = [
  '看到啦，今天也要开心。',
  '这条我很喜欢。',
  '说得真好，记下了。',
  '有空多聊两句呀。',
  '嗯嗯，照顾好自己。',
  '感觉今天状态不错。'
];
const REPLY_PREFIX = ['同感，', '哈哈，', '确实，', '我也觉得，'];

function dayKey(d) {
  const t = new Date(d || now());
  return `${t.getFullYear()}-${t.getMonth() + 1}-${t.getDate()}`;
}
function normalizeFeed(rec) {
  const feed = {
    mode: rec && rec.mode === MODE_PRIVATE ? MODE_PRIVATE : MODE_PUBLIC,
    posts: rec && Array.isArray(rec.posts) ? rec.posts : [],
    lastPostDay: rec && rec.lastPostDay && typeof rec.lastPostDay === 'object' ? rec.lastPostDay : {}
  };
  for (const p of feed.posts) {
    p.likes = Array.isArray(p.likes) ? p.likes : [];
    p.comments = Array.isArray(p.comments) ? p.comments : [];
    p.pending = Array.isArray(p.pending) ? p.pending : [];
  }
  return feed;
}
async function loadFeed() {
  let rec = null;
  try { rec = await dbGet('meta', FEED_KEY); } catch (e) { rec = null; }
  return normalizeFeed(rec);
}
async function saveFeed(feed) {
  feed.posts = feed.posts
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .slice(0, MAX_POSTS);
  await dbPut('meta', { k: FEED_KEY, mode: feed.mode, posts: feed.posts, lastPostDay: feed.lastPostDay });
}
function contactBrief(c) {
  return { id: c.id, name: c.name, avatar: c.avatar || '' };
}
// 发布后安排联系人的点赞 / 评论；先落 pending，后台也能由补算统一结算
function scheduleInteractions(feed, post, contacts) {
  if (!contacts.length) return;
  const n = Math.min(contacts.length, randInt(1, 3));
  const pool = contacts.slice();
  for (let i = pool.length - 1; i > 0; i--) { const j = randInt(0, i); const t = pool[i]; pool[i] = pool[j]; pool[j] = t; }
  const picked = pool.slice(0, n);
  for (const c of picked) {
    const action = Math.random() < 0.35 ? 'like' : 'comment';
    post.pending.push({
      id: uid(),
      cid: c.id,
      name: c.name,
      avatar: c.avatar || '',
      action,
      at: now() + randInt(4, 50) * 1000
    });
  }
  post.pending = post.pending.slice(-8);
}
function applyInteraction(post, item) {
  const mine = !!(post.author && post.author.id === 'me');
  if (item.action === 'like') {
    if (!post.likes.some(x => x.cid === item.cid)) {
      post.likes.push({ cid: item.cid, name: item.name, avatar: item.avatar, ts: now() });
      return mine ? '赞了你的动态' : '赞了一条动态';
    }
    return '';
  }
  const comment = {
    id: item.id || uid(),
    cid: item.cid,
    name: item.name,
    avatar: item.avatar,
    text: pick(DEFAULT_COMMENT_TEXTS),
    ts: now(),
    replyToName: ''
  };
  // 公开模式：允许跨联系人回应；私密模式绝不出现他人名字
  const feedMode = state._dailyMode || MODE_PUBLIC;
  if (feedMode === MODE_PUBLIC && post.comments.length && Math.random() < 0.4) {
    const target = pick(post.comments);
    if (target && target.name && target.name !== item.name) {
      comment.replyToName = target.name;
      comment.text = pick(REPLY_PREFIX) + comment.text;
    }
  }
  post.comments.push(comment);
  post.comments = post.comments.slice(-40);
  return (mine ? '评论了你的动态：' : '评论了一条动态：') + comment.text;
}
// 结算到期互动（供定时器、周期检查、回到前台共用）
function settlePending(feed, t) {
  let changed = false;
  for (const post of feed.posts) {
    if (!post.pending.length) continue;
    const remain = [];
    for (const item of post.pending) {
      if ((item.at || 0) > t) { remain.push(item); continue; }
      const msg = applyInteraction(post, item);
      if (msg) {
        changed = true;
        try { notifyInteraction(item.name, msg, item.cid); } catch (e) {}
      }
    }
    post.pending = remain;
  }
  return changed;
}
export async function processDailyInteractions(t = now()) {
  const feed = await loadFeed();
  state._dailyMode = feed.mode;
  const changed = settlePending(feed, t);
  if (changed) await saveFeed(feed);
  return changed;
}
// 首次 / 每日补算：联系人偶尔发布自己的日常，并结算到期互动
export async function ensureDailyFeed(t = now()) {
  const feed = await loadFeed();
  state._dailyMode = feed.mode;
  const contacts = await getAllContacts();
  let changed = settlePending(feed, t);
  // 联系人日常：每人每天最多一条，概率触发，内容来自字卡或默认句子
  const today = dayKey(t);
  const existingAuthors = new Set(feed.posts.filter(p => dayKey(p.ts) === today).map(p => p.author && p.author.id));
  for (const c of contacts) {
    if (feed.lastPostDay[c.id] === today) continue;
    feed.lastPostDay[c.id] = today;
    if (existingAuthors.has(c.id)) continue;
    if (Math.random() > 0.22) continue;
    const cards = (c.cardGroups || []).flatMap(g => g.cards || []).map(x => x.content).filter(Boolean);
    const content = cards.length ? pick(cards) : pick(DEFAULT_POST_TEXTS);
    const ts = Math.min(t, now() - randInt(0, 6) * 3600 * 1000);
    const post = {
      id: uid(),
      author: contactBrief(c),
      content,
      ts,
      likes: [],
      comments: [],
      pending: []
    };
    // 联系人自己的动态也可能收到另一位联系人的一条互动
    if (contacts.length > 1 && Math.random() < 0.5) {
      const other = pick(contacts.filter(x => x.id !== c.id));
      post.pending.push({
        id: uid(), cid: other.id, name: other.name, avatar: other.avatar || '',
        action: Math.random() < 0.4 ? 'like' : 'comment',
        at: Math.min(t, ts + randInt(5, 60) * 60 * 1000)
      });
    }
    feed.posts.push(post);
    changed = true;
  }
  if (changed) await saveFeed(feed);
  return changed;
}

/* ============ 页面渲染 ============ */
function modeLabel(mode) {
  return mode === MODE_PRIVATE ? '互不可见' : '公开可见';
}
function modeDesc(mode) {
  return mode === MODE_PRIVATE
    ? '各联系人的评论与互动互相不可见，只有你能看到。'
    : '所有联系人的评论与互动对其他联系人都可见。';
}
function avatarOf(a) {
  return a && a.avatar ? a.avatar : '';
}
function commentRowHtml(cm) {
  return `<div class="daily-comment">
    <img class="daily-c-avatar" src="${escapeHtml(avatarOf(cm))}" alt="">
    <div class="daily-c-body">
      <div class="daily-c-line"><b>${escapeHtml(cm.name || '联系人')}</b>${cm.replyToName ? ` 回复 <b>${escapeHtml(cm.replyToName)}</b>` : ''}：${escapeHtml(cm.text)}</div>
      <div class="daily-c-time">${formatTime(cm.ts)}</div>
    </div>
  </div>`;
}
function postHtml(post, mode) {
  const isMe = !!(post.author && post.author.id === 'me');
  const authorName = isMe ? '我' : (post.author && post.author.name) || '联系人';
  const likeNames = (post.likes || []).map(x => x.name).filter(Boolean);
  let likeHtml = '';
  if (likeNames.length) {
    if (mode === MODE_PRIVATE) {
      likeHtml = `<div class="daily-likes daily-likes-private">${likeNames.map(n => `<span class="daily-like-chip"><svg class="i i-sm"><use href="#icon-lock"/></svg>${escapeHtml(n)}</span>`).join('')}<span class="daily-private-note">仅你可见</span></div>`;
    } else {
      likeHtml = `<div class="daily-likes"><svg class="i i-sm"><use href="#icon-heart"/></svg><span>${escapeHtml(likeNames.join('、'))} 赞了</span></div>`;
    }
  }
  let commentsHtml = '';
  if (mode === MODE_PRIVATE) {
    const groups = new Map();
    for (const cm of post.comments || []) {
      const k = cm.cid || cm.name;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(cm);
    }
    commentsHtml = Array.from(groups.values()).map(list => {
      const head = list[0];
      return `<div class="daily-thread">
        <div class="daily-thread-head"><img class="daily-c-avatar" src="${escapeHtml(avatarOf(head))}" alt=""><b>${escapeHtml(head.name || '联系人')}</b><span class="daily-private-tag"><svg class="i i-sm"><use href="#icon-lock"/></svg>仅你可见</span></div>
        ${list.map(cm => `<div class="daily-thread-line">${escapeHtml(cm.text)}<span class="daily-c-time">${formatTime(cm.ts)}</span></div>`).join('')}
      </div>`;
    }).join('');
  } else {
    commentsHtml = (post.comments || []).map(commentRowHtml).join('');
  }
  const myLike = (post.likes || []).some(x => x.cid === 'me');
  return `<div class="daily-card" data-postid="${escapeHtml(post.id)}">
    <div class="daily-head">
      <img class="daily-avatar" src="${escapeHtml(avatarOf(post.author))}" alt="">
      <div class="daily-head-info">
        <div class="daily-author">${escapeHtml(authorName)}${isMe ? '<span class="daily-self-tag">我的动态</span>' : ''}</div>
        <div class="daily-time">${formatTime(post.ts)}</div>
      </div>
    </div>
    <div class="daily-content">${escapeHtml(post.content).replace(/\n/g, '<br>')}</div>
    ${likeHtml}
    <div class="daily-actions-row">
      <button class="daily-action${myLike ? ' on' : ''}" onclick="toggleDailyLike('${escapeHtml(post.id)}')">
        <svg class="i i-sm"><use href="#icon-heart"/></svg>${myLike ? '已赞' : '赞'}
      </button>
      <span class="daily-action-count">${(post.comments || []).length} 条互动</span>
      <span class="daily-mode-badge">${modeLabel(mode)}</span>
    </div>
    ${commentsHtml ? `<div class="daily-comments">${commentsHtml}</div>` : ''}
  </div>`;
}
export async function renderDailyPage() {
  const feed = await loadFeed();
  state._dailyMode = feed.mode;
  const list = $('daily-list');
  const modeBox = $('daily-mode-switch');
  if (modeBox) {
    modeBox.querySelectorAll('[data-mode]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === feed.mode);
    });
  }
  const desc = $('daily-mode-desc');
  if (desc) desc.textContent = modeDesc(feed.mode);
  if (list) {
    const posts = feed.posts.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
    list.innerHTML = posts.length
      ? posts.map(p => postHtml(p, feed.mode)).join('')
      : `<div class="empty daily-empty">还没有动态，写下第一条吧</div>`;
  }
}
export async function openDailyPage() {
  openPage('page-daily');
  await ensureDailyFeed();
  await renderDailyPage();
}
export async function setDailyMode(mode) {
  const feed = await loadFeed();
  feed.mode = mode === MODE_PRIVATE ? MODE_PRIVATE : MODE_PUBLIC;
  state._dailyMode = feed.mode;
  await saveFeed(feed);
  await renderDailyPage();
  toast(feed.mode === MODE_PRIVATE ? '已切换为互不可见' : '已切换为公开可见');
}
export async function publishDailyPost() {
  const box = $('daily-input');
  if (!box) return;
  const text = box.value.trim();
  if (!text) { toast('先写点内容'); return; }
  const feed = await loadFeed();
  state._dailyMode = feed.mode;
  const me = await getMe();
  const post = {
    id: uid(),
    author: { id: 'me', name: me.name || '我', avatar: me.avatar || '' },
    content: text,
    ts: now(),
    likes: [],
    comments: [],
    pending: []
  };
  const contacts = await getAllContacts();
  scheduleInteractions(feed, post, contacts);
  feed.posts.push(post);
  await saveFeed(feed);
  box.value = '';
  await renderDailyPage();
  toast('动态已发布');
  // 页面停留时尽快看到互动；后台由补算负责
  const earliest = Math.min(...post.pending.map(x => x.at));
  if (Number.isFinite(earliest)) {
    setTimeout(async () => {
      const changed = await processDailyInteractions();
      if (changed && state.lastPage === 'page-daily') await renderDailyPage();
    }, Math.max(1200, earliest - now() + 300));
  }
}
export async function toggleDailyLike(postId) {
  const feed = await loadFeed();
  const post = feed.posts.find(p => p.id === postId);
  if (!post) return;
  const idx = post.likes.findIndex(x => x.cid === 'me');
  if (idx >= 0) post.likes.splice(idx, 1);
  else post.likes.push({ cid: 'me', name: '我', avatar: '', ts: now() });
  await saveFeed(feed);
  await renderDailyPage();
}
// 由周期检查 / 回到前台调用
export async function refreshDailyFeed() {
  const changed = await ensureDailyFeed();
  if (changed && state.lastPage === 'page-daily') await renderDailyPage();
  return changed;
}
