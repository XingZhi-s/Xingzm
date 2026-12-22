// 日常社区：动态流 + 主页装扮 + 三种互动可见性
// 联系人内容零预设：动态、评论、装饰全部来自用户自建内容库 / 字卡库
// 依赖：01-state.js / 02-core.js / 03-data.js / 17-background.js
import { state, uid } from './01-state.js';
import { $, compressImageWebp, dbDel, dbGet, dbPut, escapeHtml, formatTime, now, pick, randInt, toast } from './02-core.js';
import { applyNickname, getAllContacts, getMe, openPage } from './03-data.js';
import { notifyInteraction } from './17-background.js';

const FEED_KEY = 'daily_feed_v1';
const PROFILE_KEY = 'daily_profiles_v1';
const CONTENT_LIB_KEY = 'daily_content_libs_v1';
const LEGACY_CONTENT_LIB_KEY = 'daily_content_lib_v1';
const DECO_LIB_KEY = 'daily_deco_lib_v1';
const MODE_PUBLIC = 'public';
const MODE_PRIVATE = 'private';
const MODE_SELECTED = 'selected';
const MAX_POSTS = 80;
const CONTENT_LIB_MAX = 240;
const DECO_LIB_MAX = 60;
const MY_BIO_DEFAULT = '把日子过成喜欢的样子。';
const DEFAULT_POST_CHANCE = 30;
const DEFAULT_POST_MAX = 2;
// 我与单个联系人针对同一条动态的互动上限（含联系人的评论与回复，跨天不重置）
const PAIR_POST_LIMIT = 30;
// 单条动态默认折叠的互动条数
const COMMENT_COLLAPSE = 3;

// 仅用于「我的主页」的主题色装饰；联系人主页只使用用户上传的装饰库
const MY_DECOS = [
  { id: '1', name: '晨雾' },
  { id: '2', name: '暮光' },
  { id: '3', name: '水波' },
  { id: '4', name: '斜纹' },
  { id: '5', name: '圆点' },
  { id: '6', name: '光晕' },
  { id: '7', name: '格纹' },
  { id: '8', name: '山影' }
];

function dayKey(d) {
  const t = new Date(d || now());
  return `${t.getFullYear()}-${t.getMonth() + 1}-${t.getDate()}`;
}
function clamp(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}
function myDecoOf(id) {
  const key = String(id || '');
  return MY_DECOS.find(d => d.id === key) || MY_DECOS[0];
}
function shuffleArr(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = randInt(0, i); const t = a[i]; a[i] = a[j]; a[j] = t; }
  return a;
}
// 我与某位联系人针对同一条动态的互动条数：Ta 的评论 + 我在 Ta 动态下的评论 / 回复
function pairPostCount(post, cid, name = '') {
  let n = 0;
  const authorId = (post.author && post.author.id) || '';
  for (const cm of post.comments || []) {
    if (cm.cid === cid) n++;
    else if (cm.cid === 'me' && (authorId === cid || (name && cm.replyToName === name))) n++;
  }
  return n;
}
// 上限用「累计计数」保证评论被截断后也不会重新放开
function pairUsedCount(post, cid, name = '') {
  const stored = Number(post.pairCounts && post.pairCounts[cid]) || 0;
  return Math.max(stored, pairPostCount(post, cid, name));
}
function bumpPairCount(post, cid) {
  if (!cid) return;
  post.pairCounts = post.pairCounts || {};
  post.pairCounts[cid] = (Number(post.pairCounts[cid]) || 0) + 1;
}

