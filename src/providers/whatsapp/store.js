import { DatabaseSync } from 'node:sqlite';
import { safeLine, safeText } from '../../core/text.js';
export { safeLine, safeText };
export const isChat = id => typeof id === 'string' && /@(?:s\.whatsapp\.net|lid|g\.us)$/.test(id);
const number = x => {
  const n = Number(x?.toNumber?.() ?? x ?? 0);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
};
const ts = x => number(x) || Math.floor(Date.now()/1000);

export function messageText(message) {
  let m = message;
  for (let i = 0; i < 6 && m; i++) {
    if (m.imageMessage?.viewOnce || m.videoMessage?.viewOnce) return '[View-once message — open on phone]';
    if (m.ephemeralMessage) return '[Disappearing message — open on phone]';
    if (m.viewOnceMessage || m.viewOnceMessageV2 || m.viewOnceMessageV2Extension) return '[View-once message — open on phone]';
    const inner = m.documentWithCaptionMessage?.message;
    if (!inner) break;
    m = inner;
  }
  if (!m || typeof m !== 'object') return null;
  if (typeof m.conversation === 'string') return m.conversation;
  if (typeof m.extendedTextMessage?.text === 'string') return m.extendedTextMessage.text;
  for (const [key, label] of [
    ['imageMessage','Image'], ['videoMessage','Video'], ['audioMessage','Audio'],
    ['documentMessage','File'], ['stickerMessage','Sticker'],
    ['locationMessage','Location'], ['liveLocationMessage','Location'],
    ['contactMessage','Contact'], ['contactsArrayMessage','Contacts'],
    ['pollCreationMessage','Poll'], ['pollCreationMessageV3','Poll']
  ]) {
    if (m[key]) return '['+label+']'+((m[key].caption||m[key].fileName) ? ' '+(m[key].caption||m[key].fileName) : '');
  }
  // Skip protocol, reaction, receipt and empty service records.
  return null;
}

