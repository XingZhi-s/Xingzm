// 日常社区：动态流 + 主页装扮 + 两种互动可见性（公开可见 / 互不可见）
// 依赖：01-state.js / 02-core.js / 03-data.js / 17-background.js
import { state, uid } from './01-state.js';
import { $, compressImageWebp, dbGet, dbPut, escapeHtml, formatTime, now, pick, randInt, toast } from './02-core.js';
import { getAllContacts, getMe, openPage } from './03-data.js';
import { notifyInteraction } from './17-background.js';

const FEED_KEY = 'daily_feed_v1';
const PROFILE_KEY = 'daily_profiles_v1';
const MODE_PUBLIC = 'public';
const MODE_PRIVATE = 'private';
const MAX_POSTS = 80;
const MY_BIO_DEFAULT = '把日子过成喜欢的样子。';

// 主页装饰：只用主题色变量与中性白色叠加，换主题色时整体一起变化
const DECOS = [
  { id: '1', name: '晨雾' },
  { id: '2', name: '暮光' },
  { id: '3', name: '水波' },
  { id: '4', name: '斜纹' },
  { id: '5', name: '圆点' },
  { id: '6', name: '光晕' },
  { id: '7', name: '格纹' },
  { id: '8', name: '山影' }
];

// 我的动态灵感（只用于发布框的灵感词）
const MY_DAILY_LIBRARY = [
  '今天也有好好生活。',
  '记录一件小小的开心。',
  '慢一点，也没关系。',
  '把心情放在这里。',
  '今天想对自己温柔一点。',
  '路过一阵风，觉得很好。',
  '把普通的一天写下来。',
  '今天的天空很好看。'
];
// 联系人动态内容库（与我的灵感库完全分开）
const CONTACT_DAILY_LIBRARY = [
  '早起的时候天还没亮，慢慢就亮起来了。',
  '今天给自己煮了一碗热汤，胃里暖暖的。',
  '路过花店，忍不住多看了两眼。',
  '事情有点多，但一件件做完了。',
  '傍晚出去走了走，风很舒服。',
  '今天听了一首很喜欢的歌，单曲循环。',
  '把房间整理了一遍，心情也跟着清爽。',
  '最近睡得有点晚，要早点休息了。',
  '今天的云像被揉开的棉花。',
  '买到了想吃很久的那家面包。',
  '有点累，不过还算顺利。',
  '在窗边坐了一会儿，什么也没做。',
  '今天遇到一件很小但很开心的事。',
  '给自己留了半小时发呆。',
  '晚饭吃得很慢，很满足。',
  '天气转凉了，记得多穿一点。',
  '今天想说的话有点多，最后只写了一点点。',
  '走在路上闻到桂花香，忽然想起很多事。'
];
const CONTACT_COMMENT_LIBRARY = [
  '看到啦，今天也要开心。',
  '这条我很喜欢。',
  '说得真好，记下了。',
  '有空多聊两句呀。',
  '嗯嗯，照顾好自己。',
  '感觉今天状态不错。',
  '这样的日子挺好的。',
  '下次也跟我讲讲吧。'
];
const CONTACT_REPLY_LIBRARY = [
  '嗯嗯，看到你的留言啦。',
  '是呀，被你说中了。',
  '哈哈，你也是这样想的吗。',
  '收到，也祝你今天顺利。',
  '谢谢你来看我。',
  '好呀，改天慢慢聊。'
];
const REPLY_PREFIX = ['同感，', '哈哈，', '确实，', '我也觉得，'];
const BIO_LIBRARY = [
  '喜欢安静，也喜欢热闹。',
  '在认真过普通的一天。',
  '走走停停，慢慢生活。',
  '把小事记在心里。',
  '今天也在好好吃饭。',
  '偶尔发呆，偶尔很忙。',
  '喜欢傍晚和晚风。',
  '想去看更远的地方。',
  '把日子过得松一点。',
  '安静地收集好心情。'
];

