// 按联系人设置「我的头像」：仅影响该联系人聊天里我发出的消息头像
// 依赖：01-state.js / 02-core.js
import { state } from './01-state.js';
import { compressImage, dbDel, dbGet, dbPut, toast } from './02-core.js';

const ENABLE_KEY = 'contact_my_avatar_enabled_v1';
const KEY_PREFIX = 'myAvatar_';
// 每个联系人单独串行写库，避免与补算/回复的整联系人写库互相覆盖
const writeChains = new Map();

function keyOf(cid) { return KEY_PREFIX + cid; }

export async function getContactMyAvatarEnabled() {
  try {
    const r = await dbGet('meta', ENABLE_KEY);
    return !!(r && r.enabled);
  } catch (e) { return false; }
}
export async function setContactMyAvatarEnabled(enabled) {
  await dbPut('meta', { k: ENABLE_KEY, enabled: !!enabled });
}
export async function toggleContactMyAvatar() {
  const next = !(await getContactMyAvatarEnabled());
  await setContactMyAvatarEnabled(next);
  renderContactMyAvatarSwitch(next);
  toast(next ? '已开启联系人头像设置' : '已关闭联系人头像设置');
  // 开关变化后，聊天里的「我的头像」立即按新规则刷新
  if (state.currentContactId && typeof window.renderChatMessages === 'function') {
    try { await window.renderChatMessages(state.currentContactId, false); } catch (e) {}
  }
  // 若正停在联系人设置页，重新渲染以显示/隐藏该区块
  if (state.currentContactSettingId && typeof window.renderContactSetting === 'function') {
    try { await window.renderContactSetting(state.currentContactSettingId); } catch (e) {}
  }
}
export function renderContactMyAvatarSwitch(enabled) {
  const el = document.getElementById('contact-my-avatar-switch');
  if (el) {
    el.classList.toggle('on', !!enabled);
    el.setAttribute('aria-checked', enabled ? 'true' : 'false');
  }
}
export async function refreshContactMyAvatarSwitch() {
  renderContactMyAvatarSwitch(await getContactMyAvatarEnabled());
}

export async function getMyAvatarFor(cid) {
  if (!cid) return '';
  const key = keyOf(cid);
  const pending = writeChains.get(key);
  if (pending) { try { await pending; } catch (e) {} }
  const rec = await dbGet('meta', key);
  return (rec && rec.data) || '';
}
// 聊天渲染统一入口：开关关闭时永远使用全局头像
export async function getEffectiveMyAvatar(cid, fallback) {
  if (!(await getContactMyAvatarEnabled())) return fallback;
  const own = await getMyAvatarFor(cid);
  return own || fallback;
}
function saveMyAvatar(cid, data) {
  if (!cid) return Promise.resolve();
  const key = keyOf(cid);
  const prev = writeChains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    if (data) await dbPut('meta', { k: key, data });
    else await dbDel('meta', key);
  });
  writeChains.set(key, next);
  next.catch(() => {}).then(() => {
    if (writeChains.get(key) === next) writeChains.delete(key);
  });
  return next;
}
async function refreshContactSetting(cid) {
  if (!cid || typeof window.renderContactSetting !== 'function') return;
  try { await window.renderContactSetting(cid); } catch (e) {}
}
export async function csUpdateMyAvatar(input) {
  const cid = state.currentContactSettingId;
  if (!cid || !input.files || !input.files.length) return;
  const file = input.files[0];
  input.value = '';
  try {
    const d = await compressImage(file);
    await saveMyAvatar(cid, d);
    await refreshContactSetting(cid);
    if (state.currentContactId === cid && typeof window.renderChatMessages === 'function') {
      try { await window.renderChatMessages(cid, false); } catch (e) {}
    }
    toast('我的头像已更新');
  } catch (e) { toast('图片处理失败'); }
}
export async function csResetMyAvatar() {
  const cid = state.currentContactSettingId;
  if (!cid) return;
  await saveMyAvatar(cid, '');
  await refreshContactSetting(cid);
  if (state.currentContactId === cid && typeof window.renderChatMessages === 'function') {
    try { await window.renderChatMessages(cid, false); } catch (e) {}
  }
  toast('已恢复默认头像');
}
