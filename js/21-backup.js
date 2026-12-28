// 分功能数据备份：每个功能模块单独导出 / 导入（音乐模块不参与）
// 依赖：01-state.js / 02-core.js / 03-data.js
// 导入流程：解析 → 字段校验 → 用户确认 → 快照受影响数据 → 写入；任一步失败都回滚/不落地
import { state } from './01-state.js';
import { $, closeModal, confirmDialog, dbAll, dbAllKeys, dbDel, dbGet, dbPut, escapeHtml, now, showModal, toast } from './02-core.js';
import { createEmptyContact, getAllContacts, getMe, getTheme, renderContacts, renderMeBrief, saveContact, saveMe, saveTheme } from './03-data.js';

const APP_TAG = 'ZiKaDB';
const KIND = 'feature-backup';
const VERSION = 1;

/* ============ 通用校验工具 ============ */
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = v => typeof v === 'string';
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isId = v => isStr(v) && /^[A-Za-z0-9_-]{1,80}$/.test(v);
function fail(msg) { throw new Error(msg); }
function eachItem(list, label, fn) {
  if (!Array.isArray(list)) fail(`${label}应为数组`);
  return list.map((it, i) => {
    if (!isObj(it)) fail(`${label}第 ${i + 1} 项格式错误`);
    return fn(it, i);
  });
}
function readOptStr(src, key, out) {
  if (src[key] === undefined) return;
  if (!isStr(src[key])) fail(`字段「${key}」应为文本`);
  out[key] = src[key];
}
const BLOCK_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function copyPlain(src) {
  const out = {};
  for (const k of Object.keys(src)) {
    if (BLOCK_KEYS.has(k)) continue;
    out[k] = src[k];
  }
  return out;
}
// 联系人内部结构的完整性检查（避免损坏文件把非法内容写进现有库）
function checkContactShape(c, label) {
  for (const key of ['messages', 'letters', 'stickers', 'anniversaries', 'cardGroups']) {
    if (c[key] !== undefined && !Array.isArray(c[key])) fail(`${label}的 ${key} 格式错误`);
  }
  for (const m of c.messages || []) {
    if (!isObj(m) || !isId(m.id)) fail(`${label}的聊天记录格式错误`);
  }
  for (const l of c.letters || []) {
    if (!isObj(l) || !isId(l.id)) fail(`${label}的信件格式错误`);
  }
  for (const s of c.stickers || []) {
    if (!isObj(s) || !isId(s.id) || !isStr(s.data)) fail(`${label}的表情包格式错误`);
  }
  for (const a of c.anniversaries || []) {
    if (!isObj(a) || (a.id !== undefined && !isId(a.id))) fail(`${label}的纪念日格式错误`);
  }
  for (const g of c.cardGroups || []) {
    if (!isObj(g) || !isId(g.id) || !Array.isArray(g.cards)) fail(`${label}的字卡分组格式错误`);
    for (const card of g.cards) {
      if (!isObj(card) || !isId(card.id) || !isStr(card.content)) fail(`${label}的字卡格式错误`);
    }
  }
  if (c.statusList !== undefined) {
    if (!Array.isArray(c.statusList)) fail(`${label}的状态列表格式错误`);
    for (const s of c.statusList) {
      if (!isObj(s) || !isId(s.id) || !isStr(s.name)) fail(`${label}的状态条目格式错误`);
    }
  }
  if (c.settings !== undefined && !isObj(c.settings)) fail(`${label}的设置格式错误`);
}

/* ============ 备份文件封装 ============ */
function stampName() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}
function downloadJson(filename, doc) {
  const str = JSON.stringify(doc);
  const blob = new Blob([str], { type: 'application/json' });
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
function readFileText(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(new Error('文件读取失败'));
    fr.readAsText(file);
  });
}
function failModal(title, msg) {
  showModal(title, `<div style="font-size:14px;line-height:1.8;white-space:pre-wrap;">${escapeHtml(msg)}</div>`, [
    { label: '知道了', cls: '', onClick: closeModal }
  ]);
}

/* ============ 快照 / 回滚（写入失败时恢复原数据） ============ */
async function capture(keys) {
  const snap = [];
  for (const { store, key } of keys) {
    let rec = null;
    try { rec = await dbGet(store, key); } catch (e) { rec = null; }
    snap.push({ store, key, rec });
  }
  return snap;
}
async function restore(snap) {
  for (const s of snap) {
    try {
      if (s.rec == null) await dbDel(s.store, s.key);
      else await dbPut(s.store, s.rec);
    } catch (e) { /* 回滚尽力而为 */ }
  }
}

/* ============ 各功能模块 ============ */
const HOME_FIELDS = ['homeBanner', 'homeFreeText', 'homeDecos', 'headCardMode', 'headCardPerson2', 'homeSquareImg', 'homeBg', 'todos'];

const THEME_STYLE_FIELDS = [
  'themeColor', 'background', 'backgroundPos', 'pageBg', 'frameBg', 'contentBg',
  'customFont', 'fontSize', 'customCSS', 'customMyBubbleCSS', 'customOtBubbleCSS',
  'bg_myBubble', 'bg_otBubble'
];

const SETTING_KEYS = ['notify_enabled_v1', 'keepalive_enabled_v1', 'contact_my_avatar_enabled_v1'];