function dayKey(d) {
  const t = new Date(d || now());
  return `${t.getFullYear()}-${t.getMonth() + 1}-${t.getDate()}`;
}
function decoOf(id) {
  const key = String(id || '');
  return DECOS.find(d => d.id === key) || DECOS[0];
}
function randomDecoExcept(cur) {
  const pool = DECOS.filter(d => d.id !== String(cur || ''));
  return pick(pool.length ? pool : DECOS).id;
}

/* ============ 动态数据 ============ */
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

/* ============ 主页资料与装扮 ============ */
function normalizeProfiles(rec) {
  const src = rec && typeof rec === 'object' ? rec : {};
  const me = src.me && typeof src.me === 'object' ? src.me : {};
  return {
    autoDeco: src.autoDeco !== false,
    me: {
      cover: typeof me.cover === 'string' ? me.cover : '',
      decoId: decoOf(me.decoId).id,
      bio: typeof me.bio === 'string' && me.bio ? me.bio : MY_BIO_DEFAULT
    },
    contacts: src.contacts && typeof src.contacts === 'object' ? src.contacts : {}
  };
}
async function loadProfiles() {
  let rec = null;
  try { rec = await dbGet('meta', PROFILE_KEY); } catch (e) { rec = null; }
  return normalizeProfiles(rec);
}
async function saveProfiles(p) {
  await dbPut('meta', { k: PROFILE_KEY, autoDeco: p.autoDeco, me: p.me, contacts: p.contacts });
}
// 补齐联系人主页资料；开启自动更换时，按天独立随机换一次装饰
async function ensureDailyProfiles(t = now()) {
  const profiles = await loadProfiles();
  const contacts = await getAllContacts();
  const today = dayKey(t);
  let changed = false;
  for (const c of contacts) {
    let cp = profiles.contacts[c.id];
    if (!cp || typeof cp !== 'object') {
      cp = {};
      profiles.contacts[c.id] = cp;
      changed = true;
    }
    if (!cp.decoId) { cp.decoId = String(randInt(1, DECOS.length)); changed = true; }
    if (!cp.bio) { cp.bio = pick(BIO_LIBRARY); changed = true; }
    if (cp.decoDay !== today) {
      cp.decoDay = today;
      changed = true;
      if (profiles.autoDeco && Math.random() < 0.35) cp.decoId = randomDecoExcept(cp.decoId);
    }
  }
  if (changed) await saveProfiles(profiles);
  return profiles;
}

/* ============ 互动调度：模拟真人的延迟与间隔 ============ */
function scheduleInteractions(feed, post, contacts) {
  if (!contacts.length) return;
  const n = Math.min(contacts.length, randInt(1, 3));
  const pool = contacts.slice();
  for (let i = pool.length - 1; i > 0; i--) { const j = randInt(0, i); const t = pool[i]; pool[i] = pool[j]; pool[j] = t; }
  const picked = pool.slice(0, n);
  let at = now();
  picked.forEach((c, i) => {
    // 第一条来得快一些，后续拉开到几分钟到十几分钟，像真人陆续看到
    at += i === 0 ? randInt(10, 55) * 1000 : randInt(3, 16) * 60 * 1000;
    const action = Math.random() < 0.35 ? 'like' : 'comment';
    post.pending.push({
      id: uid(),
      cid: c.id,
      name: c.name,
      avatar: c.avatar || '',
      action,
      at
    });
  });
  post.pending = post.pending.slice(-8);
}
function applyInteraction(post, item) {
  const mine = !!(post.author && post.author.id === 'me');
  const mode = state._dailyMode || MODE_PUBLIC;
  if (item.action === 'like') {
    if (!post.likes.some(x => x.cid === item.cid)) {
      post.likes.push({ cid: item.cid, name: item.name, avatar: item.avatar, ts: now() });
      return mine ? '赞了你的动态' : '';
    }
    return '';
  }
  let text = '';
  let replyToName = '';
  if (item.action === 'reply') {
    text = pick(CONTACT_REPLY_LIBRARY);
    replyToName = item.replyToName || '我';
  } else {
    text = pick(CONTACT_COMMENT_LIBRARY);
    // 公开模式：允许跨联系人回应；私密模式绝不出现他人名字
    if (mode === MODE_PUBLIC && post.comments.length && Math.random() < 0.4) {
      const target = pick(post.comments);
      if (target && target.name && target.name !== item.name) {
        replyToName = target.name;
        text = pick(REPLY_PREFIX) + text;
      }
    }
  }
  const comment = {
    id: item.id || uid(),
    cid: item.cid,
    name: item.name,
    avatar: item.avatar,
    text,
    ts: now(),
    replyToName
  };
  post.comments.push(comment);
  post.comments = post.comments.slice(-40);
  // 只有我的动态才发系统通知
  return mine ? '评论了你的动态：' + text : '';
}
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
    if (remain.length !== post.pending.length) changed = true;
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

