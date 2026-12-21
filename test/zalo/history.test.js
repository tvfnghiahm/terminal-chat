import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, normalizeMessage } from '../../src/providers/zalo/store.js';
import { normalizeSyncedMessage, importSyncedHistory } from '../../src/providers/zalo/history.js';
import { ZaloClient } from '../../src/providers/zalo/zalo.js';

const now=Date.now(),from=now-86400000;
const msg=(overrides={})=>({msgId:'12345678901234567890',cliMsgId:'456',uidFrom:'111',ts:now-3600000,msgType:1,status:5,content:'Tin nhắn cũ',...overrides});
const convo=(messages,overrides={})=>({type:0,threadId:'111',lastTs:now-3600000,messages,...overrides});
const response=(conversations,errors=[])=>({conversations,errors});
const options={ownId:'99',from,to:now};

test('phone-sync schema: preserve 64-bit IDs, senders, timestamps, content and safe placeholders',()=>{
  const base=normalizeSyncedMessage(convo([]),msg(),options.ownId);
  assert.deepEqual(base,{chat:'user:111',id:'12345678901234567890',from_me:0,participant:'',sender:'',text:'Tin nhắn cũ',stamp:Math.floor((now-3600000)/1000),raw:null});
  assert.equal(normalizeSyncedMessage(convo([]),msg({uidFrom:'99',msgId:'0'}),'99').id,'sync-client:456');
  assert.equal(normalizeSyncedMessage(convo([]),msg({uidFrom:'99'}),'99').from_me,1);
  assert.equal(normalizeSyncedMessage(convo([],{type:1,threadId:'333'}),msg({uidFrom:'222'}),'99').participant,'222');
  assert.equal(normalizeSyncedMessage(convo([]),msg({msgType:32,content:'private-url'}),'99').text,'[Image]');
  assert.equal(normalizeSyncedMessage(convo([]),msg({msgType:36,content:'{}'}),'99').text,'[Sticker]');
  assert.equal(normalizeSyncedMessage(convo([]),msg({meta:{ttl:60},content:'secret'}),'99').text,'[Disappearing message — open in Zalo]');
  assert.equal(normalizeSyncedMessage(convo([]),msg({meta:{attachs:[{}]},content:'private-url'}),'99').text,'[Attachment]');
  assert.equal(normalizeSyncedMessage(convo([]),msg({content:'\x1b[31mtext'}),'99').text,'text');
  for(const invalid of [{uidFrom:null},{uidFrom:'222'},{msgId:'0',cliMsgId:'0'},{status:2},{status:0},{msgType:999},{ts:0},{msgId:123}]){
    assert.equal(normalizeSyncedMessage(convo([]),msg(invalid),'99'),null);
  }
  assert.equal(normalizeSyncedMessage(convo([],{threadId:null}),msg(),'99'),null);
});