const MODULES = {
  /* ---- 手机桌面 ---- */
  home: {
    name: '手机桌面',
    icon: 'icon-heart',
    desc: '封面图、双人头像、自由文本、贴纸装饰、壁纸与待办',
    notice: '桌面上的图片、文字、贴纸和待办会以文件内容覆盖，其余设置保留；我的名字与头像请用「我的资料」备份。',
    async collect() {
      const thm = await getTheme();
      const home = {};
      for (const k of HOME_FIELDS) if (thm[k] !== undefined) home[k] = thm[k];
      return { home };
    },
    normalize(p) {
      if (!isObj(p) || !isObj(p.home)) fail('缺少「手机桌面」数据');
      const src = p.home, h = {};
      for (const k of ['homeBanner', 'homeFreeText', 'homeSquareImg', 'homeBg']) readOptStr(src, k, h);
      if (src.headCardMode !== undefined) {
        if (src.headCardMode !== 'single' && src.headCardMode !== 'double') fail('头像卡模式无效');
        h.headCardMode = src.headCardMode;
      }
      if (src.headCardPerson2 !== undefined) {
        if (!isObj(src.headCardPerson2)) fail('第二位头像数据格式错误');
        h.headCardPerson2 = {
          avatar: isStr(src.headCardPerson2.avatar) ? src.headCardPerson2.avatar : '',
          name: isStr(src.headCardPerson2.name) ? src.headCardPerson2.name : ''
        };
      }
      if (src.homeDecos !== undefined) {
        h.homeDecos = eachItem(src.homeDecos, '桌面装饰', d => {
          if (!isId(d.id) || !isStr(d.src)) fail('桌面装饰缺少图片或标识');
          return copyPlain(d);
        });
      }
      if (src.todos !== undefined) {
        h.todos = eachItem(src.todos, '待办', t => {
          if (!isId(t.id) || !isStr(t.text)) fail('待办条目缺少标识或内容');
          return copyPlain(t);
        });
      }
      return { home: h };
    },
    keys() { return [{ store: 'me', key: 'theme' }]; },
    async apply(p) {
      const thm = await getTheme();
      Object.assign(thm, p.home);
      await saveTheme(thm);
      const m = await import('./07-diy-todo.js');
      m.applyDIYVariables(thm);
      return [`手机桌面已恢复（${Object.keys(p.home).length} 项设置）`];
    }
  },

  /* ---- 美化 ---- */
  beautify: {
    name: '美化设置',
    icon: 'icon-palette',
    desc: '主题色、背景、框底色、字体、气泡样式与自定义图标',
    notice: '主题与美化项会以文件内容覆盖，桌面图片和待办不受影响。',
    async collect() {
      const thm = await getTheme();
      const style = {};
      for (const k of THEME_STYLE_FIELDS) if (thm[k] !== undefined) style[k] = thm[k];
      return { style };
    },
    normalize(p) {
      if (!isObj(p) || !isObj(p.style)) fail('缺少「美化设置」数据');
      const src = p.style, s = {};
      for (const k of THEME_STYLE_FIELDS) {
        if (src[k] === undefined) continue;
        if (k === 'background') {
          if (!isObj(src[k]) || !isStr(src[k].type) || !isStr(src[k].value)) fail('全局背景格式错误');
          s[k] = { type: src[k].type, value: src[k].value };
        } else if (k === 'fontSize') {
          if (!isNum(src[k])) fail('字号应为数字');
          s[k] = src[k];
        } else {
          if (!isStr(src[k])) fail(`美化项「${k}」应为文本`);
          s[k] = src[k];
        }
      }
      if (!Object.keys(s).length) fail('「美化设置」数据为空');
      return { style: s };
    },
    keys() { return [{ store: 'me', key: 'theme' }]; },
    async apply(p) {
      const thm = await getTheme();
      Object.assign(thm, p.style);
      await saveTheme(thm);
      const m = await import('./07-diy-todo.js');
      m.applyDIYVariables(thm);
      return [`美化设置已恢复（${Object.keys(p.style).length} 项）`];
    }
  },

  /* ---- 联系人 / 聊天 ---- */
  contacts: {
    name: '联系人聊天',
    icon: 'icon-chat',
    desc: '联系人资料、聊天记录、字卡、表情包、纪念日、专属头像与状态设置',
    notice: '同一联系人的资料与聊天记录会以文件内容覆盖；文件里没有的联系人保留不动。',
    async collect() {
      const contacts = await getAllContacts();
      const pool = await dbGet('meta', 'status_pool_v1');
      const cats = await dbGet('meta', 'status_categories_v1');
      const allKeys = await dbAllKeys('meta');
      const myAvatarKeys = allKeys.filter(k => isStr(k) && k.indexOf('myAvatar_') === 0);
      const myAvatars = [];
      for (const k of myAvatarKeys) {
        const rec = await dbGet('meta', k);
        if (rec && isStr(rec.data)) myAvatars.push(rec);
      }
      return {
        contacts,
        statusPool: (pool && Array.isArray(pool.list)) ? pool.list : null,
        statusCategories: (cats && Array.isArray(cats.list)) ? cats.list : null,
        myAvatars
      };
    },
    normalize(p) {
      if (!isObj(p) || !Array.isArray(p.contacts)) fail('缺少联系人列表');
      const contacts = p.contacts.map((c, i) => {
        if (!isObj(c) || !isId(c.id)) fail(`第 ${i + 1} 位联系人缺少有效标识`);
        if (!isStr(c.name)) fail(`第 ${i + 1} 位联系人缺少名字`);
        checkContactShape(c, `第 ${i + 1} 位联系人`);
        return copyPlain(c);
      });
      let statusPool = null;
      if (p.statusPool != null) {
        statusPool = eachItem(p.statusPool, '状态池', s => {
          if (!isId(s.id) || !isStr(s.name)) fail('状态池条目格式错误');
          return copyPlain(s);
        });
      }
      let statusCategories = null;
      if (p.statusCategories != null) {
        statusCategories = eachItem(p.statusCategories, '状态大类', s => {
          if (!isId(s.id) || !isStr(s.name)) fail('状态大类条目格式错误');
          return copyPlain(s);
        });
      }
      let myAvatars = [];
      if (p.myAvatars != null) {
        myAvatars = eachItem(p.myAvatars, '联系人专属头像', m => {
          if (!isStr(m.k) || !/^myAvatar_[A-Za-z0-9_-]{1,80}$/.test(m.k) || !isStr(m.data)) fail('联系人专属头像格式错误');
          return { k: m.k, data: m.data };
        });
      }
      return { contacts, statusPool, statusCategories, myAvatars };
    },
    async keys(p) {
      const keys = p.contacts.map(c => ({ store: 'contacts', key: c.id }));
      if (p.statusPool) keys.push({ store: 'meta', key: 'status_pool_v1' });
      if (p.statusCategories) keys.push({ store: 'meta', key: 'status_categories_v1' });
      for (const m of p.myAvatars) keys.push({ store: 'meta', key: m.k });
      return keys;
    },
    async apply(p) {
      const existing = await getAllContacts();
      const map = new Map(existing.map(c => [c.id, c]));
      let added = 0, updated = 0;
      for (const inc of p.contacts) {
        let cur = map.get(inc.id);
        const isNew = !cur;
        if (isNew) {
          cur = createEmptyContact(inc.name || '导入联系人');
          cur.id = inc.id;
          added++;
        } else {
          updated++;
        }
        for (const k of Object.keys(inc)) {
          if (k === 'id' || BLOCK_KEYS.has(k)) continue;
          cur[k] = inc[k];
        }
        if (!Array.isArray(cur.messages)) cur.messages = [];
        cur.messages.sort((a, b) => (a.time || 0) - (b.time || 0));
        if (!Array.isArray(cur.letters)) cur.letters = [];
        if (!Array.isArray(cur.cardGroups)) cur.cardGroups = [];
        if (!Array.isArray(cur.stickers)) cur.stickers = [];
        if (!Array.isArray(cur.anniversaries)) cur.anniversaries = [];
        await saveContact(cur);
      }
      if (p.statusPool) await dbPut('meta', { k: 'status_pool_v1', list: p.statusPool });
      if (p.statusCategories) await dbPut('meta', { k: 'status_categories_v1', list: p.statusCategories });
      for (const m of p.myAvatars) await dbPut('meta', m);
      return [`联系人已恢复：新增 ${added} 位，覆盖 ${updated} 位`];
    }
  },

  /* ---- 写信 ---- */
  letters: {
    name: '写信 / 信箱',
    icon: 'icon-mail',
    desc: '与每位联系人往来的信件（不含聊天记录）',
    notice: '同一封信会以文件内容覆盖；文件中联系人的其他数据不变。',
    async collect() {
      const contacts = await getAllContacts();
      const list = contacts
        .filter(c => Array.isArray(c.letters) && c.letters.length)
        .map(c => ({ contactId: c.id, contactName: c.name, letters: c.letters }));
      return { contacts: list };
    },
    normalize(p) {
      if (!isObj(p) || !Array.isArray(p.contacts)) fail('缺少信件数据');
      const list = eachItem(p.contacts, '信件分组', g => {
        if (!isId(g.contactId)) fail('信件分组缺少联系人标识');
        return {
          contactId: g.contactId,
          contactName: isStr(g.contactName) ? g.contactName : '',
          letters: eachItem(g.letters, '信件', l => {
            if (!isId(l.id) || !isStr(l.content)) fail('信件缺少标识或正文');
            return copyPlain(l);
          })
        };
      });
      return { contacts: list };
    },
    async keys(p) { return p.contacts.map(g => ({ store: 'contacts', key: g.contactId })); },
    async apply(p) {
      const contacts = await getAllContacts();
      const map = new Map(contacts.map(c => [c.id, c]));
      let added = 0, updated = 0, skipped = 0;
      for (const g of p.contacts) {
        const c = map.get(g.contactId);
        if (!c) { skipped += g.letters.length; continue; }
        c.letters = Array.isArray(c.letters) ? c.letters : [];
        const lmap = new Map(c.letters.map(l => [l.id, l]));
        for (const l of g.letters) {
          const old = lmap.get(l.id);
          if (old) { Object.assign(old, l); updated++; }
          else { c.letters.push(l); lmap.set(l.id, l); added++; }
        }
        c.letters.sort((a, b) => (a.time || 0) - (b.time || 0));
        await saveContact(c);
      }
      const lines = [`信件已恢复：新增 ${added} 封，覆盖 ${updated} 封`];
      if (skipped) lines.push(`有 ${skipped} 封信对应的联系人已不存在，已跳过`);
      return lines;
    }
  },

  /* ---- 我的 ---- */
  me: {
    name: '我的资料',
    icon: 'icon-user',
    desc: '我的名字、头像与「我的表情包」',
    notice: '名字与头像会被文件内容覆盖；表情包按标识合并，不删除现有表情。',
    async collect() {
      const me = await getMe();
      return { profile: { name: me.name || '我', avatar: me.avatar || '', stickers: me.stickers || [] } };
    },
    normalize(p) {
      if (!isObj(p) || !isObj(p.profile)) fail('缺少「我的资料」数据');
      const src = p.profile;
      if (src.name !== undefined && !isStr(src.name)) fail('名字应为文本');
      if (src.avatar !== undefined && !isStr(src.avatar)) fail('头像格式错误');
      const stickers = src.stickers === undefined ? [] : eachItem(src.stickers, '表情包', s => {
        if (!isId(s.id) || !isStr(s.data)) fail('表情包条目缺少标识或图片');
        return copyPlain(s);
      });
      return {
        profile: {
          name: isStr(src.name) ? src.name : null,
          avatar: isStr(src.avatar) ? src.avatar : null,
          stickers
        }
      };
    },
    keys() { return [{ store: 'me', key: 'profile' }]; },
    async apply(p) {
      const me = await getMe();
      if (p.profile.name != null) me.name = p.profile.name;
      if (p.profile.avatar != null) me.avatar = p.profile.avatar;
      const cur = Array.isArray(me.stickers) ? me.stickers : [];
      const ids = new Set(cur.map(s => s.id));
      let add = 0;
      for (const s of p.profile.stickers) {
        if (ids.has(s.id)) continue;
        cur.push(s); ids.add(s.id); add++;
      }
      me.stickers = cur;
      await saveMe(me);
      return [`我的资料已恢复（表情包新增 ${add} 张）`];
    }
  },

  /* ---- 钱包 / 我的卡 ---- */
  wallet: {
    name: '钱包 / 我的卡',
    icon: 'icon-wallet',
    desc: '我的卡余额设置、各联系人共用卡设置与收支明细',
    notice: '相同卡片的设置会以文件内容覆盖，文件中没有的卡片保留。',
    async collect() {
      const entries = await dbAll('wallet');
      return { entries };
    },
    normalize(p) {
      if (!isObj(p) || !Array.isArray(p.entries)) fail('缺少钱包数据');
      const entries = p.entries.map((e, i) => {
        if (!isObj(e) || !isStr(e.k) || !/^(wallet_v1|wallet_ledger_v1|cwallet_[A-Za-z0-9_-]{1,80})$/.test(e.k)) fail(`第 ${i + 1} 条钱包含格错误`);
        return copyPlain(e);
      });
      return { entries };
    },
    async keys(p) { return p.entries.map(e => ({ store: 'wallet', key: e.k })); },
    async apply(p) {
      for (const e of p.entries) await dbPut('wallet', e);
      return [`钱包数据已恢复（${p.entries.length} 项）`];
    }
  },

  /* ---- 心情日历 ---- */
  mood: {
    name: '心情日历',
    icon: 'icon-calendar',
    desc: '我与各联系人每天的心情记录',
    notice: '同一天的心情记录会以文件内容覆盖。',
    async collect() {
      const allKeys = await dbAllKeys('meta');
      const keys = allKeys.filter(k => isStr(k) && k.indexOf('mood:') === 0);
      const records = [];
      for (const k of keys) {
        const rec = await dbGet('meta', k);
        if (rec) records.push(rec);
      }
      return { records };
    },
    normalize(p) {
      if (!isObj(p) || !Array.isArray(p.records)) fail('缺少心情记录');
      const records = p.records.map((r, i) => {
        if (!isObj(r) || !isStr(r.k) || !/^mood:[^:]+:\d{4}-\d{2}-\d{2}$/.test(r.k)) fail(`第 ${i + 1} 条心情记录标识无效`);
        const out = { k: r.k };
        if (r.skip) { out.skip = true; }
        if (r.records !== undefined) {
          out.records = eachItem(r.records, '心情条目', x => {
            if (!isStr(x.emoji)) fail('心情条目缺少表情');
            return { emoji: x.emoji, text: isStr(x.text) ? x.text : '', ts: isNum(x.ts) ? x.ts : now() };
          });
        }
        if (isNum(r.ts)) out.ts = r.ts;
        if (!out.skip && !out.records) fail('心情记录内容为空');
        return out;
      });
      return { records };
    },
    async keys(p) { return p.records.map(r => ({ store: 'meta', key: r.k })); },
    async apply(p) {
      for (const r of p.records) await dbPut('meta', r);
      const days = p.records.filter(r => r.records).length;
      return [`心情日历已恢复（${days} 天记录）`];
    }
  },

  /* ---- 灵感随记 ---- */
  inspiration: {
    name: '灵感随记',
    icon: 'icon-bulb',
    desc: '记录过的灵感条目',
    notice: '灵感条目按标识合并，不删除现有内容。',
    async collect() {
      const r = await dbGet('meta', 'inspirations');
      return { list: (r && Array.isArray(r.list)) ? r.list : [] };
    },
    normalize(p) {
      if (!isObj(p) || !Array.isArray(p.list)) fail('缺少灵感数据');
      return {
        list: eachItem(p.list, '灵感', x => {
          if (!isId(x.id) || !isStr(x.text)) fail('灵感条目缺少标识或内容');
          return copyPlain(x);
        })
      };
    },
    keys() { return [{ store: 'meta', key: 'inspirations' }]; },
    async apply(p) {
      const r = await dbGet('meta', 'inspirations');
      const cur = (r && Array.isArray(r.list)) ? r.list : [];
      const ids = new Set(cur.map(x => x.id));
      let add = 0;
      for (const x of p.list) {
        if (ids.has(x.id)) continue;
        cur.push(x); ids.add(x.id); add++;
      }
      await dbPut('meta', { k: 'inspirations', list: cur });
      return [`灵感随记已恢复（新增 ${add} 条，当前共 ${cur.length} 条）`];
    }
  },

  /* ---- 占卜 ---- */
  divine: {
    name: '占卜历史',
    icon: 'icon-sparkles',
    desc: '塔罗 / 雷诺曼的占卜记录',
    notice: '占卜记录按标识合并，最多保留最近 30 条。',
    async collect() {
      const r = await dbGet('meta', 'divine_history');
      return { list: (r && Array.isArray(r.list)) ? r.list : [] };
    },
    normalize(p) {
      if (!isObj(p) || !Array.isArray(p.list)) fail('缺少占卜记录');
      return {
        list: eachItem(p.list, '占卜记录', x => {
          if (!isId(x.id)) fail('占卜记录缺少标识');
          return copyPlain(x);
        })
      };
    },
    keys() { return [{ store: 'meta', key: 'divine_history' }]; },
    async apply(p) {
      const r = await dbGet('meta', 'divine_history');
      const cur = (r && Array.isArray(r.list)) ? r.list : [];
      const ids = new Set(cur.map(x => x.id));
      let add = 0;
      for (const x of p.list) {
        if (ids.has(x.id)) continue;
        cur.push(x); ids.add(x.id); add++;
      }
      cur.sort((a, b) => (b.ts || 0) - (a.ts || 0));
      if (cur.length > 30) cur.length = 30;
      await dbPut('meta', { k: 'divine_history', list: cur });
      return [`占卜历史已恢复（新增 ${add} 条）`];
    }
  },

  /* ---- 阅读：书籍 + 进度 + 笔记（同一个文件） ---- */
  reader: {
    name: '阅读 · 书籍与笔记',
    icon: 'icon-book',
    desc: '书架中的书、阅读进度与阅读时写下的笔记一起备份',
    notice: '同一本书会以文件内容覆盖，阅读进度与笔记按标识合并；笔记会写回原来的书籍与页码位置。',
    async collect() {
      const books = await dbGet('meta', 'reader_books');
      const prog = await dbGet('meta', 'reader_progress');
      const notes = await dbGet('meta', 'reader_notes');
      return {
        books: (books && Array.isArray(books.list)) ? books.list : [],
        progress: (prog && isObj(prog.map)) ? prog.map : {},
        notes: (notes && Array.isArray(notes.list)) ? notes.list : []
      };
    },
    normalize(p) {
      if (!isObj(p) || !Array.isArray(p.books)) fail('缺少书籍数据');
      const books = p.books.map((b, i) => {
        if (!isObj(b) || !isId(b.id) || !isStr(b.title) || !Array.isArray(b.pages)) fail(`第 ${i + 1} 本书格式错误`);
        if (!b.pages.every(isStr)) fail(`《${b.title}》正文格式错误`);
        return { id: b.id, title: b.title, pages: b.pages, addTime: isNum(b.addTime) ? b.addTime : now() };
      });
      const progress = {};
      if (p.progress != null) {
        if (!isObj(p.progress)) fail('阅读进度格式错误');
        for (const [id, v] of Object.entries(p.progress)) {
          if (!isNum(v) || v < 0) continue;
          progress[id] = Math.floor(v);
        }
      }
      let notes = [];
      if (p.notes != null) {
        notes = eachItem(p.notes, '阅读笔记', n => {
          if (!isId(n.id) || !isId(n.bookId) || !isStr(n.quote) || !isStr(n.note)) fail('笔记条目格式错误');
          return {
            id: n.id, bookId: n.bookId, quote: n.quote, note: n.note,
            timestamp: isNum(n.timestamp) ? n.timestamp : now(),
            pageIndex: isNum(n.pageIndex) ? Math.max(0, Math.floor(n.pageIndex)) : 0
          };
        });
      }
      return { books, progress, notes };
    },
    keys() {
      return [
        { store: 'meta', key: 'reader_books' },
        { store: 'meta', key: 'reader_progress' },
        { store: 'meta', key: 'reader_notes' }
      ];
    },
    async apply(p) {
      const rec = await dbGet('meta', 'reader_books');
      const cur = (rec && Array.isArray(rec.list)) ? rec.list : [];
      const curMap = new Map(cur.map(b => [b.id, b]));
      let added = 0, updated = 0;
      for (const b of p.books) {
        if (curMap.has(b.id)) { updated++; const idx = cur.findIndex(x => x.id === b.id); if (idx >= 0) cur[idx] = b; }
        else { cur.push(b); added++; }
      }
      await dbPut('meta', { k: 'reader_books', list: cur });
      const allIds = new Set(cur.map(b => b.id));
      const prec = await dbGet('meta', 'reader_progress');
      const pmap = (prec && isObj(prec.map)) ? { ...prec.map } : {};
      let pcount = 0;
      for (const [id, v] of Object.entries(p.progress)) {
        if (!allIds.has(id)) continue;
        pmap[id] = v; pcount++;
      }
      await dbPut('meta', { k: 'reader_progress', map: pmap });
      const nrec = await dbGet('meta', 'reader_notes');
      const ncur = (nrec && Array.isArray(nrec.list)) ? nrec.list : [];
      const nMap = new Map(ncur.map(n => [n.id, n]));
      let nAdd = 0, nUpd = 0;
      for (const n of p.notes) {
        if (nMap.has(n.id)) {
          nUpd++;
          const idx = ncur.findIndex(x => x.id === n.id);
          if (idx >= 0) ncur[idx] = n;
        } else {
          ncur.push(n); nMap.set(n.id, n); nAdd++;
        }
      }
      ncur.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      await dbPut('meta', { k: 'reader_notes', list: ncur });
      return [`阅读已恢复：新增 ${added} 本、覆盖 ${updated} 本，进度 ${pcount} 条，笔记新增 ${nAdd} 条、更新 ${nUpd} 条`];
    }
  },

  /* ---- 经期 ---- */
  period: {
    name: '经期记录',
    icon: 'icon-period',
    desc: '经期起始、周期设置与历史记录',
    notice: '经期记录会以文件内容整体覆盖。',
    async collect() {
      const r = await dbGet('meta', 'period_record_v1');
      return {
        record: r || { start: '', periodDays: 5, cycleDays: 28, history: [], sent: [] }
      };
    },
    normalize(p) {
      if (!isObj(p) || !isObj(p.record)) fail('缺少经期记录');
      const r = p.record;
      if (r.start !== undefined && !isStr(r.start)) fail('经期起始日期格式错误');
      if (r.periodDays !== undefined && !isNum(r.periodDays)) fail('经期天数格式错误');
      if (r.cycleDays !== undefined && !isNum(r.cycleDays)) fail('周期天数格式错误');
      if (r.history !== undefined && !Array.isArray(r.history)) fail('经期历史格式错误');
      if (r.sent !== undefined && !Array.isArray(r.sent)) fail('经期提醒记录格式错误');
      return {
        record: {
          start: isStr(r.start) ? r.start : '',
          periodDays: isNum(r.periodDays) ? r.periodDays : 5,
          cycleDays: isNum(r.cycleDays) ? r.cycleDays : 28,
          history: Array.isArray(r.history) ? r.history.filter(h => isObj(h) && isStr(h.start)).map(copyPlain) : [],
          sent: Array.isArray(r.sent) ? r.sent.filter(isStr) : []
        }
      };
    },
    keys() { return [{ store: 'meta', key: 'period_record_v1' }]; },
    async apply(p) {
      await dbPut('meta', { k: 'period_record_v1', ...p.record });
      return [`经期记录已恢复（历史 ${p.record.history.length} 条）`];
    }
  },

  /* ---- 日常动态 ---- */
  daily: {
    name: '日常动态',
    icon: 'icon-chat',
    desc: '我的动态流、互动可见性与主页装扮',
    notice: '动态流与主页装扮会以文件内容整体覆盖。',
    async collect() {
      const feed = await dbGet('meta', 'daily_feed_v1');
      const profiles = await dbGet('meta', 'daily_profiles_v1');
      return {
        feed: feed || { k: 'daily_feed_v1', mode: 'public', posts: [], lastPostDay: {} },
        profiles: profiles || null
      };
    },
    normalize(p) {
      if (!isObj(p) || !isObj(p.feed)) fail('缺少日常动态数据');
      const f = p.feed;
      if (f.mode !== 'public' && f.mode !== 'private') fail('互动可见性设置无效');
      const posts = eachItem(f.posts === undefined ? [] : f.posts, '日常动态', x => {
        if (!isStr(x.id) || !isStr(x.text)) fail('动态条目缺少标识或内容');
        return copyPlain(x);
      });
      const lastPostDay = isObj(f.lastPostDay) ? copyPlain(f.lastPostDay) : {};
      let profiles = null;
      if (p.profiles != null) {
        if (!isObj(p.profiles)) fail('主页装扮数据格式错误');
        const pr = p.profiles;
        profiles = {
          autoDeco: pr.autoDeco !== false,
          me: isObj(pr.me) ? copyPlain(pr.me) : {},
          contacts: isObj(pr.contacts) ? copyPlain(pr.contacts) : {}
        };
      }
      return { feed: { mode: f.mode, posts, lastPostDay }, profiles };
    },
    keys(p) {
      const keys = [{ store: 'meta', key: 'daily_feed_v1' }];
      if (p.profiles) keys.push({ store: 'meta', key: 'daily_profiles_v1' });
      return keys;
    },
    async apply(p) {
      await dbPut('meta', { k: 'daily_feed_v1', ...p.feed });
      const lines = [`日常动态已恢复（${p.feed.posts.length} 条）`];
      if (p.profiles) {
        await dbPut('meta', { k: 'daily_profiles_v1', ...p.profiles });
        lines.push('主页装扮已恢复');
      }
      return lines;
    }
  },

  /* ---- 提醒 ---- */
  reminders: {
    name: '聊天提醒',
    icon: 'icon-bell',
    desc: '各联系人的提醒事项与重复规则',
    notice: '提醒按标识合并，不删除现有提醒。',
    async collect() {
      const r = await dbGet('meta', 'chat_reminders_v1');
      return { list: (r && Array.isArray(r.list)) ? r.list : [] };
    },
    normalize(p) {
      if (!isObj(p) || !Array.isArray(p.list)) fail('缺少提醒数据');
      return {
        list: eachItem(p.list, '提醒', r => {
          if (!isId(r.id) || !isId(r.contactId) || !isStr(r.text) || !isNum(r.at)) fail('提醒条目字段不完整');
          return copyPlain(r);
        })
      };
    },
    keys() { return [{ store: 'meta', key: 'chat_reminders_v1' }]; },
    async apply(p) {
      const r = await dbGet('meta', 'chat_reminders_v1');
      const cur = (r && Array.isArray(r.list)) ? r.list : [];
      const ids = new Set(cur.map(x => x.id));
      let add = 0;
      for (const x of p.list) {
        if (ids.has(x.id)) continue;
        cur.push(x); ids.add(x.id); add++;
      }
      await dbPut('meta', { k: 'chat_reminders_v1', list: cur });
      return [`聊天提醒已恢复（新增 ${add} 条，当前共 ${cur.length} 条）`];
    }
  },

  /* ---- 设置 ---- */
  settings: {
    name: '通用设置',
    icon: 'icon-settings',
    desc: '消息通知、后台保活与联系人头像开关',
    notice: '这些开关会以文件内容覆盖。',
    async collect() {
      const settings = {};
      const defaults = {
        notify_enabled_v1: { k: 'notify_enabled_v1', enabled: false },
        keepalive_enabled_v1: { k: 'keepalive_enabled_v1', enabled: true },
        contact_my_avatar_enabled_v1: { k: 'contact_my_avatar_enabled_v1', enabled: false }
      };
      for (const k of SETTING_KEYS) {
        const rec = await dbGet('meta', k);
        settings[k] = rec || defaults[k];
      }
      return { settings };
    },
    normalize(p) {
      if (!isObj(p) || !isObj(p.settings)) fail('缺少设置数据');
      const out = {};
      for (const k of SETTING_KEYS) {
        if (p.settings[k] === undefined) continue;
        const rec = p.settings[k];
        if (!isObj(rec)) fail(`设置项「${k}」格式错误`);
        if (rec.k !== k) fail(`设置项「${k}」标识不匹配`);
        if (rec.enabled !== undefined && typeof rec.enabled !== 'boolean') fail(`设置项「${k}」开关值无效`);
        out[k] = copyPlain(rec);
      }
      if (!Object.keys(out).length) fail('「通用设置」数据为空');
      return { settings: out };
    },
    async keys(p) { return Object.keys(p.settings).map(k => ({ store: 'meta', key: k })); },
    async apply(p) {
      for (const rec of Object.values(p.settings)) await dbPut('meta', rec);
      return [`通用设置已恢复（${Object.keys(p.settings).length} 项）`];
    }
  }
};