// 第一次进入社区时，补几条联系人的历史动态，避免空荡
function seedCommunityIfNeeded(feed, contacts, t) {
  if (!contacts.length) return false;
  if (feed.posts.some(p => p.author && p.author.id !== 'me')) return false;
  const pool = contacts.slice();
  for (let i = pool.length - 1; i > 0; i--) { const j = randInt(0, i); const x = pool[i]; pool[i] = pool[j]; pool[j] = x; }
  const n = Math.min(pool.length, randInt(3, 5));
  for (let i = 0; i < n; i++) {
    const c = pool[i];
    const ts = t - randInt(1, 12) * 3600 * 1000;
    const post = {
      id: uid(),
      author: contactBrief(c),
      content: pick(CONTACT_DAILY_LIBRARY),
      ts,
      likes: [],
      comments: [],
      pending: []
    };
    // 历史互动直接落成，看起来像已经热闹了一阵
    const others = pool.filter(x => x.id !== c.id);
    let likeCount = Math.min(others.length, randInt(0, 3));
    for (let k = 0; k < likeCount; k++) {
      const o = others[k];
      post.likes.push({ cid: o.id, name: o.name, avatar: o.avatar || '', ts: ts + randInt(2, 40) * 60 * 1000 });
    }
    if (others.length && Math.random() < 0.55) {
      const o = pick(others);
      post.comments.push({
        id: uid(), cid: o.id, name: o.name, avatar: o.avatar || '',
        text: pick(CONTACT_COMMENT_LIBRARY), ts: ts + randInt(5, 90) * 60 * 1000, replyToName: ''
      });
    }
    feed.posts.push(post);
  }
  return true;
}

