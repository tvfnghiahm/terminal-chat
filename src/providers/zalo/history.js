import { parseThread, safeText, threadKey, validUid } from './store.js';

export const HISTORY_SYNC_DEFAULT_DAYS=7;
export const HISTORY_SYNC_MAX_DAYS=14;
export const validSyncDays=days=>Number.isInteger(days)&&days>=1&&days<=HISTORY_SYNC_MAX_DAYS;

const labels=new Map([[31,'Voice message'],[32,'Image'],[36,'Sticker'],[37,'Drawing'],[38,'Shared content'],[43,'Location'],[44,'Video'],[46,'File'],[49,'Image']]);
const messageStamp=value=>typeof value==='number'&&Number.isFinite(value)&&value>0?Math.floor(value/1000):0;
const safeId=value=>typeof value==='string'&&/^[0-9]{1,40}$/.test(value)&&value!=='0'?value:null;

// The phone-sync API returns a different schema than listener messages.
// Never store raw sync metadata, URLs, disappearing content or unresolved senders.
export function normalizeSyncedMessage(conversation,message,ownId){
  const chat=threadKey(conversation?.type,conversation?.threadId),thread=parseThread(chat);
  const sender=validUid(message?.uidFrom),own=validUid(ownId);
  if(!thread||!sender||!own||![3,4,5].includes(message?.status))return null;
  if(thread.type===0&&sender!==own&&sender!==thread.id)return null;
  const clientId=safeId(message.cliMsgId);
  const id=safeId(message.msgId)||(message.msgId==='0'&&clientId?'sync-client:'+clientId:null);
  const stamp=messageStamp(message.ts);
  if(!id||!stamp)return null;
  let text;
  if(Number(message.meta?.ttl)>0)text='[Disappearing message — open in Zalo]';
  else if(labels.has(message.msgType))text='['+labels.get(message.msgType)+']';
  else if(message.msgType===1&&typeof message.content==='string'){
    text=Array.isArray(message.meta?.attachs)&&message.meta.attachs.length?'[Attachment]':safeText(message.content);
  }else return null;
  if(!text)return null;
  return {chat,id,from_me:Number(sender===own),participant:thread.type===1?sender:'',sender:'',text,stamp,raw:null};
}

// Import the newest supported messages per thread and across the response.
// The SDK itself fetches the full requested date window; these are local save limits.
export function importSyncedHistory(store,result,{ownId,from,to=Date.now(),perChat=50,total=1000}){
  if(!Array.isArray(result?.conversations)||!Array.isArray(result?.errors))throw new Error('Invalid phone sync response.');
  const stats={imported:0,chats:0,skipped:0,limited:0,duplicates:0,errors:result.errors.length};
  const lower=Math.floor(from/1000),upper=Math.floor(to/1000);
  const inWindow=stamp=>stamp>0&&stamp>=lower&&stamp<=upper;
  const threads=new Map();
  for(const conversation of result.conversations){
    const chat=threadKey(conversation?.type,conversation?.threadId);
    if(!parseThread(chat)||!Array.isArray(conversation.messages)){
      stats.skipped+=Array.isArray(conversation?.messages)?conversation.messages.length:0;
      continue;
    }
    let entry=threads.get(chat);
    if(!entry){entry={chat,last:0,rows:new Map()};threads.set(chat,entry);}
    const last=messageStamp(conversation.lastTs);
    if(inWindow(last))entry.last=Math.max(entry.last,last);
    for(const message of conversation.messages){
      const row=normalizeSyncedMessage(conversation,message,ownId);
      if(!row||!inWindow(row.stamp)){stats.skipped++;continue;}
      entry.last=Math.max(entry.last,row.stamp);
      const key=row.id+':'+row.from_me;
      if(entry.rows.has(key)){stats.duplicates++;continue;}
      entry.rows.set(key,row);
    }
  }
  const candidates=[];
  for(const entry of threads.values()){
    const rows=[...entry.rows.values()].sort((a,b)=>b.stamp-a.stamp);
    stats.limited+=Math.max(0,rows.length-perChat);
    candidates.push(...rows.slice(0,perChat));
  }
  candidates.sort((a,b)=>b.stamp-a.stamp);
  stats.limited+=Math.max(0,candidates.length-total);
  store.transaction(()=>{
    for(const entry of threads.values()){
      if(entry.last){store.chat({id:entry.chat,last:entry.last});stats.chats++;}
    }
    for(const row of candidates.slice(0,total).reverse()){
      if(store.message(row))stats.imported++;
      else stats.duplicates++;
    }
  });
  return stats;
}