export class Store {
  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, title TEXT, last INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS contacts(id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS aliases(id TEXT PRIMARY KEY, canonical TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages(chat TEXT NOT NULL, id TEXT NOT NULL, from_me INTEGER NOT NULL, participant TEXT NOT NULL DEFAULT '', sender TEXT, text TEXT NOT NULL, stamp INTEGER NOT NULL, raw TEXT, PRIMARY KEY(chat,id,from_me,participant));
      CREATE INDEX IF NOT EXISTS messages_chat_stamp ON messages(chat,stamp);
    `);
  }
  transaction(fn) {
    this.db.exec('BEGIN');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (err) { this.db.exec('ROLLBACK'); throw err; }
  }
  canonical(id) {
    return this.db.prepare('SELECT canonical FROM aliases WHERE id=?').get(id)?.canonical ?? id;
  }
  alias(a,b) {
    if (!isChat(a) || !isChat(b) || a.endsWith('@g.us') || b.endsWith('@g.us')) return;
    a = this.canonical(a); b = this.canonical(b);
    if (a === b) return;
    const [target, source] = a.endsWith('@lid') ? [a,b] : [b,a];
    this.db.prepare('INSERT INTO aliases VALUES (?,?) ON CONFLICT(id) DO UPDATE SET canonical=excluded.canonical').run(source,target);
    this.db.prepare('UPDATE aliases SET canonical=? WHERE canonical=?').run(target,source);
    const old = this.db.prepare('SELECT * FROM chats WHERE id=?').get(source);
    if (old) {
      this.db.prepare(`INSERT INTO chats VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=COALESCE(chats.title,excluded.title), last=MAX(chats.last,excluded.last), unread=MAX(chats.unread,excluded.unread)`).run(target,old.title,old.last,old.unread);
      this.db.prepare('DELETE FROM chats WHERE id=?').run(source);
    }
    this.db.prepare('INSERT OR IGNORE INTO messages SELECT ?,id,from_me,participant,sender,text,stamp,raw FROM messages WHERE chat=?').run(target,source);
    this.db.prepare('DELETE FROM messages WHERE chat=?').run(source);
    const contact = this.db.prepare('SELECT name FROM contacts WHERE id=?').get(source);
    if (contact) this.db.prepare('INSERT OR IGNORE INTO contacts VALUES(?,?)').run(target,contact.name);
  }
  contact(c) {
    if (!c || !isChat(c.id)) return;
    if (isChat(c.lid)) this.alias(c.id,c.lid);
    if (isChat(c.phoneNumber)) this.alias(c.id,c.phoneNumber);
    const name = safeLine(c.name || c.verifiedName || c.notify || '');
    if (name) this.db.prepare('INSERT INTO contacts VALUES (?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name').run(this.canonical(c.id),name);
  }
  chat(c) {
    if (!c || !isChat(c.id)) return;
    const id = this.canonical(c.id);
    const title = safeLine(c.name || c.subject || '') || null;
    const last = number(c.conversationTimestamp ?? c.lastMessageRecvTimestamp);
    const unread = c.unreadCount == null ? null : number(c.unreadCount);
    this.db.prepare(`INSERT INTO chats VALUES(?,?,?,COALESCE(?,0))
      ON CONFLICT(id) DO UPDATE SET title=COALESCE(excluded.title,chats.title), last=MAX(chats.last,excluded.last), unread=COALESCE(?,chats.unread)`).run(id,title,last,unread,unread);
  }
  message(m, {notify=false, active=null, encode} = {}) {
    const key = m?.key;
    if (!key?.id || !isChat(key.remoteJid)) return null;
    const body = messageText(m.message);
    if (body === null) return null;
    if (isChat(key.remoteJidAlt)) this.alias(key.remoteJid,key.remoteJidAlt);
    const chat = this.canonical(key.remoteJid);
    const fromMe = Number(Boolean(key.fromMe));
    const group = chat.endsWith('@g.us');
    const participant = group ? String(key.participant || key.participantAlt || '') : '';
    const sender = safeLine(m.pushName || '') || null;
    const text = safeText(body);
    const stamp = ts(m.messageTimestamp);
    this.chat({id:chat,conversationTimestamp:stamp});
    if (!group && !fromMe && sender) {
      this.db.prepare('INSERT OR IGNORE INTO contacts VALUES(?,?)').run(chat,sender);
    }
    const raw = encode && !m.message.ephemeralMessage && !m.message.viewOnceMessage && !m.message.viewOnceMessageV2 && !m.message.viewOnceMessageV2Extension && !m.message.imageMessage?.viewOnce && !m.message.videoMessage?.viewOnce ? encode(m.message) : null;
    if(fromMe && this.db.prepare('SELECT 1 FROM messages WHERE chat=? AND id=? AND from_me=1').get(chat,key.id))return null;
    const inserted = this.db.prepare('INSERT OR IGNORE INTO messages VALUES (?,?,?,?,?,?,?,?)').run(chat,key.id,fromMe,participant,sender,text,stamp,raw).changes;
    if (!inserted) return null;
    if (notify && !fromMe && (!active || this.canonical(active) !== chat)) {
      this.db.prepare('UPDATE chats SET unread=unread+1 WHERE id=?').run(chat);
    }
    return {chat,id:key.id,from_me:fromMe,participant,sender,text,stamp,raw};
  }
  chats() {
    return this.db.prepare(`SELECT c.*, COALESCE(c.title,ct.name,c.id) AS name FROM chats c LEFT JOIN contacts ct ON ct.id=c.id ORDER BY c.last DESC,c.id ASC`).all();
  }
  getChat(id) {
    return this.db.prepare(`SELECT c.*,COALESCE(c.title,ct.name,c.id) AS name FROM chats c LEFT JOIN contacts ct ON ct.id=c.id WHERE c.id=?`).get(this.canonical(id));
  }
  history(id,limit=50) {
    return this.db.prepare('SELECT * FROM (SELECT rowid AS seq,* FROM messages WHERE chat=? ORDER BY stamp DESC,rowid DESC LIMIT ?) ORDER BY stamp ASC,seq ASC').all(this.canonical(id),limit);
  }
  raw(key) {
    if (!key?.remoteJid || !key.id) return;
    if(key.fromMe)return this.db.prepare('SELECT raw FROM messages WHERE chat=? AND id=? AND from_me=1').get(this.canonical(key.remoteJid),key.id)?.raw;
    const row = this.db.prepare('SELECT raw FROM messages WHERE chat=? AND id=? AND from_me=? AND participant=?').get(this.canonical(key.remoteJid),key.id,Number(Boolean(key.fromMe)),key.remoteJid.endsWith('@g.us') ? (key.participant||key.participantAlt||'') : '');
    return row?.raw;
  }
  markRead(id) { this.db.prepare('UPDATE chats SET unread=0 WHERE id=?').run(this.canonical(id)); }
  deleteChat(id) {
    if (!isChat(id)) return;
    const canonical = this.canonical(id);
    this.db.prepare('DELETE FROM messages WHERE chat=?').run(canonical);
    this.db.prepare('DELETE FROM chats WHERE id=?').run(canonical);
  }
  clear() { this.db.exec('DELETE FROM messages; DELETE FROM chats; DELETE FROM contacts; DELETE FROM aliases;'); this.db.exec('VACUUM'); }
  close() { this.db.close(); }
}