// 列表展示顺序
const MODULE_ORDER = ['home', 'beautify', 'contacts', 'letters', 'me', 'wallet', 'mood', 'inspiration', 'divine', 'reader', 'period', 'daily', 'reminders', 'settings'];

/* ============ 导出 ============ */
export async function featureExport(id) {
  const mod = MODULES[id];
  if (!mod) return;
  toast('正在准备导出，请稍候…', 1600);
  try {
    const payload = await mod.collect();
    const doc = {
      app: APP_TAG,
      kind: KIND,
      module: id,
      moduleName: mod.name,
      version: VERSION,
      exportedAt: now(),
      payload
    };
    downloadJson(`字卡传讯_${mod.name.replace(/\s*·\s*/g, '-')}_${stampName()}.json`, doc);
    toast(`已导出「${mod.name}」`);
  } catch (e) {
    console.error(e);
    failModal('导出失败', e && e.message ? e.message : '未知错误');
  }
}

/* ============ 导入 ============ */
export function featureImportPick(id) {
  if (!MODULES[id]) return;
  const inp = $('feature-import-file');
  if (!inp) return;
  inp.value = '';
  inp.dataset.module = id;
  inp.click();
}

export async function featureImportFile(input) {
  const id = input && input.dataset ? input.dataset.module : '';
  const file = input && input.files ? input.files[0] : null;
  if (input) input.value = '';
  const mod = MODULES[id];
  if (!file || !mod) return;

  let doc;
  try {
    const text = await readFileText(file);
    doc = JSON.parse(text);
  } catch (e) {
    failModal('导入失败', '无法读取或解析该文件，请确认选择的是本站导出的 JSON 备份。\n现有数据未被修改。');
    return;
  }

  try {
    if (!isObj(doc) || doc.app !== APP_TAG || doc.kind !== KIND) fail('这不是本站导出的功能备份文件');
    if (doc.module !== id) {
      const other = MODULES[doc.module];
      fail(`该文件属于「${other ? other.name : doc.module}」，与当前导入入口不一致`);
    }
    if (!isObj(doc.payload)) fail('备份内容为空');
    if (Number(doc.version) > VERSION) fail('备份版本高于当前应用，请更新后再导入');
  } catch (e) {
    failModal('导入失败', `${e.message}。\n现有数据未被修改。`);
    return;
  }

  let payload;
  try {
    payload = mod.normalize(doc.payload);
  } catch (e) {
    failModal('数据校验未通过', `${e.message}。\n现有数据未被修改。`);
    return;
  }

  const when = isNum(doc.exportedAt) ? new Date(doc.exportedAt).toLocaleString('zh-CN') : '未知时间';
  const ok = await confirmDialog(
    `即将从「${file.name}」恢复「${mod.name}」。\n导出时间：${when}\n\n${mod.notice || '相同条目会以文件内容覆盖，其余现有数据保留。'}\n\n是否继续？`,
    '开始导入'
  );
  if (!ok) return;

  toast('正在导入，请稍候…', 1600);
  let snap = null;
  try {
    const keys = await mod.keys(payload);
    snap = await capture(keys);
    const lines = await mod.apply(payload);
    await refreshUI(id);
    const html = lines.map(l => `<div style="font-size:14px;line-height:1.9;">${escapeHtml(l)}</div>`).join('');
    showModal('导入完成', `<div style="margin-bottom:6px;font-weight:600;color:var(--text-primary);">「${escapeHtml(mod.name)}」已恢复</div>${html}`, [
      { label: '完成', cls: '', onClick: closeModal }
    ]);
    toast('导入完成');
  } catch (e) {
    console.error(e);
    if (snap) await restore(snap);
    failModal('导入失败，已回滚', `${e && e.message ? e.message : '未知错误'}\n\n已尝试恢复导入前的数据，请检查现有内容是否正常。`);
  }
}

