// 群聊：群员从已有联系人中选择；我在群里发言后由随机指派的群员接话
// 群员在群内的昵称 / 头像单独保存在群数据中，不影响其联系人资料
import { DEFAULT_AVATAR, state, uid } from './01-state.js';
import { $, closeModal, compressImage, dbGet, dbPut, escapeHtml, formatTime, now, pick, playSendSound, randInt, showModal, toast } from './02-core.js';
import { applyNickname, getAllContacts, getContact, getCurrentReplyRate, getMe, openPage, renderContacts } from './03-data.js';
import { getStickerReplyRate, pickReplyCount } from './04-chat.js';

const GROUPS_KEY = 'groups_v1';

async function loadGroups() {
  const rec = await dbGet('meta', GROUPS_KEY);
  return (rec && Array.isArray(rec.list)) ? rec.list : [];
}
// 供联系人列表混排展示：群聊与普通联系人显示在同一个列表里
window.__loadGroupsForList = loadGroups;

async function persistGroups(list) {
  await dbPut('meta', { k: GROUPS_KEY, list });
}
// 群数据串行写入，避免多个回复定时器同时读改写导致丢失
let _groupChain = Promise.resolve();
function groupTask(fn) {
  _groupChain = _groupChain.then(fn).catch(e => { console.warn('群聊任务失败：', e); });
  return _groupChain;
}
function effectiveMember(m, contacts) {
  const c = contacts.find(x => x.id === m.contactId);
  return {
    contactId: m.contactId,
    name: (m.nickname || '').trim() || (c ? c.name : '已删除联系人'),
    avatar: m.avatar || (c ? c.avatar : '') || DEFAULT_AVATAR,
    contact: c || null,
  };
}
function msgPreview(m) {
  if (!m) return '';
  if (m.type === 'sticker') return '[表情包]';
  if (m.type === 'image') return '[图片]';
  return String(m.content || '').replace(/\s+/g, ' ').slice(0, 40);
}
function groupLastAt(g) {
  const last = (g.messages || [])[g.messages.length - 1];
  return last ? (last.time || 0) : (g.createdAt || 0);
}

/* ============ 群列表 ============ */
export function openGroupsPage() {
  openPage('page-groups');
  renderGroupsPage();
}
export function backFromGroups() {
  openPage('page-love');
}
export async function renderGroupsPage() {
  const box = $('group-list');
  if (!box) return;
  const groups = await loadGroups();
  const contacts = await getAllContacts();
  if (!groups.length) {
    box.innerHTML = `<div class="empty">还没有群聊，点击右上角 ＋ 创建</div>`;
    return;
  }
  groups.sort((a, b) => groupLastAt(b) - groupLastAt(a));
  box.innerHTML = groups.map(g => {
    const last = (g.messages || [])[g.messages.length - 1];
    let who = '';
    if (last) {
      if (last.from === 'me') who = '我：';
      else {
        const m = (g.members || []).find(x => x.contactId === last.contactId);
        who = (m ? effectiveMember(m, contacts).name : '') + '：';
      }
    }
    const badge = g.unread ? `<span class="g-badge">${g.unread > 99 ? '99+' : g.unread}</span>` : '';
    return `<div class="group-row" onclick="openGroupChat('${escapeHtml(g.id)}')">
      <div class="g-avatar"><svg class="i"><use href="#icon-group"/></svg></div>
      <div class="g-info">
        <div class="g-name">${escapeHtml(g.name || '群聊')}</div>
        <div class="g-preview">${escapeHtml(who + msgPreview(last)) || '还没有消息'}</div>
      </div>
      <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex-shrink:0;">
        <span style="font-size:11px;color:var(--text-secondary);">${last ? formatTime(last.time) : ''}</span>
        ${badge}
      </div>
    </div>`;
  }).join('');
}