test('import old history into Recent Chats without unread or duplicate live rows; preserve nicknames and newer activity',()=>{
  const store=new Store();
  try{
    store.chat({id:'user:111',name:'Actual name',last:Math.floor(now/1000),unread:3});
    store.replaceAliases([{userId:'111',alias:'Nickname'}]);
    const duplicate=msg({msgId:'123'});
    store.message(normalizeMessage({type:0,threadId:'111',data:{msgId:'123',uidFrom:'111',msgType:'webchat',content:'Live copy',ts:duplicate.ts}},'99'));
    const history=response([convo([duplicate,msg(),msg({msgId:'124',uidFrom:'99',ts:now-7200000})]),convo([msg({uidFrom:'222'})],{threadId:'222'}),convo([],{threadId:'333',type:1,lastTs:now-5000})]);
    const stats=importSyncedHistory(store,history,options);
    assert.deepEqual(stats,{imported:3,chats:3,skipped:0,limited:0,duplicates:1,errors:0});
    assert.equal(store.getChat('user:111').name,'Nickname');
    assert.equal(store.getChat('user:111').last,Math.floor(now/1000));
    assert.equal(store.getChat('user:111').unread,3);
    assert.equal(store.getChat('user:222').unread,0);
    assert.ok(store.getChat('group:333').last>0);
    assert.deepEqual(store.history('user:111').map(m=>m.text),['Tin nhắn cũ','Live copy','Tin nhắn cũ']);
    assert.equal(importSyncedHistory(store,history,options).imported,0);
    assert.equal(store.history('user:111').length,3);
  }finally{store.close();}
});
test('import applies date window and newest-first per-chat/global limits; partial errors retain usable history',()=>{
  const store=new Store();
  try{
    const messages=Array.from({length:55},(_,i)=>msg({msgId:String(i+1),ts:now-i*1000}));
    const stats=importSyncedHistory(store,response([
      convo([...messages,msg({msgId:'100',ts:from-1000}),msg({msgId:'101',uidFrom:null})]),
      convo([msg({msgId:'200',uidFrom:'222',ts:now-2000})],{threadId:'222'}),
      convo([msg()],{threadId:null})
    ],[{partition:'unavailable',code:1}]),{...options,total:10});
    assert.equal(stats.imported,10);
    assert.equal(stats.limited,46);
    assert.equal(stats.skipped,3);
    assert.equal(stats.errors,1);
    assert.equal(store.history('user:222').length,1);
    assert.equal(store.history('user:111').length,9);
    assert.deepEqual(store.history('user:111').map(m=>m.id),['9','8','7','6','5','4','3','2','1']);
    assert.throws(()=>importSyncedHistory(store,{conversations:null},options),/Invalid/);
    assert.equal(store.history('user:111').length,9);
  }finally{store.close();}
});

test('Zalo sync waits for cipher, uses SDK phone sync, locks repeated requests, handles partial response and safe failure',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'tc-phone-history-')),store=new Store();
  const listener=new EventEmitter();listener.requestOldMessages=()=>{};listener.stop=()=>{};
  const api={listener};
  const client=new ZaloClient(store,dir);client.api=api;client.ownId='99';client.bind(api);
  const notices=[],events=[];client.on('notice',v=>notices.push(v));client.on('message',v=>events.push(v));
  let finish,call;
  api.syncMessages=opts=>{call=opts;return new Promise(resolve=>{finish=resolve;});};
  try{
    listener.emit('connected');
    await assert.rejects(client.syncHistory(),/Wait for Zalo/);
    listener.emit('cipher_key','key');
    await assert.rejects(client.syncHistory(15),/Usage/);
    const pending=client.syncHistory(1);
    assert.equal(client.historySyncBusy,true);
    assert.equal(call.messages,true);
    assert.equal(call.deviceName,'Terminal Chat');
    assert.ok(Math.abs(call.from-(Date.now()-86400000))<1000);
    await assert.rejects(client.syncHistory(1),/already running/);
    await assert.rejects(client.logout(),/Wait until history sync/);
    call.onProgress({type:'device_status',status:3});
    call.onProgress({type:'device_status',status:3});
    assert.equal(notices.filter(s=>s.includes('Waiting for approval')).length,1);
    finish(response([convo([msg()])],[{partition:'x',code:1}]));
    assert.equal((await pending).imported,1);
    assert.equal(client.historySyncBusy,false);
    assert.equal(events.length,0);
    assert.equal(store.getChat('user:111').unread,0);
    assert.match(notices.at(-1),/partially complete/);
    api.syncMessages=async()=>{throw new Error('private data');};
    await assert.rejects(client.syncHistory(),/Existing cache retained/);
    assert.equal(client.historySyncBusy,false);
    assert.equal(store.history('user:111').length,1);
    // A result arriving after exit must not repopulate/modify the local cache.
    api.syncMessages=()=>new Promise(resolve=>{finish=resolve;});
    const late=client.syncHistory();
    await client.stop();
    finish(response([convo([msg({msgId:'777'})])]));
    await late;
    assert.equal(store.history('user:111').length,1);
  }finally{await client.stop();store.close();rmSync(dir,{recursive:true,force:true});}
});