/* ============ 导入后刷新页面显示 ============ */
async function refreshUI(id) {
  try { renderContacts(); } catch (e) {}
  try { renderMeBrief(); } catch (e) {}
  if (id === 'home' || id === 'beautify' || id === 'me') {
    try {
      const m = await import('./07-diy-todo.js');
      await m.renderHomeAvatar();
      await m.renderTodos();
    } catch (e) {}
  }
  if (id === 'letters') {
    try { const m = await import('./05-call-letter.js'); await m.renderLetterList(); } catch (e) {}
  }
  if (id === 'contacts') {
    try {
      if (state.currentContactId) {
        const m = await import('./04-chat.js');
        await m.renderChatMessages(state.currentContactId, false);
      }
    } catch (e) {}
    try { const m = await import('./05-call-letter.js'); await m.renderLetterList(); } catch (e) {}
  }
  if (id === 'mood') {
    try {
      const m = await import('./09-mood.js');
      await m.renderMoodCalendar();
      await m.renderLoveMoodCalendar();
      m.renderInspirations();
    } catch (e) {}
  }
  if (id === 'inspiration') {
    try { const m = await import('./09-mood.js'); m.renderInspirations(); } catch (e) {}
  }
  if (id === 'reader') {
    try { const m = await import('./14-reader.js'); await m.renderReaderShelf(); } catch (e) {}
  }
  if (id === 'period') {
    try {
      if ($('page-period') && $('page-period').classList.contains('active')) {
        const m = await import('./13-period.js');
        m.renderPeriodPage();
      }
    } catch (e) {}
  }
  if (id === 'daily') {
    try {
      const active = document.querySelector('.page.active');
      const m = await import('./19-daily.js');
      if (active && active.id === 'page-daily') await m.renderDailyPage();
      if (active && active.id === 'page-daily-settings') await m.renderDailySettings();
      if (active && active.id === 'page-daily-profile') await m.renderDailyProfile();
    } catch (e) {}
  }
  if (id === 'settings') {
    try {
      if (window.renderBackgroundStates) window.renderBackgroundStates();
      if (window.refreshContactMyAvatarSwitch) await window.refreshContactMyAvatarSwitch();
    } catch (e) {}
  }
  if (id === 'wallet') {
    try { if (window.renderWalletPage && $('page-wallet') && $('page-wallet').classList.contains('active')) await window.renderWalletPage(); } catch (e) {}
  }
  try { if (window.renderLoveMoodCalendar && $('page-home') && $('page-home').classList.contains('active')) await window.renderLoveMoodCalendar(); } catch (e) {}
}

