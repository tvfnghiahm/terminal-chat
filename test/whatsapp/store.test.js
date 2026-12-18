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

test('old cached ID title cannot mask a synced contact name; name-only updates preserve good names',()=>{
  const s=new Store();
  try{
    // Simulate the persisted v0.3 schema and ID-valued title/name.
    s.db.prepare('INSERT INTO chats VALUES(?,?,?,?)').run(lid,lid,20,1);
    s.db.prepare('INSERT INTO contacts VALUES(?,?)').run(lid,lid);
    s.contact({id:lid,notify:'Profile name'});
    assert.equal(s.getChat(lid).name,'Profile name');
    s.contact({id:a,lid,name:'Saved Alice'});
    s.contact({id:lid,notify:'Later profile'});
    s.contact({id:lid,name:'@789'});
    s.chat({id:lid,name:lid});
    assert.equal(s.getChat(lid).name,'Saved Alice');
    assert.equal(s.chats()[0].name,'Saved Alice');
    assert.equal(s.getChat(lid).unread,1);
  }finally{s.close();}
});

test('LID mapping resolves a contact stored only by phone including device-specific IDs',()=>{
  const s=new Store();
  try{
    s.contact({id:a,name:'Alice'});
    s.chat({id:lid,conversationTimestamp:100});
    s.alias(lid,'123:0@s.whatsapp.net');
    assert.equal(s.getChat(lid).name,'Alice');
    assert.equal(s.canonical(a),lid);
    s.alias(a,'999@lid'); // conflict: never merge a second LID
    s.chat({id:'999@lid'});
    assert.equal(s.getChat(a).name,'Alice');
    assert.equal(s.getChat('999@lid').name,'999@lid');
    s.alias(a,b); // same namespace is not proof of identity
    assert.equal(s.canonical(b),b);
  }finally{s.close();}
});

test('history chat display name and LID fields are used even without contacts.upsert',()=>{
  const s=new Store();
  try{
    s.contact({id:a,username:'alice.username'});
    s.chat({id:lid,pnJid:a,displayName:'Alice in history',conversationTimestamp:10});
    assert.equal(s.getChat(a).id,lid);
    assert.equal(s.getChat(lid).name,'Alice in history');
    s.chat({id:b,displayName:'Bob saved'});
    assert.equal(s.getChat(b).name,'Bob saved');
  }finally{s.close();}
});

test('recover cached incoming push name and never interpret a LID as a phone number',async()=>{
  const {platform}=await import('../../src/providers/whatsapp/index.js');
  const s=new Store();
  try{
    s.chat({id:lid});
    assert.equal(platform.displayName(s.getChat(lid)),'Unknown contact (LID 789)');
    s.alias(lid,a);
    assert.equal(platform.displayName(s.getChat(lid)),'+123');
    s.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?,?,?)').run(lid,'1',0,'','Alice from cached message','hi',99,null);
    assert.equal(s.getChat(lid).name,'Alice from cached message');
  }finally{s.close();}
});

test('group sender resolves saved contact name through participantAlt without changing group identity',async()=>{
  const {platform}=await import('../../src/providers/whatsapp/index.js');
  const s=new Store();
  try{
    s.contact({id:a,name:'Alice from contacts'});
    const group='12345@g.us';
    const m=s.message({key:{remoteJid:group,participant:lid,participantAlt:a,id:'g1',fromMe:false},message:{conversation:'Hi'},messageTimestamp:100});
    assert.equal(m.chat,group);
    assert.equal(m.participant,lid);
    assert.equal(platform.senderName(s,m),'Alice from contacts');
    assert.equal(s.canonical(a),lid);
    assert.equal(s.getChat(group).id,group);
  }finally{s.close();}
});