/* ============ 创建群聊 ============ */
export async function createGroupDialog() {
  const contacts = await getAllContacts();
  if (!contacts.length) return toast('请先创建联系人');
  const body = `<div class="form-row">
      <label class="form-label">群名称</label>
      <input class="input" id="group-new-name" placeholder="例如：周末小分队">
    </div>
    <div class="form-row">
      <label class="form-label">选择群员（来自已有联系人）</label>
      <div style="display:flex;flex-direction:column;gap:6px;max-height:46vh;overflow-y:auto;">
        ${contacts.map(c => `<label class="cs-row" style="cursor:pointer;gap:10px;">
          <span class="cs-label" style="display:flex;align-items:center;gap:8px;min-width:0;">
            <img class="avatar" style="width:32px;height:32px;" src="${escapeHtml(c.avatar || DEFAULT_AVATAR)}" alt="">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(c.name)}</span>
          </span>
          <input type="checkbox" class="group-pick" value="${escapeHtml(c.id)}" style="width:18px;height:18px;accent-color:var(--theme-color);">
        </label>`).join('')}
      </div>
    </div>`;
  showModal('创建群聊', body, [
    { label: '取消', cls: 'btn-outline', onClick: closeModal },
    { label: '创建', cls: 'btn', onClick: async () => {
      const name = ($('group-new-name') ? $('group-new-name').value : '').trim() || '群聊';
      const ids = Array.from(document.querySelectorAll('.group-pick:checked')).map(x => x.value);
      if (!ids.length) return toast('请至少选择一位群员');
      const g = {
        id: uid(), name, createdAt: now(),
        members: ids.map(id => ({ contactId: id, nickname: '', avatar: '' })),
        messages: [], pending: [], unread: 0,
      };
      const groups = await loadGroups();
      groups.push(g);
      await persistGroups(groups);
      closeModal();
      renderGroupsPage();
      renderContacts();
      openGroupChat(g.id);
      toast('群聊已创建');
    } }
  ]);
}