// 首次 / 每日补算：联系人偶尔发布自己的日常，并结算到期互动
export async function ensureDailyFeed(t = now()) {
  const feed = await loadFeed();
  state._dailyMode = feed.mode;
  const contacts = await getAllContacts();
  let changed = settlePending(feed, t);
  const seeded = seedCommunityIfNeeded(feed, contacts, t);
  if (seeded) changed = true;
  const today = dayKey(t);
  const existingAuthors = new Set(feed.posts.filter(p => dayKey(p.ts) === today).map(p => p.author && p.author.id));
  for (const c of contacts) {
    if (feed.lastPostDay[c.id] === today) continue;
    feed.lastPostDay[c.id] = today;
    changed = true;
    // 刚补过历史动态就先缓一缓，避免一次冒出太多
    if (seeded) continue;
    if (existingAuthors.has(c.id)) continue;
    if (Math.random() > 0.26) continue;
    const ts = Math.max(t - 12 * 3600 * 1000, now() - randInt(0, 6) * 3600 * 1000);
    const post = {
      id: uid(),
      author: contactBrief(c),
      content: pick(CONTACT_DAILY_LIBRARY),
      ts: Math.min(t, ts),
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
        at: Math.min(t, post.ts + randInt(5, 60) * 60 * 1000)
      });
    }
    feed.posts.push(post);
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
    ? '互不可见：每位联系人的评论与互动只有你能看到，他们彼此看不到。'
    : '公开可见：所有联系人的评论与互动互相可见，像一个小社区。';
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
function postHtml(post, mode, myAvatar = '') {
  const isMe = !!(post.author && post.author.id === 'me');
  const authorName = isMe ? '我' : (post.author && post.author.name) || '联系人';
  const authorAvatar = isMe ? myAvatar : avatarOf(post.author);
  const authorId = (post.author && post.author.id) || '';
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
    <div class="daily-head daily-head-click" onclick="openDailyProfile('${escapeHtml(authorId)}')" title="查看主页">
      <img class="daily-avatar" src="${escapeHtml(authorAvatar)}" alt="">
      <div class="daily-head-info">
        <div class="daily-author">${escapeHtml(authorName)}${isMe ? '<span class="daily-self-tag">我的动态</span>' : ''}</div>
        <div class="daily-time">${formatTime(post.ts)}</div>
      </div>
      <svg class="i i-sm daily-head-go"><use href="#icon-chevron-right"/></svg>
    </div>
    <div class="daily-content">${escapeHtml(post.content).replace(/\n/g, '<br>')}</div>
    ${likeHtml}
    <div class="daily-actions-row">
      <button class="daily-action${myLike ? ' on' : ''}" onclick="toggleDailyLike('${escapeHtml(post.id)}')">
        <svg class="i i-sm"><use href="#icon-heart"/></svg>${myLike ? '已赞' : '赞'}
      </button>
      <button class="daily-action" onclick="toggleDailyCommentBox('${escapeHtml(post.id)}')">
        <svg class="i i-sm"><use href="#icon-chat"/></svg>${(post.comments || []).length} 条互动
      </button>
      <span class="daily-mode-badge">${modeLabel(mode)}</span>
    </div>
    <div class="daily-comment-box hide" id="daily-comment-box-${escapeHtml(post.id)}">
      <input class="input" id="daily-comment-input-${escapeHtml(post.id)}" placeholder="写一句回应…" onkeydown="if(event.key==='Enter'){sendDailyComment('${escapeHtml(post.id)}')}">
      <button class="btn daily-comment-send" type="button" onclick="sendDailyComment('${escapeHtml(post.id)}')">发送</button>
    </div>
    ${commentsHtml ? `<div class="daily-comments">${commentsHtml}</div>` : ''}
  </div>`;
}
function renderInspiration() {
  const box = $('daily-insp');
  if (!box) return;
  const pool = MY_DAILY_LIBRARY.slice();
  const picks = [];
  for (let i = 0; i < 3 && pool.length; i++) picks.push(pool.splice(randInt(0, pool.length - 1), 1)[0]);
  box.innerHTML = picks.map(t => `<button type="button" onclick="fillDailyInspiration(this)">${escapeHtml(t)}</button>`).join('');
}
export function fillDailyInspiration(btn) {
  const box = $('daily-input');
  if (!box || !btn) return;
  box.value = btn.textContent || '';
  try { box.focus(); } catch (e) {}
}
export async function renderDailyPage() {
  const feed = await loadFeed();
  state._dailyMode = feed.mode;
  const me = await getMe();
  const meAvatar = me.avatar || '';
  const av = $('daily-me-avatar');
  if (av) av.src = meAvatar;
  const desc = $('daily-mode-desc');
  if (desc) desc.textContent = modeDesc(feed.mode);
  renderInspiration();
  const list = $('daily-list');
  if (list) {
    const posts = feed.posts.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
    list.innerHTML = posts.length
      ? posts.map(p => postHtml(p, feed.mode, meAvatar)).join('')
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
  await renderDailySettings();
  toast(feed.mode === MODE_PRIVATE ? '已切换为互不可见' : '已切换为公开可见');
}
function scheduleSettle(post) {
  const times = (post.pending || []).map(x => x.at).filter(Number.isFinite);
  if (!times.length) return;
  const earliest = Math.min(...times);
  setTimeout(async () => {
    const changed = await processDailyInteractions();
    if (!changed) return;
    if (state.lastPage === 'page-daily') await renderDailyPage();
    if (state.lastPage === 'page-daily-profile') await renderDailyProfile();
  }, Math.max(1200, earliest - now() + 300));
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
  scheduleSettle(post);
}
export async function toggleDailyLike(postId) {
  const feed = await loadFeed();
  const post = feed.posts.find(p => p.id === postId);
  if (!post) return;
  const idx = post.likes.findIndex(x => x.cid === 'me');
  if (idx >= 0) post.likes.splice(idx, 1);
  else {
    const me = await getMe();
    post.likes.push({ cid: 'me', name: me.name || '我', avatar: me.avatar || '', ts: now() });
  }
  await saveFeed(feed);
  if (state.lastPage === 'page-daily-profile') await renderDailyProfile();
  else await renderDailyPage();
}
export function toggleDailyCommentBox(postId) {
  const box = $('daily-comment-box-' + postId);
  if (!box) return;
  box.classList.toggle('hide');
  if (!box.classList.contains('hide')) {
    const inp = $('daily-comment-input-' + postId);
    if (inp) { try { inp.focus(); } catch (e) {} }
  }
}
export async function sendDailyComment(postId) {
  const input = $('daily-comment-input-' + postId);
  if (!input) return;
  const text = input.value.trim();
  if (!text) { toast('先写点内容'); return; }
  const feed = await loadFeed();
  const post = feed.posts.find(p => p.id === postId);
  if (!post) return;
  const me = await getMe();
  post.comments.push({
    id: uid(), cid: 'me', name: me.name || '我', avatar: me.avatar || '', text, ts: now(), replyToName: ''
  });
  post.comments = post.comments.slice(-40);
  input.value = '';
  // 联系人看到我的留言后可能过一会儿回复
  if (post.author && post.author.id !== 'me' && Math.random() < 0.7) {
    post.pending.push({
      id: uid(), cid: post.author.id, name: post.author.name, avatar: post.author.avatar || '',
      action: 'reply', replyToName: '我', at: now() + randInt(30, 300) * 1000
    });
  }
  await saveFeed(feed);
  if (state.lastPage === 'page-daily-profile') await renderDailyProfile();
  else await renderDailyPage();
  toast('已评论');
  scheduleSettle(post);
}

/* ============ 我的主页 / 联系人主页 ============ */
export async function openDailyProfile(cid = 'me') {
  const cur = document.querySelector('.page.active');
  const from = (cur && cur.id) || state.lastPage;
  if (from && from !== 'page-daily-profile') state._dailyProfileFrom = from;
  state._dailyProfileCid = cid || 'me';
  openPage('page-daily-profile');
}
export function backFromDailyProfile() {
  openPage(state._dailyProfileFrom || 'page-daily');
}
function coverHtml(decoId, cover, hasCover) {
  const did = decoOf(decoId).id;
  return `<div class="daily-cover deco-tone-${did}" id="daily-profile-cover">${hasCover ? `<img src="${escapeHtml(cover)}" alt="">` : ''}</div>`;
}
export async function renderDailyProfile() {
  const cid = state._dailyProfileCid || 'me';
  const isMe = cid === 'me';
  const profiles = await ensureDailyProfiles();
  const feed = await loadFeed();
  const me = await getMe();
  let person;
  if (isMe) {
    person = {
      id: 'me',
      name: me.name || '我',
      avatar: me.avatar || '',
      bio: profiles.me.bio || MY_BIO_DEFAULT,
      decoId: decoOf(profiles.me.decoId).id,
      cover: profiles.me.cover || ''
    };
  } else {
    const contacts = await getAllContacts();
    const c = contacts.find(x => x.id === cid);
    if (!c) {
      toast('联系人不存在');
      openPage('page-daily');
      return;
    }
    const cp = profiles.contacts[cid] || {};
    person = {
      id: c.id,
      name: c.name,
      avatar: c.avatar || '',
      bio: cp.bio || pick(BIO_LIBRARY),
      decoId: decoOf(cp.decoId).id,
      cover: ''
    };
  }
  const posts = feed.posts
    .filter(p => p.author && p.author.id === person.id)
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const likeTotal = posts.reduce((s, p) => s + (p.likes || []).length, 0);
  const commentTotal = posts.reduce((s, p) => s + (p.comments || []).length, 0);
  const title = $('daily-profile-title');
  if (title) title.textContent = isMe ? '我的主页' : `${person.name}的主页`;
  const body = $('daily-profile-body');
  if (!body) return;
  const decoName = decoOf(person.decoId).name;
  const meAvatar = me.avatar || '';
  const actions = isMe
    ? `<div class="daily-profile-actions">
        <button class="btn" type="button" onclick="document.getElementById('daily-cover-file').click()">更换封面</button>
        ${person.cover ? '<button class="btn btn-outline" type="button" onclick="dailyCoverReset()">恢复默认封面</button>' : ''}
      </div>`
    : `<div class="daily-profile-actions">
        <button class="btn btn-outline" type="button" onclick="dailyShuffleContact('${escapeHtml(person.id)}')">换个装饰</button>
      </div>`;
  const editCard = isMe
    ? `<div class="daily-profile-edit">
        <div class="section-title">我的简介</div>
        <textarea class="textarea" id="daily-bio-input" maxlength="60" placeholder="写一句介绍自己的话">${escapeHtml(person.bio)}</textarea>
        <button class="btn btn-ghost" style="width:100%;margin-top:8px;" type="button" onclick="dailySaveBio()">保存简介</button>
        <div class="section-title" style="margin-top:14px;">主页装饰 · ${escapeHtml(decoName)}</div>
        <div class="daily-deco-picker">
          ${DECOS.map(d => `<button class="daily-deco-swatch deco-tone-${d.id}${d.id === person.decoId ? ' active' : ''}" type="button" title="${escapeHtml(d.name)}" onclick="dailyPickDeco('${d.id}')"></button>`).join('')}
        </div>
        <div class="daily-profile-tip">装饰颜色会跟随主题色变化；上传封面后会优先显示你的封面图。</div>
      </div>`
    : `<div class="daily-profile-edit daily-profile-edit-readonly">
        <div class="section-title">Ta 的主页</div>
        <div class="daily-profile-bio">${escapeHtml(person.bio)}</div>
        <div class="daily-profile-tip">主页装饰会独立随机更换，和你的主页互不影响。</div>
      </div>`;
  body.innerHTML = `
    <div class="daily-profile-hero">
      ${coverHtml(person.decoId, person.cover, !!(isMe && person.cover))}
      <img class="daily-profile-avatar" src="${escapeHtml(person.avatar)}" alt="">
    </div>
    <div class="daily-profile-info">
      <div class="daily-profile-name">${escapeHtml(person.name)}${isMe ? '<span class="daily-self-tag">我</span>' : ''}</div>
      ${isMe ? '' : `<div class="daily-profile-bio">${escapeHtml(person.bio)}</div>`}
      <div class="daily-profile-stats">
        <div class="daily-profile-stat"><b>${posts.length}</b>动态</div>
        <div class="daily-profile-stat"><b>${likeTotal}</b>获赞</div>
        <div class="daily-profile-stat"><b>${commentTotal}</b>互动</div>
      </div>
      ${actions}
    </div>
    ${editCard}
    <div class="daily-profile-posts">
      <div class="section-title">${isMe ? '我的动态' : 'Ta 的动态'}</div>
      ${posts.length ? posts.map(p => postHtml(p, feed.mode, meAvatar)).join('') : '<div class="empty daily-empty">还没有发布动态</div>'}
    </div>`;
}
export async function dailyCoverUpload(input) {
  if (!input || !input.files || !input.files.length) return;
  const file = input.files[0];
  input.value = '';
  try {
    const data = await compressImageWebp(file, 1280, 0.82);
    const profiles = await ensureDailyProfiles();
    profiles.me.cover = data;
    await saveProfiles(profiles);
    await renderDailyProfile();
    toast('封面已更新');
  } catch (e) {
    toast('图片处理失败');
  }
}
export async function dailyCoverReset() {
  const profiles = await ensureDailyProfiles();
  profiles.me.cover = '';
  await saveProfiles(profiles);
  await renderDailyProfile();
  toast('已恢复默认封面');
}
export async function dailySaveBio() {
  const box = $('daily-bio-input');
  if (!box) return;
  const text = box.value.trim();
  const profiles = await ensureDailyProfiles();
  profiles.me.bio = text || MY_BIO_DEFAULT;
  await saveProfiles(profiles);
  await renderDailyProfile();
  toast('简介已保存');
}
export async function dailyPickDeco(id) {
  const profiles = await ensureDailyProfiles();
  profiles.me.decoId = decoOf(id).id;
  await saveProfiles(profiles);
  await renderDailyProfile();
  toast('主页装饰已更新');
}
export async function dailyShuffleContact(cid) {
  if (!cid) return;
  const profiles = await ensureDailyProfiles();
  const cp = profiles.contacts[cid];
  if (!cp) return;
  cp.decoId = randomDecoExcept(cp.decoId);
  cp.decoDay = dayKey(now());
  await saveProfiles(profiles);
  await renderDailyProfile();
  toast('已换一个装饰');
}

/* ============ 日常功能总设置 ============ */
export async function openDailySettings() {
  const cur = document.querySelector('.page.active');
  const from = (cur && cur.id) || state.lastPage;
  if (from && from !== 'page-daily-settings') state._dailySettingsFrom = from;
  openPage('page-daily-settings');
}
export function backFromDailySettings() {
  openPage(state._dailySettingsFrom || 'page-me');
}
export async function renderDailySettings() {
  const feed = await loadFeed();
  const profiles = await ensureDailyProfiles();
  const modeBox = $('daily-settings-mode');
  if (modeBox) {
    modeBox.querySelectorAll('[data-mode]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === feed.mode);
    });
  }
  const desc = $('daily-settings-mode-desc');
  if (desc) desc.textContent = modeDesc(feed.mode);
  const sw = $('daily-auto-deco-switch');
  if (sw) {
    sw.classList.toggle('on', !!profiles.autoDeco);
    sw.setAttribute('aria-checked', profiles.autoDeco ? 'true' : 'false');
  }
  const count = $('daily-deco-count');
  if (count) count.textContent = `${Object.keys(profiles.contacts).length} 位联系人`;
}
export async function toggleDailyAutoDeco() {
  const profiles = await ensureDailyProfiles();
  profiles.autoDeco = !profiles.autoDeco;
  await saveProfiles(profiles);
  await renderDailySettings();
  toast(profiles.autoDeco ? '已开启自动更换装饰' : '已关闭自动更换装饰');
}
export async function shuffleContactDecos() {
  const profiles = await ensureDailyProfiles();
  const contacts = await getAllContacts();
  if (!contacts.length) { toast('还没有联系人'); return; }
  const today = dayKey(now());
  for (const c of contacts) {
    const cp = profiles.contacts[c.id];
    if (!cp) continue;
    cp.decoId = randomDecoExcept(cp.decoId);
    cp.decoDay = today;
  }
  await saveProfiles(profiles);
  await renderDailySettings();
  toast('已为联系人换一批装饰');
}
// 由周期检查 / 回到前台调用
export async function refreshDailyFeed() {
  const changed = await ensureDailyFeed();
  if (changed && state.lastPage === 'page-daily') await renderDailyPage();
  return changed;
}