/* ============ 动态数据 ============ */
function normalizeFeed(rec) {
  let mode = MODE_PUBLIC;
  if (rec && rec.mode === MODE_PRIVATE) mode = MODE_PRIVATE;
  else if (rec && rec.mode === MODE_SELECTED) mode = MODE_SELECTED;
  const feed = {
    mode,
    visibleIds: rec && Array.isArray(rec.visibleIds) ? rec.visibleIds.filter(x => typeof x === 'string') : [],
    posts: rec && Array.isArray(rec.posts) ? rec.posts : [],
    lastPostDay: rec && rec.lastPostDay && typeof rec.lastPostDay === 'object' ? rec.lastPostDay : {}
  };
  for (const p of feed.posts) {
    p.likes = Array.isArray(p.likes) ? p.likes : [];
    p.comments = Array.isArray(p.comments) ? p.comments : [];
    p.pending = Array.isArray(p.pending) ? p.pending : [];
    p.pairCounts = p.pairCounts && typeof p.pairCounts === 'object' ? p.pairCounts : {};
    p.image = typeof p.image === 'string' ? p.image : '';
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
  await dbPut('meta', {
    k: FEED_KEY,
    mode: feed.mode,
    visibleIds: feed.visibleIds,
    posts: feed.posts,
    lastPostDay: feed.lastPostDay
  });
}

/* ============ 内容库 / 装饰库（默认全空） ============ */
function normalizeLib(rec, type) {
  const items = rec && Array.isArray(rec.items) ? rec.items : [];
  return {
    items: items
      .filter(x => x && x.id)
      .map(x => type === 'image'
        ? { id: x.id, data: typeof x.data === 'string' ? x.data : '', ts: x.ts || 0 }
        : {
            id: x.id,
            type: x.type === 'image' ? 'image' : 'text',
            text: typeof x.text === 'string' ? x.text : '',
            data: typeof x.data === 'string' ? x.data : '',
            ts: x.ts || 0
          })
      .filter(x => type === 'image' ? !!x.data : (!!x.text || !!x.data))
  };
}
async function loadContentLibs() {
  let rec = null;
  try { rec = await dbGet('meta', CONTENT_LIB_KEY); } catch (e) { rec = null; }
  if (!rec) rec = await migrateLegacyContentLib();
  const src = rec && rec.libs && typeof rec.libs === 'object' ? rec.libs : {};
  const libs = {};
  for (const cid of Object.keys(src)) {
    const items = normalizeLib({ items: src[cid] }, 'content').items;
    if (items.length) libs[cid] = items;
  }
  return { libs };
}
async function saveContentLibs(all) {
  const libs = {};
  for (const cid of Object.keys(all.libs || {})) {
    const items = (all.libs[cid] || []).slice(0, CONTENT_LIB_MAX);
    if (items.length) libs[cid] = items;
  }
  await dbPut('meta', { k: CONTENT_LIB_KEY, libs });
}
// 旧版本只有一份全局内容库：升级后一次性分发给已有联系人，再删除旧记录
async function migrateLegacyContentLib() {
  let old = null;
  try { old = await dbGet('meta', LEGACY_CONTENT_LIB_KEY); } catch (e) { old = null; }
  const items = normalizeLib(old, 'content').items;
  const libs = {};
  if (items.length) {
    const contacts = await getAllContacts();
    for (const c of contacts) libs[c.id] = items.map(x => ({ ...x }));
  }
  const rec = { k: CONTENT_LIB_KEY, libs };
  await dbPut('meta', rec);
  if (old) { try { await dbDel('meta', LEGACY_CONTENT_LIB_KEY); } catch (e) {} }
  return rec;
}
async function loadContactContentLib(cid) {
  const all = await loadContentLibs();
  return { items: all.libs[cid] || [] };
}
async function saveContactContentLib(cid, lib) {
  const all = await loadContentLibs();
  all.libs[cid] = (lib.items || []).slice(0, CONTENT_LIB_MAX);
  await saveContentLibs(all);
}
async function loadDecoLib() {
  let rec = null;
  try { rec = await dbGet('meta', DECO_LIB_KEY); } catch (e) { rec = null; }
  return normalizeLib(rec, 'image');
}
async function saveDecoLib(lib) {
  await dbPut('meta', { k: DECO_LIB_KEY, items: lib.items.slice(0, DECO_LIB_MAX) });
}

/* ============ 主页资料与装扮 ============ */
function normalizeProfiles(rec) {
  const src = rec && typeof rec === 'object' ? rec : {};
  const me = src.me && typeof src.me === 'object' ? src.me : {};
  return {
    autoDeco: src.autoDeco !== false,
    postChance: src.postChance == null ? DEFAULT_POST_CHANCE : clamp(src.postChance, 0, 100),
    postMax: src.postMax == null ? DEFAULT_POST_MAX : clamp(src.postMax, 1, 5),
    me: {
      cover: typeof me.cover === 'string' ? me.cover : '',
      decoId: myDecoOf(me.decoId).id,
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
  await dbPut('meta', {
    k: PROFILE_KEY,
    autoDeco: p.autoDeco,
    postChance: p.postChance,
    postMax: p.postMax,
    me: p.me,
    contacts: p.contacts
  });
}
// 联系人装饰只从用户装饰库里分配；不写死任何装饰内容
async function ensureDailyProfiles(t = now()) {
  const profiles = await loadProfiles();
  const contacts = await getAllContacts();
  const decoLib = await loadDecoLib();
  const validIds = new Set(decoLib.items.map(x => x.id));
  const today = dayKey(t);
  let changed = false;
  for (const c of contacts) {
    let cp = profiles.contacts[c.id];
    if (!cp || typeof cp !== 'object') {
      cp = {};
      profiles.contacts[c.id] = cp;
      changed = true;
    }
    if (cp.decoId && !validIds.has(cp.decoId)) { cp.decoId = ''; changed = true; }
    if (!cp.decoId && decoLib.items.length) { cp.decoId = pick(decoLib.items).id; changed = true; }
    if (cp.decoDay !== today) {
      cp.decoDay = today;
      changed = true;
      if (profiles.autoDeco && decoLib.items.length > 1 && Math.random() < 0.35) {
        const others = decoLib.items.filter(x => x.id !== cp.decoId);
        if (others.length) cp.decoId = pick(others).id;
      }
    }
  }
  if (changed) await saveProfiles(profiles);
  return profiles;
}

/* ============ 可见性 ============ */
// 联系人视角：能否看到某条动态
function contactSeesPost(post, cid, feed) {
  const authorId = post.author && post.author.id;
  if (!authorId) return false;
  if (authorId === cid) return true;
  if (authorId === 'me') {
    // 我的动态：公开 / 互不可见时所有联系人可见；仅谁可见时只对选中的人可见
    return feed.mode === MODE_SELECTED ? feed.visibleIds.includes(cid) : true;
  }
  if (feed.mode === MODE_PUBLIC) return true;
  if (feed.mode === MODE_SELECTED) {
    return feed.visibleIds.includes(authorId) && feed.visibleIds.includes(cid);
  }
  return false;
}

/* ============ 互动调度：模拟真人的延迟与间隔 ============ */
function contactCardTexts(c) {
  return (c.cardGroups || [])
    .flatMap(g => g.cards || [])
    .map(x => (x && x.content) || '')
    .filter(Boolean);
}
async function pickCommentText(c) {
  const cards = contactCardTexts(c);
  if (!cards.length) return '';
  return await applyNickname(pick(cards), c);
}
async function buildInteraction(c, at) {
  const text = await pickCommentText(c);
  return {
    id: uid(),
    cid: c.id,
    name: c.name,
    avatar: c.avatar || '',
    action: text && Math.random() < 0.62 ? 'comment' : 'like',
    text,
    replyToName: '',
    at
  };
}
// 我发布动态后，能看到的联系人陆续点赞 / 评论
async function scheduleInteractions(feed, post, contacts, t = now()) {
  const eligible = contacts.filter(c => contactSeesPost(post, c.id, feed));
  if (!eligible.length) return;
  const n = Math.min(eligible.length, randInt(1, 3));
  const picked = shuffleArr(eligible).slice(0, n);
  let at = t;
  for (let i = 0; i < picked.length; i++) {
    const c = picked[i];
    at += i === 0 ? randInt(10, 55) * 1000 : randInt(3, 16) * 60 * 1000;
    post.pending.push(await buildInteraction(c, at));
  }
  post.pending = post.pending.slice(-8);
}
// 联系人发布动态后，其他能看到的联系人产生少量互动
async function scheduleContactReactions(feed, post, contacts, t) {
  const eligible = contacts.filter(c => c.id !== post.author.id && contactSeesPost(post, c.id, feed));
  if (!eligible.length || Math.random() > 0.6) return;
  const n = Math.min(eligible.length, randInt(1, 2));
  const picked = shuffleArr(eligible).slice(0, n);
  let at = post.ts;
  for (const c of picked) {
    at += randInt(5, 90) * 60 * 1000;
    const item = await buildInteraction(c, Math.min(t, at));
    if (item.at <= t) applyInteraction(feed, post, item);
    else post.pending.push(item);
  }
  post.pending = post.pending.slice(-8);
}
function applyInteraction(feed, post, item) {
  if (!contactSeesPost(post, item.cid, feed)) return '';
  const mine = !!(post.author && post.author.id === 'me');
  if (item.action === 'like') {
    if (!post.likes.some(x => x.cid === item.cid)) {
      post.likes.push({ cid: item.cid, name: item.name, avatar: item.avatar, ts: now() });
      return mine ? '赞了你的动态' : '';
    }
    return '';
  }
  const text = (item.text || '').trim();
  if (!text) return '';
  if (pairUsedCount(post, item.cid, item.name) >= PAIR_POST_LIMIT) return '';
  let replyToName = '';
  if (item.action === 'reply') {
    replyToName = item.replyToName || '我';
  } else if (feed.mode === MODE_PUBLIC && post.comments.length && Math.random() < 0.4) {
    const target = pick(post.comments);
    if (target && target.name && target.name !== item.name) replyToName = target.name;
  }
  post.comments.push({
    id: item.id || uid(),
    cid: item.cid,
    name: item.name,
    avatar: item.avatar,
    text,
    ts: now(),
    replyToName
  });
  bumpPairCount(post, item.cid);
  post.comments = post.comments.slice(-40);
  return mine ? '评论了你的动态：' + text : '';
}
function settlePending(feed, t) {
  let changed = false;
  for (const post of feed.posts) {
    if (!post.pending.length) continue;
    const remain = [];
    for (const item of post.pending) {
      if ((item.at || 0) > t) { remain.push(item); continue; }
      const msg = applyInteraction(feed, post, item);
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

/* ============ 按天随机发布 ============ */
export async function ensureDailyFeed(t = now()) {
  const feed = await loadFeed();
  state._dailyMode = feed.mode;
  const contacts = await getAllContacts();
  const profiles = await loadProfiles();
  const contentLibs = await loadContentLibs();
  let changed = settlePending(feed, t);
  const today = dayKey(t);
  const chance = clamp(profiles.postChance, 0, 100);
  const maxCount = clamp(profiles.postMax, 1, 5);
  const dayStart = new Date(t);
  dayStart.setHours(0, 0, 0, 0);
  const startMs = dayStart.getTime();
  for (const c of contacts) {
    // 首次记录到某位联系人：当天不发布，避免「刚添加就发」
    if (!feed.lastPostDay[c.id]) {
      feed.lastPostDay[c.id] = today;
      changed = true;
      continue;
    }
    if (feed.lastPostDay[c.id] === today) continue;
    feed.lastPostDay[c.id] = today;
    changed = true;
    const lib = contentLibs.libs[c.id] || [];
    if (!lib.length) continue;
    if (Math.random() * 100 >= chance) continue;
    const count = randInt(1, maxCount);
    for (let i = 0; i < count; i++) {
      const item = pick(lib);
      if (!item) break;
      const span = Math.max(1, Math.floor((t - startMs) / 1000));
      const ts = Math.min(t, startMs + randInt(0, span) * 1000);
      const post = {
        id: uid(),
        author: { id: c.id, name: c.name, avatar: c.avatar || '' },
        content: item.type === 'image' ? '' : item.text,
        image: item.type === 'image' ? item.data : '',
        ts,
        likes: [],
        comments: [],
        pending: []
      };
      feed.posts.push(post);
      await scheduleContactReactions(feed, post, contacts, t);
    }
  }
  if (changed) await saveFeed(feed);
  return changed;
}

/* ============ 页面渲染 ============ */
function modeLabel(feed) {
  if (feed.mode === MODE_PRIVATE) return '互不可见';
  if (feed.mode === MODE_SELECTED) return `仅 ${feed.visibleIds.length} 人可见`;
  return '公开可见';
}
function postModeLabel(post, feed) {
  if (feed.mode !== MODE_SELECTED) return modeLabel(feed);
  const authorId = post.author && post.author.id;
  if (authorId !== 'me' && !feed.visibleIds.includes(authorId)) return '仅自己可见';
  return `仅 ${feed.visibleIds.length} 人可见`;
}
function modeDesc(feed) {
  if (feed.mode === MODE_PRIVATE) return '互不可见：每位联系人的评论与互动只有你能看到，他们彼此看不到对方发的动态。';
  if (feed.mode === MODE_SELECTED) return `仅谁可见：只有你选中的 ${feed.visibleIds.length} 位联系人之间能互相看到动态，也能看到你的动态。`;
  return '公开可见：所有联系人的动态与互动互相可见，像一个小社区。';
}
function avatarOf(a) {
  return a && a.avatar ? a.avatar : '';
}
function visibleComments(post, feed) {
  const list = post.comments || [];
  if (feed.mode !== MODE_SELECTED) return list;
  return list.filter(cm => cm.cid === 'me' || contactSeesPost(post, cm.cid, feed));
}
function visibleLikes(post, feed) {
  const list = post.likes || [];
  if (feed.mode !== MODE_SELECTED) return list;
  return list.filter(x => x.cid === 'me' || contactSeesPost(post, x.cid, feed));
}
function isCommentsExpanded(postId) {
  return !!(state._dailyExpanded && state._dailyExpanded.has(postId));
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
function postHtml(post, feed, myAvatar = '') {
  const isMe = !!(post.author && post.author.id === 'me');
  const authorName = isMe ? '我' : (post.author && post.author.name) || '联系人';
  const authorAvatar = isMe ? myAvatar : avatarOf(post.author);
  const authorId = (post.author && post.author.id) || '';
  const likes = visibleLikes(post, feed);
  const comments = visibleComments(post, feed);
  const likeNames = likes.map(x => x.name).filter(Boolean);
  let likeHtml = '';
  if (likeNames.length) {
    if (feed.mode === MODE_PRIVATE) {
      likeHtml = `<div class="daily-likes daily-likes-private">${likeNames.map(n => `<span class="daily-like-chip"><svg class="i i-sm"><use href="#icon-lock"/></svg>${escapeHtml(n)}</span>`).join('')}<span class="daily-private-note">仅你可见</span></div>`;
    } else {
      likeHtml = `<div class="daily-likes"><svg class="i i-sm"><use href="#icon-heart"/></svg><span>${escapeHtml(likeNames.join('、'))} 赞了</span></div>`;
    }
  }
  let commentsHtml = '';
  const commentTotal = comments.length;
  const expanded = isCommentsExpanded(post.id);
  const shownComments = commentTotal > COMMENT_COLLAPSE && !expanded ? comments.slice(-COMMENT_COLLAPSE) : comments;
  if (feed.mode === MODE_PRIVATE) {
    const groups = new Map();
    for (const cm of shownComments) {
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
    commentsHtml = shownComments.map(commentRowHtml).join('');
  }
  const commentToggleHtml = commentTotal > COMMENT_COLLAPSE
    ? `<button class="daily-comments-toggle" type="button" onclick="toggleDailyComments('${escapeHtml(post.id)}')">${expanded ? '收起互动' : `展开全部 ${commentTotal} 条互动`}</button>`
    : '';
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
    ${post.content ? `<div class="daily-content">${escapeHtml(post.content).replace(/\n/g, '<br>')}</div>` : ''}
    ${post.image ? `<img class="daily-media" src="${escapeHtml(post.image)}" alt="">` : ''}
    ${likeHtml}
    <div class="daily-actions-row">
      <button class="daily-action${myLike ? ' on' : ''}" onclick="toggleDailyLike('${escapeHtml(post.id)}')">
        <svg class="i i-sm"><use href="#icon-heart"/></svg>${myLike ? '已赞' : '赞'}
      </button>
      <button class="daily-action" onclick="toggleDailyCommentBox('${escapeHtml(post.id)}')">
        <svg class="i i-sm"><use href="#icon-chat"/></svg>${comments.length} 条互动
      </button>
      <span class="daily-mode-badge">${postModeLabel(post, feed)}</span>
    </div>
    <div class="daily-comment-box hide" id="daily-comment-box-${escapeHtml(post.id)}">
      <input class="input" id="daily-comment-input-${escapeHtml(post.id)}" placeholder="写一句回应…" onkeydown="if(event.key==='Enter'){sendDailyComment('${escapeHtml(post.id)}')}">
      <button class="btn daily-comment-send" type="button" onclick="sendDailyComment('${escapeHtml(post.id)}')">发送</button>
    </div>
    ${commentsHtml ? `<div class="daily-comments">${commentsHtml}</div>` : ''}
    ${commentToggleHtml}
  </div>`;
}
export async function renderDailyPage() {
  const feed = await loadFeed();
  state._dailyMode = feed.mode;
  const me = await getMe();
  const meAvatar = me.avatar || '';
  const av = $('daily-me-avatar');
  if (av) av.src = meAvatar;
  const desc = $('daily-mode-desc');
  if (desc) desc.textContent = modeDesc(feed);
  const list = $('daily-list');
  if (list) {
    const posts = feed.posts.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
    list.innerHTML = posts.length
      ? posts.map(p => postHtml(p, feed, meAvatar)).join('')
      : `<div class="empty daily-empty">还没有动态</div>`;
  }
}
export async function openDailyPage() {
  openPage('page-daily');
  await ensureDailyFeed();
  await renderDailyPage();
}
export async function setDailyMode(mode) {
  const feed = await loadFeed();
  if (mode === MODE_PRIVATE) feed.mode = MODE_PRIVATE;
  else if (mode === MODE_SELECTED) feed.mode = MODE_SELECTED;
  else feed.mode = MODE_PUBLIC;
  state._dailyMode = feed.mode;
  await saveFeed(feed);
  await renderDailyPage();
  await renderDailySettings();
  const text = feed.mode === MODE_PRIVATE ? '已切换为互不可见'
    : feed.mode === MODE_SELECTED ? '已切换为仅谁可见' : '已切换为公开可见';
  toast(text);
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
    image: '',
    ts: now(),
    likes: [],
    comments: [],
    pending: []
  };
  const contacts = await getAllContacts();
  await scheduleInteractions(feed, post, contacts);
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
export function toggleDailyComments(postId) {
  if (!state._dailyExpanded) state._dailyExpanded = new Set();
  if (state._dailyExpanded.has(postId)) state._dailyExpanded.delete(postId);
  else state._dailyExpanded.add(postId);
  if (state.lastPage === 'page-daily-profile') renderDailyProfile();
  else renderDailyPage();
}
export async function sendDailyComment(postId) {
  const input = $('daily-comment-input-' + postId);
  if (!input) return;
  const text = input.value.trim();
  if (!text) { toast('先写点内容'); return; }
  const feed = await loadFeed();
  const post = feed.posts.find(p => p.id === postId);
  if (!post) return;
  // 我与该联系人在这条动态下的互动已达上限：不再追加（含对方回复）
  if (post.author && post.author.id !== 'me' && pairUsedCount(post, post.author.id, post.author.name) >= PAIR_POST_LIMIT) {
    toast(`这条动态下和 Ta 的互动已达 ${PAIR_POST_LIMIT} 条上限`);
    return;
  }
  const me = await getMe();
  post.comments.push({
    id: uid(), cid: 'me', name: me.name || '我', avatar: me.avatar || '', text, ts: now(), replyToName: ''
  });
  if (post.author && post.author.id !== 'me') bumpPairCount(post, post.author.id);
  post.comments = post.comments.slice(-40);
  input.value = '';
  // 联系人可能用字卡库里的内容回复我的留言
  if (post.author && post.author.id !== 'me') {
    const contacts = await getAllContacts();
    const author = contacts.find(c => c.id === post.author.id);
    const replyText = author ? await pickCommentText(author) : '';
    if (replyText && Math.random() < 0.7 && pairUsedCount(post, author.id, author.name) < PAIR_POST_LIMIT) {
      post.pending.push({
        id: uid(), cid: post.author.id, name: post.author.name, avatar: post.author.avatar || '',
        action: 'reply', text: replyText, replyToName: '我', at: now() + randInt(30, 300) * 1000
      });
    }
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
function myCoverHtml(decoId, cover) {
  const did = myDecoOf(decoId).id;
  return `<div class="daily-cover deco-tone-${did}" id="daily-profile-cover">${cover ? `<img src="${escapeHtml(cover)}" alt="">` : ''}</div>`;
}
function contactCoverHtml(data) {
  return `<div class="daily-cover" id="daily-profile-cover">${data ? `<img src="${escapeHtml(data)}" alt="">` : ''}</div>`;
}
export async function renderDailyProfile() {
  const cid = state._dailyProfileCid || 'me';
  const isMe = cid === 'me';
  const profiles = await ensureDailyProfiles();
  const feed = await loadFeed();
  const me = await getMe();
  let person;
  let decoData = '';
  if (isMe) {
    person = {
      id: 'me',
      name: me.name || '我',
      avatar: me.avatar || '',
      bio: profiles.me.bio || MY_BIO_DEFAULT,
      decoId: myDecoOf(profiles.me.decoId).id,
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
    const decoLib = await loadDecoLib();
    const item = decoLib.items.find(x => x.id === cp.decoId);
    decoData = item ? item.data : '';
    person = { id: c.id, name: c.name, avatar: c.avatar || '', decoId: cp.decoId || '' };
  }
  const posts = feed.posts
    .filter(p => p.author && p.author.id === person.id)
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const likeTotal = posts.reduce((s, p) => s + visibleLikes(p, feed).length, 0);
  const commentTotal = posts.reduce((s, p) => s + visibleComments(p, feed).length, 0);
  const title = $('daily-profile-title');
  if (title) title.textContent = isMe ? '我的主页' : `${person.name}的主页`;
  const body = $('daily-profile-body');
  if (!body) return;
  const meAvatar = me.avatar || '';
  const cover = isMe ? myCoverHtml(person.decoId, person.cover) : contactCoverHtml(decoData);
  const actions = isMe
    ? `<div class="daily-profile-actions">
        <button class="btn" type="button" onclick="document.getElementById('daily-cover-file').click()">更换封面</button>
        ${person.cover ? '<button class="btn btn-outline" type="button" onclick="dailyCoverReset()">恢复默认封面</button>' : ''}
      </div>`
    : '';
  const editCard = isMe
    ? `<div class="daily-profile-edit">
        <div class="section-title">我的简介</div>
        <textarea class="textarea" id="daily-bio-input" maxlength="60" placeholder="写一句介绍自己的话">${escapeHtml(person.bio)}</textarea>
        <button class="btn btn-ghost" style="width:100%;margin-top:8px;" type="button" onclick="dailySaveBio()">保存简介</button>
        <div class="section-title" style="margin-top:14px;">主页装饰 · ${escapeHtml(myDecoOf(person.decoId).name)}</div>
        <div class="daily-deco-picker">
          ${MY_DECOS.map(d => `<button class="daily-deco-swatch deco-tone-${d.id}${d.id === person.decoId ? ' active' : ''}" type="button" title="${escapeHtml(d.name)}" onclick="dailyPickDeco('${d.id}')"></button>`).join('')}
        </div>
        <div class="daily-profile-tip">装饰颜色会跟随主题色变化；上传封面后会优先显示你的封面图。</div>
      </div>`
    : '';
  body.innerHTML = `
    <div class="daily-profile-hero">
      ${cover}
      <img class="daily-profile-avatar" src="${escapeHtml(person.avatar)}" alt="">
    </div>
    <div class="daily-profile-info">
      <div class="daily-profile-name">${escapeHtml(person.name)}${isMe ? '<span class="daily-self-tag">我</span>' : ''}</div>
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
      ${posts.length ? posts.map(p => postHtml(p, feed, meAvatar)).join('') : '<div class="empty daily-empty">还没有发布动态</div>'}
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
  profiles.me.decoId = myDecoOf(id).id;
  await saveProfiles(profiles);
  await renderDailyProfile();
  toast('主页装饰已更新');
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
function libItemHtml(item) {
  return `<div class="daily-lib-item">
    ${item.type === 'image'
      ? `<img src="${escapeHtml(item.data)}" alt="">`
      : '<span class="daily-lib-type"><svg class="i i-sm"><use href="#icon-chat"/></svg></span>'}
    <div class="daily-lib-text">${item.type === 'image' ? '图片动态' : escapeHtml(item.text)}</div>
    <button class="daily-lib-del" type="button" onclick="dailyDeleteLibraryItem('${escapeHtml(item.id)}')" title="删除"><svg class="i i-sm"><use href="#icon-trash"/></svg></button>
  </div>`;
}
function decoListHtml(items) {
  if (!items.length) return '<div class="daily-lib-empty">装饰库还是空的，先上传一张图片吧</div>';
  return items.slice().reverse().map(item => `<div class="daily-deco-item">
    <img src="${escapeHtml(item.data)}" alt="">
    <button class="daily-deco-del" type="button" onclick="dailyDeleteDecoItem('${escapeHtml(item.id)}')" title="删除"><svg class="i i-sm"><use href="#icon-close"/></svg></button>
  </div>`).join('');
}
// 总设置：只保留可见性、我的主页、联系人主页，以及三个独立入口
export async function renderDailySettings() {
  const feed = await loadFeed();
  const profiles = await ensureDailyProfiles();
  const contacts = await getAllContacts();
  const contentLibs = await loadContentLibs();
  const decoLib = await loadDecoLib();
  const modeBox = $('daily-settings-mode');
  if (modeBox) {
    modeBox.querySelectorAll('[data-mode]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === feed.mode);
    });
  }
  const desc = $('daily-settings-mode-desc');
  if (desc) desc.textContent = modeDesc(feed);
  const picker = $('daily-visible-picker');
  if (picker) {
    picker.classList.toggle('hide', feed.mode !== MODE_SELECTED);
    if (contacts.length) {
      picker.innerHTML = '<div class="daily-picker-title">选择可见的联系人</div>' + contacts.map(c => {
        const on = feed.visibleIds.includes(c.id);
        return `<button type="button" class="daily-visible-chip${on ? ' on' : ''}" onclick="toggleDailyVisibleContact('${escapeHtml(c.id)}')">${escapeHtml(c.name)}</button>`;
      }).join('');
    } else {
      picker.innerHTML = '<div class="daily-lib-empty">还没有联系人</div>';
    }
  }
  const postDesc = $('daily-entry-post-desc');
  if (postDesc) postDesc.textContent = `${profiles.postChance}% · 每天最多 ${profiles.postMax} 条`;
  const libTotal = Object.keys(contentLibs.libs).reduce((s, cid) => s + contentLibs.libs[cid].length, 0);
  const libDesc = $('daily-entry-lib-desc');
  if (libDesc) libDesc.textContent = `${contacts.length} 位联系人 · ${libTotal} 条内容`;
  const decoCount = $('daily-deco-count');
  if (decoCount) decoCount.textContent = `${decoLib.items.length} 张`;
  const decoEntryDesc = $('daily-entry-deco-desc');
  if (decoEntryDesc) decoEntryDesc.textContent = `${decoLib.items.length} 张`;
  const sw = $('daily-auto-deco-switch');
  if (sw) {
    sw.classList.toggle('on', !!profiles.autoDeco);
    sw.setAttribute('aria-checked', profiles.autoDeco ? 'true' : 'false');
  }
}

/* ---- 联系人动态设置 ---- */
export function toggleDailyVisibleContact(cid) {
  (async () => {
    const feed = await loadFeed();
    const set = new Set(feed.visibleIds);
    if (set.has(cid)) set.delete(cid); else set.add(cid);
    feed.visibleIds = Array.from(set);
    await saveFeed(feed);
    await renderDailySettings();
  })();
}
export async function toggleDailyAutoDeco() {
  const profiles = await ensureDailyProfiles();
  profiles.autoDeco = !profiles.autoDeco;
  await saveProfiles(profiles);
  await renderDailySettings();
  toast(profiles.autoDeco ? '已开启自动更换装饰' : '已关闭自动更换装饰');
}
export async function shuffleContactDecos() {
  const decoLib = await loadDecoLib();
  if (!decoLib.items.length) { toast('装饰库还是空的'); return; }
  const profiles = await ensureDailyProfiles();
  const contacts = await getAllContacts();
  if (!contacts.length) { toast('还没有联系人'); return; }
  const today = dayKey(now());
  for (const c of contacts) {
    const cp = profiles.contacts[c.id];
    if (!cp) continue;
    const others = decoLib.items.filter(x => x.id !== cp.decoId);
    cp.decoId = pick(others.length ? others : decoLib.items).id;
    cp.decoDay = today;
  }
  await saveProfiles(profiles);
  await renderDailySettings();
  toast('已为联系人换一批装饰');
}
export function openDailyPostSettings() { openPage('page-daily-post-settings'); }
export function backFromDailyPostSettings() { openPage('page-daily-settings'); }
export async function renderDailyPostSettings() {
  const profiles = await ensureDailyProfiles();
  const chance = $('daily-post-chance');
  if (chance) chance.value = String(profiles.postChance);
  const chanceLabel = $('daily-post-chance-label');
  if (chanceLabel) chanceLabel.textContent = `${profiles.postChance}%`;
  const max = $('daily-post-max');
  if (max) max.value = String(profiles.postMax);
  const maxLabel = $('daily-post-max-label');
  if (maxLabel) maxLabel.textContent = `${profiles.postMax} 条`;
}
export function dailyPostChanceInput(el) {
  const label = $('daily-post-chance-label');
  if (label && el) label.textContent = `${clamp(el.value, 0, 100)}%`;
}
export function dailyPostMaxInput(el) {
  const label = $('daily-post-max-label');
  if (label && el) label.textContent = `${clamp(el.value, 1, 5)} 条`;
}
export async function dailySavePostSettings() {
  const chanceEl = $('daily-post-chance');
  const maxEl = $('daily-post-max');
  const profiles = await loadProfiles();
  if (chanceEl) profiles.postChance = clamp(chanceEl.value, 0, 100);
  if (maxEl) profiles.postMax = clamp(maxEl.value, 1, 5);
  await saveProfiles(profiles);
  toast('联系人发布设置已保存');
}

/* ---- 联系人动态内容库：先选联系人，再看 / 管理该联系人的内容 ---- */
function isLibGroupOpen(type) {
  return !state._dailyLibOpen || state._dailyLibOpen[type] !== false;
}
export function toggleDailyLibGroup(type) {
  state._dailyLibOpen = state._dailyLibOpen || { text: true, image: true };
  state._dailyLibOpen[type] = !isLibGroupOpen(type);
  renderDailyContentLib();
}
export async function openDailyContentLib() {
  state._dailyLibCid = '';
  openPage('page-daily-content-lib');
}
export function backFromDailyContentLib() {
  if (state._dailyLibCid) {
    state._dailyLibCid = '';
    renderDailyContentLib();
    return;
  }
  openPage('page-daily-settings');
}
export async function openDailyContentLibFor(cid) {
  state._dailyLibCid = cid || '';
  await renderDailyContentLib();
}
function libGroupHtml(type, items) {
  const open = isLibGroupOpen(type);
  const title = type === 'text' ? '文字内容' : '图片内容';
  const unit = type === 'text' ? '条' : '张';
  return `<div class="daily-lib-group">
    <button class="daily-lib-group-head" type="button" onclick="toggleDailyLibGroup('${type}')">
      <span>${title} <b>${items.length} ${unit}</b></span>
      <svg class="i i-sm daily-lib-group-arrow${open ? ' open' : ''}"><use href="#icon-chevron-right"/></svg>
    </button>
    ${open ? `<div class="daily-lib-list">${items.length ? items.slice().reverse().map(libItemHtml).join('') : `<div class="daily-lib-empty">还没有${title}，先添加吧</div>`}</div>` : ''}
  </div>`;
}
export async function renderDailyContentLib() {
  const title = $('daily-content-lib-title');
  const body = $('daily-content-lib-body');
  if (!body) return;
  const contacts = await getAllContacts();
  const cid = state._dailyLibCid || '';
  if (!cid) {
    if (title) title.textContent = '联系人动态内容库';
    const contentLibs = await loadContentLibs();
    body.innerHTML = contacts.length
      ? `<div class="list-section-title">选择联系人</div>
        <div class="setting-list">${contacts.map(c => {
          const count = (contentLibs.libs[c.id] || []).length;
          return `<div class="setting-item" onclick="openDailyContentLibFor('${escapeHtml(c.id)}')">
            <div class="setting-label"><span class="setting-icon"><svg class="i"><use href="#icon-user"/></svg></span><span>${escapeHtml(c.name)}</span></div>
            <span class="setting-arrow">${count} 条内容</span>
          </div>`;
        }).join('')}</div>
        <div class="daily-settings-note">每位联系人只从自己名下的内容库发布动态。先选择联系人，再添加文字或批量上传图片。</div>`
      : '<div class="empty">还没有联系人</div>';
    return;
  }
  const c = contacts.find(x => x.id === cid);
  if (!c) { state._dailyLibCid = ''; return renderDailyContentLib(); }
  if (title) title.textContent = `${c.name}的动态内容库`;
  const lib = await loadContactContentLib(cid);
  const texts = lib.items.filter(x => x.type !== 'image');
  const images = lib.items.filter(x => x.type === 'image');
  body.innerHTML = `<div class="setting-list" style="margin-bottom:14px;">
      <div class="setting-item" onclick="backFromDailyContentLib()">
        <div class="setting-label"><span class="setting-icon"><svg class="i"><use href="#icon-back"/></svg></span><span>返回联系人列表</span></div>
      </div>
    </div>
    <div class="daily-settings-card">
      <div class="daily-setting-label"><span>${escapeHtml(c.name)}的内容库</span><b>${lib.items.length} 条</b></div>
      <div class="daily-lib-input-row">
        <input class="input" id="daily-lib-input" maxlength="200" placeholder="输入一条 Ta 可以发的动态">
        <button class="btn" type="button" onclick="dailyAddLibraryText()">添加</button>
      </div>
      <div class="daily-lib-actions">
        <button class="btn btn-ghost" type="button" onclick="document.getElementById('daily-lib-file').click()">批量上传图片</button>
      </div>
      ${libGroupHtml('text', texts)}
      ${libGroupHtml('image', images)}
    </div>
    <div class="daily-settings-note">动态只从该联系人的内容库里随机取用，图片会自动压缩后再保存。</div>`;
}

/* ---- 联系人装饰库 ---- */
export function openDailyDecoLib() { openPage('page-daily-deco-lib'); }
export function backFromDailyDecoLib() { openPage('page-daily-settings'); }
export async function renderDailyDecoLib() {
  const lib = await loadDecoLib();
  const count = $('daily-deco-lib-count');
  if (count) count.textContent = `${lib.items.length} 张`;
  const list = $('daily-deco-lib-list');
  if (list) list.innerHTML = decoListHtml(lib.items);
}
export async function dailyAddDecoImage(input) {
  const files = input && input.files ? Array.from(input.files) : [];
  if (input) input.value = '';
  if (!files.length) return;
  const lib = await loadDecoLib();
  let added = 0;
  for (const file of files) {
    if (lib.items.length >= DECO_LIB_MAX) break;
    try {
      const data = await compressImageWebp(file, 900, 0.82);
      lib.items.push({ id: uid(), data, ts: now() });
      added++;
    } catch (e) {}
  }
  if (!added) { toast('图片处理失败'); return; }
  await saveDecoLib(lib);
  await ensureDailyProfiles();
  await renderDailyDecoLib();
  toast(`已加入 ${added} 张装饰`);
}
export async function dailyDeleteDecoItem(id) {
  const lib = await loadDecoLib();
  lib.items = lib.items.filter(x => x.id !== id);
  await saveDecoLib(lib);
  await ensureDailyProfiles();
  await renderDailyDecoLib();
  toast('已删除装饰');
}
export async function dailyAddLibraryText() {
  const cid = state._dailyLibCid;
  if (!cid) { toast('先选择联系人'); return; }
  const input = $('daily-lib-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) { toast('先输入一条内容'); return; }
  const lib = await loadContactContentLib(cid);
  if (lib.items.length >= CONTENT_LIB_MAX) { toast('内容库已满'); return; }
  lib.items.push({ id: uid(), type: 'text', text: text.slice(0, 200), data: '', ts: now() });
  await saveContactContentLib(cid, lib);
  input.value = '';
  await renderDailyContentLib();
  toast('已加入动态内容库');
}
export async function dailyUploadLibraryImage(input) {
  const cid = state._dailyLibCid;
  if (!cid) { toast('先选择联系人'); return; }
  const files = input && input.files ? Array.from(input.files) : [];
  if (input) input.value = '';
  if (!files.length) return;
  const lib = await loadContactContentLib(cid);
  let added = 0;
  for (const file of files) {
    if (lib.items.length >= CONTENT_LIB_MAX) break;
    try {
      const data = await compressImageWebp(file, 1080, 0.82);
      lib.items.push({ id: uid(), type: 'image', text: '', data, ts: now() });
      added++;
    } catch (e) {}
  }
  if (!added) { toast('图片处理失败'); return; }
  await saveContactContentLib(cid, lib);
  await renderDailyContentLib();
  toast(`已加入 ${added} 张图片`);
}
export async function dailyDeleteLibraryItem(id) {
  const cid = state._dailyLibCid;
  if (!cid) return;
  const lib = await loadContactContentLib(cid);
  lib.items = lib.items.filter(x => x.id !== id);
  await saveContactContentLib(cid, lib);
  await renderDailyContentLib();
  toast('已删除');
}
// 由周期检查 / 回到前台调用
export async function refreshDailyFeed() {
  const changed = await ensureDailyFeed();
  if (changed && state.lastPage === 'page-daily') await renderDailyPage();
  return changed;
}