/* ============ 设置页列表 ============ */
export function renderFeatureBackupList() {
  const box = $('feature-backup-list');
  if (!box) return;
  box.innerHTML = MODULE_ORDER.map(id => {
    const m = MODULES[id];
    if (!m) return '';
    return `<div class="setting-item" style="align-items:center;gap:10px;">
      <div class="setting-label" style="min-width:0;flex:1;">
        <span class="setting-icon"><svg class="i"><use href="#${m.icon}"/></svg></span>
        <span style="min-width:0;">
          <span style="display:block;">${escapeHtml(m.name)}</span>
          <span style="display:block;font-size:11px;color:var(--text-secondary);font-weight:400;line-height:1.5;">${escapeHtml(m.desc)}</span>
        </span>
      </div>
      <div style="display:flex;gap:6px;flex-shrink:0;">
        <button type="button" class="btn btn-outline" style="min-height:30px;padding:5px 10px;font-size:12px;" onclick="featureExport('${id}')" title="导出为文件">导出</button>
        <button type="button" class="btn btn-outline" style="min-height:30px;padding:5px 10px;font-size:12px;" onclick="featureImportPick('${id}')" title="从文件导入">导入</button>
      </div>
    </div>`;
  }).join('');
}

/* ============ 全量备份 / 恢复 / 重置所有数据 ============ */
const FULL_KIND = 'full-backup';
const FULL_VERSION = 1;
const FULL_STORES = ['meta', 'me', 'contacts', 'wallet'];
const TRANSIENT_META_KEYS = new Set(['catchup_lock_v1']);
function clearStore(store) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(store, 'readwrite');
    tx.objectStore(store).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
