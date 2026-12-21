import { DatabaseSync } from 'node:sqlite';
import { safeLine, safeText } from '../../core/text.js';
export { safeLine, safeText };
export function validUid(value){
  if(typeof value==='number'&&!Number.isSafeInteger(value))return null;
  const id=String(value??'');
  return /^[0-9]{1,25}$/.test(id)&&id!=='0'?id:null;
}
export function threadKey(type,uid){
  const id=validUid(uid);
  return id&&(type===0||type===1)?(type===1?'group:':'user:')+id:null;
}
export function parseThread(key){
  const match=/^(user|group):([1-9][0-9]{0,24})$/.exec(key??'');
  if(!match)return null;
  return {type:match[1]==='group'?1:0,id:match[2]};
}
export const isGroup=key=>parseThread(key)?.type===1;
const now=()=>Math.floor(Date.now()/1000);
export function timestamp(value){
  const num=Number(value);
  if(!Number.isFinite(num)||num<=0)return now();
  return Math.floor(num>1e11?num/1000:num);
}
function parseContent(content){
  if(typeof content==='object'&&content!==null)return content;
  if(typeof content==='string'){
    try{const parsed=JSON.parse(content);return parsed&&typeof parsed==='object'?parsed:null;}catch{}
  }
  return null;
}
function stickerId(c){
  const value=Number(c?.sticker_id??c?.stickerId??c?.id);
  return Number.isSafeInteger(value)&&value>0?value:null;
}
// Map known ZCA message types. Keep only preview metadata, not whole wire payloads.
export function normalizeMessage(message,ownId){
  if(!message?.data)return null;
  const d=message.data;
  const chat=threadKey(message.type,message.threadId);
  if(!chat)return null;
  const fromMe=Boolean(message.isSelf)||String(d.uidFrom)==='0'||(ownId&&String(d.uidFrom)===String(ownId));
  const rawId=d.msgId??d.realMsgId??d.cliMsgId;
  if(typeof rawId==='number'&&!Number.isSafeInteger(rawId))return null;
  const id=String(rawId??'');
  if(!id||id.length>100)return null;
  const msgType=String(d.msgType??'');
  const sender=safeLine(d.dName||'');
  const ttl=Number(d.ttl||0);
  let text,media=null;
  if(ttl>0)text='[Disappearing message — open in Zalo]';
  else if(['chat.photo','chat.gif','chat.image','chat.photo.album'].includes(msgType)) {
    const c=parseContent(d.content)||{};
    const url=typeof c.thumb==='string'&&c.thumb?c.thumb:typeof c.href==='string'?c.href:null;
    text='[Image]'+(c.title?' '+safeText(c.title):'');
    media={kind:'Image',url,alternate:typeof c.href==='string'?c.href:null};
  }else if(msgType==='chat.sticker'){
    const c=parseContent(d.content)||{};
    const url=typeof c.stickerWebpUrl==='string'?c.stickerWebpUrl:typeof c.stickerUrl==='string'?c.stickerUrl:typeof c.thumb==='string'?c.thumb:null;
    text='[Sticker]';media={kind:'Sticker',url,stickerId:stickerId(c)};
  }else if(msgType==='webchat'||msgType==='chat.text'||(!msgType&&typeof d.content==='string')){
    if(typeof d.content!=='string')return null;
    text=safeText(d.content);
  }else if(/video/i.test(msgType))text='[Video]';
  else if(/voice|audio/i.test(msgType))text='[Voice message]';
  else if(/file/i.test(msgType)){const c=parseContent(d.content);text='[File]'+(c?.title?' '+safeText(c.title):'');}
  else if(/link|webcontent/i.test(msgType)){
    const c=parseContent(d.content);
    text='[Link]'+(c?.title?' '+safeText(c.title):'');
  }else return null; // No reaction/undo/receipt or unsupported service events.
  return {chat,id,from_me:Number(Boolean(fromMe)),participant:isGroup(chat)?validUid(d.uidFrom)||'':'',sender,text,stamp:timestamp(d.ts),raw:media?JSON.stringify(media):null};
}