/* ============ 群会话 ============ */
export async function openGroupChat(gid) {
  state.currentGroupId = gid;
  openPage('page-group-chat');
  await groupTask(async () => {
    const groups = await loadGroups();
    const g = groups.find(x => x.id === gid);
    if (!g) return;
    g.unread = 0;
    await persistGroups(groups);
  });
  await processGroupPending(gid);
  await renderGroupChat(true);
}
export async function backFromGroupChat() {
  state.currentGroupId = null;
  // 群聊与联系人同列表展示：手机端回联系人列表，电脑端回右侧聊天区
  const isDesktop = window.matchMedia && window.matchMedia('(min-width: 900px)').matches;
  openPage(isDesktop ? 'page-chat' : 'page-love');
  renderContacts();
}
export async function renderGroupChat(scrollBottom = false) {
  const box = $('group-chat-messages');
  if (!box) return;
  const gid = state.currentGroupId;
  const groups = await loadGroups();
  const g = groups.find(x => x.id === gid);
  if (!g) return;
  const contacts = await getAllContacts();
  const me = await getMe();
  $('group-chat-name').textContent = g.name || '群聊';
  $('group-chat-sub').textContent = `${(g.members || []).length} 位群员`;
  const view = new Map((g.members || []).map(m => {
    const v = effectiveMember(m, contacts);
    return [m.contactId, v];
  }));
  const msgById = new Map((g.messages || []).map(m => [m.id, m]));
  const html = (g.messages || []).map(m => {
    const isMe = m.from === 'me';
    const mv = !isMe ? view.get(m.contactId) : null;
    const avatar = isMe ? (me.avatar || DEFAULT_AVATAR) : (mv ? mv.avatar : DEFAULT_AVATAR);
    const name = isMe ? '我' : (mv ? mv.name : '联系人');
    const content = m.type === 'sticker'
      ? `<img src="${escapeHtml(m.content)}" alt="">`
      : escapeHtml(m.content || '').replace(/\n/g, '<br>');
    let quote = '';
    if (m.replyTo && msgById.has(m.replyTo)) {
      const ref = msgById.get(m.replyTo);
      const refName = ref.from === 'me' ? '我' : ((view.get(ref.contactId) || {}).name || '联系人');
      quote = `<div class="gmsg-quote">${escapeHtml(refName)}：${escapeHtml(msgPreview(ref))}</div>`;
    }
    return `<div class="gmsg-row${isMe ? ' me' : ''}">
      <img class="gmsg-avatar" src="${escapeHtml(avatar)}" alt="">
      <div class="gmsg-col">
        ${isMe ? '' : `<div class="gmsg-name">${escapeHtml(name)}</div>`}
        <div class="gmsg-bubble">${quote}${content}</div>
        <div class="gmsg-time">${formatTime(m.time)}</div>
      </div>
    </div>`;
  }).join('');
  box.innerHTML = html || `<div class="empty" style="padding:40px 10px;">还没有消息，先在群里说一句吧</div>`;
  if (scrollBottom) setTimeout(() => { box.scrollTop = box.scrollHeight; }, 30);
}
export function onGroupChatKeydown(e) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendGroupMessage();
  }
}
export async function sendGroupMessage() {
  const input = $('group-chat-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  const gid = state.currentGroupId;
  if (!gid) return;
  input.value = '';
  input.style.height = 'auto';
  playSendSound();
  await groupTask(async () => {
    const groups = await loadGroups();
    const g = groups.find(x => x.id === gid);
    if (!g) return;
    const t = now();
    g.messages = g.messages || [];
    g.messages.push({ id: uid(), from: 'me', type: 'text', content: text, time: t, replyTo: null });
    g.messages.sort((a, b) => (a.time || 0) - (b.time || 0));
    // 随机指派 1–3 位不同群员接话
    const members = g.members || [];
    const n = Math.min(members.length, randInt(1, 3));
    const shuffled = members.slice();
    for (let i = shuffled.length - 1; i > 0; i--) { const j = randInt(0, i); const tmp = shuffled[i]; shuffled[i] = shuffled[j]; shuffled[j] = tmp; }
    g.pending = g.pending || [];
    let delay = 0;
    for (let i = 0; i < n; i++) {
      delay += randInt(1200, 3200);
      g.pending.push({ id: uid(), contactId: shuffled[i].contactId, at: t + delay });
    }
    await persistGroups(groups);
  });
  await renderGroupChat(true);
  // 到点生成回复（页面关闭时由周期补算兜底）
  setTimeout(() => { processGroupPending(gid); }, 800);
}
// 处理某群的到点回复
export async function processGroupPending(gid) {
  let sent = 0;
  let nextAt = 0;
  await groupTask(async () => {
    const groups = await loadGroups();
    const g = groups.find(x => x.id === gid);
    if (!g || !Array.isArray(g.pending) || !g.pending.length) return;
    const t = now();
    const remain = [];
    g.messages = g.messages || [];
    for (const p of g.pending) {
      if ((p.at || 0) > t) { remain.push(p); continue; }
      const c = await getContact(p.contactId);
      if (!c) continue;
      // 沿用联系人各自的状态概率：未命中则不接话
      const rate = getCurrentReplyRate(c);
      if (Math.random() * 100 >= rate) continue;
      const cards = (c.cardGroups || []).flatMap(gr => (gr.cards || []).map(x => x.content)).filter(Boolean);
      const stickers = c.stickers || [];
      if (!cards.length && !stickers.length) continue;
      const stickerRate = getStickerReplyRate(c);
      const cnt = Math.max(1, pickReplyCount(c));
      const base = Math.min(p.at || t, t);
      for (let i = 0; i < cnt; i++) {
        const wantSticker = stickers.length > 0 && Math.random() * 100 < stickerRate;
        let type = 'text', content = '';
        if (wantSticker) { type = 'sticker'; content = pick(stickers).data; }
        else if (cards.length) { type = 'text'; content = await applyNickname(pick(cards), c); }
        else if (stickers.length) { type = 'sticker'; content = pick(stickers).data; }
        else continue;
        let replyTo = null;
        if (g.messages.length && Math.random() < 0.5) replyTo = pick(g.messages).id;
        const time = Math.min(t, base + i * randInt(1000, 3000));
        g.messages.push({ id: uid(), from: 'member', contactId: p.contactId, type, content, time, replyTo });
        sent++;
      }
    }
    g.pending = remain;
    g.messages.sort((a, b) => (a.time || 0) - (b.time || 0));
    if (remain.length) nextAt = Math.min(...remain.map(p => p.at || 0));
    if (sent) {
      const page = $('page-group-chat');
      const viewing = state.currentGroupId === gid && page && page.classList.contains('active');
      if (!viewing) g.unread = (g.unread || 0) + sent;
    }
    await persistGroups(groups);
  });
  if (sent) {
    const page = $('page-group-chat');
    if (state.currentGroupId === gid && page && page.classList.contains('active')) await renderGroupChat(true);
    if (state.lastPage === 'page-groups') renderGroupsPage();
    // 群里的新消息同步刷新联系人列表里的群消息预览
    renderContacts();
  }
  // 还有未到点的回复：在最近一条到期时再处理一次，避免只能等周期检查
  if (nextAt) {
    setTimeout(() => { processGroupPending(gid); }, Math.max(300, nextAt - now() + 150));
  }
  return sent;
}
// 周期 / 启动 / 切回前台：处理所有群的到点回复
export async function processAllGroupPending() {
  const groups = await loadGroups();
  for (const g of groups) {
    if (g.pending && g.pending.length) await processGroupPending(g.id);
  }
}

/* ============ 群设置（群名 / 群昵称 / 群头像） ============ */
async function renderGroupSettingsModal() {
  const gid = state.currentGroupId;
  const groups = await loadGroups();
  const g = groups.find(x => x.id === gid);
  if (!g) return;
  const contacts = await getAllContacts();
  const rows = (g.members || []).map((m, i) => {
    const c = contacts.find(x => x.id === m.contactId);
    const v = effectiveMember(m, contacts);
    return `<div class="cs-row" style="gap:10px;align-items:center;">
      <img class="avatar" style="width:40px;height:40px;flex-shrink:0;" src="${escapeHtml(v.avatar)}" alt="">
      <div style="flex:1;min-width:0;">
        <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">${escapeHtml(c ? c.name : '联系人已删除')}</div>
        <input class="input group-member-nick" data-cid="${escapeHtml(m.contactId)}" value="${escapeHtml(m.nickname || '')}" placeholder="群昵称（留空用联系人名字）" style="min-height:36px;">
      </div>
      <button type="button" class="btn-outline btn" style="min-height:34px;padding:6px 12px;flex-shrink:0;" onclick="groupPickMemberAvatar(${i})">换头像</button>
    </div>`;
  }).join('');
  const body = `<div class="form-row">
      <label class="form-label">群名称</label>
      <input class="input" id="group-edit-name" value="${escapeHtml(g.name || '')}">
    </div>
    <div class="form-row">
      <label class="form-label">群员（群昵称与群头像只作用于本群）</label>
      <div style="display:flex;flex-direction:column;gap:8px;max-height:44vh;overflow-y:auto;">${rows}</div>
    </div>`;
  showModal('群设置', body, [
    { label: '取消', cls: 'btn-outline', onClick: closeModal },
    { label: '保存', cls: 'btn', onClick: async () => {
      const latest = await loadGroups();
      const gg = latest.find(x => x.id === gid);
      if (!gg) return;
      gg.name = ($('group-edit-name') ? $('group-edit-name').value : '').trim() || gg.name || '群聊';
      document.querySelectorAll('.group-member-nick').forEach(inp => {
        const m = (gg.members || []).find(x => x.contactId === inp.dataset.cid);
        if (m) m.nickname = (inp.value || '').trim();
      });
      await persistGroups(latest);
      closeModal();
      await renderGroupChat(false);
      renderGroupsPage();
      toast('群设置已保存');
    } }
  ]);
}
export function openGroupSettings() {
  if (!state.currentGroupId) return;
  renderGroupSettingsModal();
}
export function groupPickMemberAvatar(idx) {
  state._groupAvatarIdx = idx;
  const input = $('group-avatar-file');
  if (!input) return;
  input.value = '';
  input.click();
}
export async function groupUploadMemberAvatar(input) {
  if (!input.files || !input.files[0]) return;
  const file = input.files[0];
  input.value = '';
  const idx = state._groupAvatarIdx;
  const gid = state.currentGroupId;
  if (idx == null || !gid) return;
  try {
    const data = await compressImage(file, 400, 0.9);
    const groups = await loadGroups();
    const g = groups.find(x => x.id === gid);
    if (!g || !g.members || !g.members[idx]) return;
    g.members[idx].avatar = data;
    await persistGroups(groups);
    closeModal();
    await renderGroupSettingsModal();
    toast('群头像已更新');
  } catch (e) { toast('图片处理失败'); }
}