async function dumpAll() {
  const out = {};
  for (const s of FULL_STORES) {
    let list = [];
    try { list = await dbAll(s); } catch (e) { list = []; }
    if (s === 'meta') list = list.filter(r => r && !TRANSIENT_META_KEYS.has(r.k));
    out[s] = list;
  }
  return out;
}
export async function fullBackupExport() {
  toast('正在打包全部数据，请稍候…', 1600);
  try {
    const stores = await dumpAll();
    const doc = { app: APP_TAG, kind: FULL_KIND, version: FULL_VERSION, exportedAt: now(), stores };
    downloadJson(`字卡传讯_全量备份_${stampName()}.json`, doc);
    const size = (new Blob([JSON.stringify(doc)]).size / 1024 / 1024).toFixed(2);
    toast(`全量备份已导出（约 ${size} MB）`);
  } catch (e) {
    console.error(e);
    failModal('全量导出失败', e && e.message ? e.message : '未知错误');
  }
}
export async function fullBackupImport(input) {
  const file = input && input.files ? input.files[0] : null;
  if (input) input.value = '';
  if (!file) return;
  let doc;
  try {
    doc = JSON.parse(await readFileText(file));
  } catch (e) {
    failModal('全量导入失败', '无法读取或解析该文件，请确认选择的是本站导出的全量备份 JSON。\n现有数据未被修改。');
    return;
  }
  try {
    if (!isObj(doc) || doc.app !== APP_TAG || doc.kind !== FULL_KIND) fail('这不是本站导出的全量备份文件');
    if (!isObj(doc.stores)) fail('备份内容为空');
    if (Number(doc.version) > FULL_VERSION) fail('备份版本高于当前应用，请更新后再导入');
    for (const s of FULL_STORES) {
      if (doc.stores[s] === undefined) continue;
      if (!Array.isArray(doc.stores[s])) fail(`「${s}」数据格式错误`);
    }
  } catch (e) {
    failModal('全量导入失败', `${e.message}。\n现有数据未被修改。`);
    return;
  }
  const when = isNum(doc.exportedAt) ? new Date(doc.exportedAt).toLocaleString('zh-CN') : '未知时间';
  const ok = await confirmDialog(
    `即将从「${file.name}」恢复全部数据。\n导出时间：${when}\n\n恢复会先清空当前浏览器里的全部本站数据，再写入备份内容；建议先导出一次当前数据。\n\n是否继续？`,
    '开始恢复'
  );
  if (!ok) return;
  toast('正在恢复全部数据，请稍候…', 1600);
  let snap = null;
  try {
    snap = await dumpAll();
    for (const s of FULL_STORES) {
      await clearStore(s);
      const list = doc.stores[s] || [];
      for (const rec of list) await dbPut(s, rec);
    }
    showModal('全量恢复完成', `<div style="font-size:14px;line-height:1.9;">全部模块数据已写入。<br>为避免旧的内存状态覆盖新数据，请刷新页面。</div>`, [
      { label: '刷新页面', cls: 'btn', onClick: () => location.reload() }
    ]);
  } catch (e) {
    console.error(e);
    if (snap) {
      try {
        for (const s of FULL_STORES) {
          await clearStore(s);
          for (const rec of snap[s]) await dbPut(s, rec);
        }
      } catch (e2) {}
    }
    failModal('全量导入失败，已回滚', `${e && e.message ? e.message : '未知错误'}\n\n已尝试恢复导入前的数据。`);
  }
}
export async function resetAllData() {
  if (!await confirmDialog('确定要重置所有数据吗？\n联系人、聊天记录、信件、字卡、表情包、美化与全部功能记录都会被永久清空。', '继续')) return;
  if (!await confirmDialog('此操作不可撤销，且不会自动备份。\n确定已经了解，并继续重置？', '确认重置')) return;
  toast('正在重置…', 1600);
  try {
    for (const s of FULL_STORES) await clearStore(s);
    try { localStorage.clear(); } catch (e) {}
    showModal('已重置所有数据', `<div style="font-size:14px;line-height:1.9;">本站数据已清空。<br>页面将自动刷新并重新开始。</div>`, [
      { label: '刷新页面', cls: 'btn', onClick: () => location.reload() }
    ]);
    setTimeout(() => location.reload(), 1500);
  } catch (e) {
    console.error(e);
    failModal('重置失败', e && e.message ? e.message : '未知错误');
  }
}

// 内联事件入口
window.featureExport = featureExport;
window.featureImportPick = featureImportPick;
window.featureImportFile = featureImportFile;
window.renderFeatureBackupList = renderFeatureBackupList;
window.fullBackupExport = fullBackupExport;
window.fullBackupImport = fullBackupImport;
window.resetAllData = resetAllData;
