import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, messageText, safeLine } from '../../src/providers/whatsapp/store.js';

const a='123@s.whatsapp.net', b='456@s.whatsapp.net', lid='789@lid';
const mk=(chat,id,text,fromMe=false,stamp=77)=>({key:{remoteJid:chat,id,fromMe},message:{conversation:text},messageTimestamp:stamp,pushName:'Alice'});

test('history sync, sorted chats and unread',()=>{
  const s=new Store();
  s.chat({id:a,name:'Alice',unreadCount:2,conversationTimestamp:10});
  s.chat({id:b,name:'Bob',conversationTimestamp:20});
  assert.deepEqual(s.chats().map(c=>c.id),[b,a]);
  s.message(mk(a,'m1','Hello'),{notify:true});
  assert.equal(s.chats()[0].id,a);
  assert.equal(s.getChat(a).unread,3);
  assert.equal(s.message(mk(a,'m1','Hello'),{notify:true}),null);
  assert.equal(s.getChat(a).unread,3);
  s.markRead(a);
  s.message(mk(a,'m2','Live'),{notify:true,active:a});
  assert.equal(s.getChat(a).unread,0);
  assert.deepEqual(s.history(a).map(m=>m.text),['Hello','Live']);
  s.close();
});
test('sent message and received echo are deduplicated and raw lookup is directional',()=>{
  const s=new Store();
  const m=mk(a,'one','Hello',true);
  s.message(m,{encode:JSON.stringify});
  assert.equal(s.message(m),null);
  assert.deepEqual(JSON.parse(s.raw(m.key)),m.message);
  assert.equal(s.raw({...m.key,fromMe:false}),undefined);
  s.close();
});
test('alias merges phone and LID chat history',()=>{
  const s=new Store();
  s.chat({id:a,name:'Alice',unreadCount:2});
  s.message(mk(a,'one','Old'));
  s.chat({id:lid});
  s.message({...mk(lid,'two','New'),key:{remoteJid:lid,remoteJidAlt:a,id:'two',fromMe:false}});
  assert.equal(s.chats().length,1);
  assert.equal(s.getChat(a).name,'Alice');
  assert.deepEqual(s.history(lid).map(m=>m.text),['Old','New']);
  s.close();
});
test('persist database, then clear on logout',()=>{
  const dir=mkdtempSync(join(tmpdir(),'wa-chat-test-'));
  try{
    const db=join(dir,'test.sqlite');
    let s=new Store(db);s.message(mk(a,'one','Saved'));s.close();
    s=new Store(db);assert.equal(s.history(a)[0].text,'Saved');
    s.clear();assert.equal(s.chats().length,0);assert.equal(s.history(a).length,0);s.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('ignore status channels and protocol messages; protect terminal from escapes',()=>{
  const s=new Store();
  assert.equal(s.message(mk('status@broadcast','m','no')),null);
  assert.equal(s.message({key:{remoteJid:a,id:'protocol'},message:{protocolMessage:{}}}),null);
  assert.equal(messageText({imageMessage:{caption:'hello'}}),'[Image] hello');
  assert.equal(messageText({viewOnceMessage:{message:{imageMessage:{caption:'private'}}}}),'[View-once message — open on phone]');
  assert.equal(safeLine('\x1b[2Jbad\nname'),'bad name');
  s.close();
});