export class Store {
  constructor(path=':memory:') {
    this.db=new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,title TEXT,last INTEGER NOT NULL DEFAULT 0,unread INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS messages(chat TEXT NOT NULL,id TEXT NOT NULL,from_me INTEGER NOT NULL,participant TEXT NOT NULL DEFAULT '',sender TEXT,text TEXT NOT NULL,stamp INTEGER NOT NULL,raw TEXT,PRIMARY KEY(chat,id,from_me));
      CREATE INDEX IF NOT EXISTS chat_history ON messages(chat,stamp);
      CREATE TABLE IF NOT EXISTS friend_aliases(uid TEXT PRIMARY KEY,alias TEXT NOT NULL);
    `);
  }
  transaction(fn){
    this.db.exec('BEGIN');
    try{const result=fn();this.db.exec('COMMIT');return result;}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  canonical(id){return id;}
  chat({id,name,last=0,unread=null}){
    if(!parseThread(id))return;
    const title=safeLine(name||'')||null;
    this.db.prepare(`INSERT INTO chats VALUES(?,?,?,COALESCE(?,0)) ON CONFLICT(id) DO UPDATE SET title=COALESCE(excluded.title,chats.title),last=MAX(chats.last,excluded.last),unread=COALESCE(?,chats.unread)`).run(id,title,last,unread,unread);
  }
  message(m,{notify=false,active=null}={}){
    if(!m||!parseThread(m.chat))return null;
    // Profile names and aliases are stored separately. Incoming messages can fill a missing profile name.
    const known=this.getChat(m.chat);
    this.chat({id:m.chat,name:!known?.title&&!m.from_me&&!isGroup(m.chat)?m.sender:null,last:m.stamp});
    const count=this.db.prepare('INSERT OR IGNORE INTO messages VALUES(?,?,?,?,?,?,?,?)').run(m.chat,m.id,m.from_me,m.participant||'',m.sender||null,safeText(m.text),m.stamp,m.raw||null).changes;
    if(!count){
      if(m.raw)this.db.prepare('UPDATE messages SET raw=? WHERE chat=? AND id=? AND from_me=? AND raw IS NULL').run(m.raw,m.chat,m.id,m.from_me);
      return null;
    }
    if(notify&&!m.from_me&&active!==m.chat)this.db.prepare('UPDATE chats SET unread=unread+1 WHERE id=?').run(m.chat);
    return m;
  }
  replaceAliases(items){
    const rows=new Map();
    for(const item of items){
      const uid=validUid(item?.userId);
      if(!uid||typeof item?.alias!=='string')throw new Error('Invalid alias entry.');
      const alias=safeLine(item.alias);
      if(alias)rows.set(uid,alias);
      else rows.delete(uid);
    }
    // Replace only after a complete, validated server snapshot.
    this.transaction(()=>{
      this.db.exec('DELETE FROM friend_aliases');
      const insert=this.db.prepare('INSERT INTO friend_aliases VALUES (?,?)');
      for(const [uid,alias] of rows)insert.run(uid,alias);
    });
  }
  aliasName(uid){
    uid=validUid(uid);
    return uid?this.db.prepare('SELECT alias FROM friend_aliases WHERE uid=?').get(uid)?.alias??null:null;
  }
  chats(){
    return this.db.prepare(`SELECT c.*,COALESCE(a.alias,c.title,CASE WHEN c.id LIKE 'group:%' THEN 'Group ' ELSE 'User ' END || substr(c.id,instr(c.id,':')+1)) AS name
      FROM chats c LEFT JOIN friend_aliases a ON c.id LIKE 'user:%' AND a.uid=substr(c.id,6)
      ORDER BY c.last DESC,COALESCE(a.alias,c.title,c.id) COLLATE NOCASE,c.id`).all();
  }
  getChat(id){
    return this.db.prepare(`SELECT c.*,COALESCE(a.alias,c.title,CASE WHEN c.id LIKE 'group:%' THEN 'Group ' ELSE 'User ' END || substr(c.id,instr(c.id,':')+1)) AS name
      FROM chats c LEFT JOIN friend_aliases a ON c.id LIKE 'user:%' AND a.uid=substr(c.id,6) WHERE c.id=?`).get(id);
  }
  history(id,limit=50){return this.db.prepare('SELECT * FROM (SELECT rowid AS seq,* FROM messages WHERE chat=? ORDER BY stamp DESC,rowid DESC LIMIT ?) ORDER BY stamp ASC,seq ASC').all(id,limit);}
  markRead(id){this.db.prepare('UPDATE chats SET unread=0 WHERE id=?').run(id);}
  clear(){this.db.exec('DELETE FROM messages; DELETE FROM chats; DELETE FROM friend_aliases; VACUUM;');}
  close(){this.db.close();}
}
