import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync,rmSync,existsSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LoginQRCallbackEventType as QR } from 'zca-js';
import { Store } from '../../src/providers/zalo/store.js';
import { ZaloClient } from '../../src/providers/zalo/zalo.js';
import { readSession } from '../../src/providers/zalo/session.js';

function mockAccount(){
  const listener=new EventEmitter(),requests=[],sends=[];
  listener.start=()=>{listener.emit('connected');listener.emit('cipher_key','stub');};
  listener.stop=()=>{};
  listener.requestOldMessages=type=>requests.push(type);
  const api={
    listener,getOwnId:()=>'99',getContext:()=>({imei:'mock-device',userAgent:'mock-agent',language:'vi'}),
    getCookie:()=>({serializeSync:()=>({cookies:[{key:'mock',value:'test'}]})}),
    async getAllFriends(){return [{userId:'123',displayName:'Minh'}];},
    async getAllGroups(){return {gridVerMap:{456:'1'}};},
    async getGroupInfo(){return {gridInfoMap:{456:{name:'Team'}}};},
    async sendMessage(text,id,type){sends.push({text,id,type});return {message:{msgId:101},attachment:[]};},
    async logout(){return {status:true};}
  };
  return {api,requests,sends};
}
test('QR login, session save, directory sync, bounded history, real event shapes, send, logout (mock API)',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'zalo-cli-test-'));
  const store=new Store(),{api,requests,sends}=mockAccount();
  const options={factory:()=>({loginQR:async(_opts,cb)=>{cb({type:QR.QRCodeGenerated,data:{image:'test'},actions:{abort(){}}});await new Promise(r=>setTimeout(r,10));return api;}}),qrRender:async()=> 'TEST QR'};
  const client=new ZaloClient(store,dir,options);let qr;client.on('qr',v=>qr=v);
  try{
    await client.start();
    await new Promise(r=>setImmediate(r));
    assert.equal(qr,'TEST QR');
    assert.equal(client.status,'Connected');
    assert.equal(readSession(join(dir,'session.json')).uid,'99');
    assert.deepEqual(requests,[0,1]);
    assert.equal(store.getChat('user:123').name,'Minh');
    assert.equal(store.getChat('group:456').name,'Team');
    const msg={type:0,threadId:'123',isSelf:false,data:{msgType:'webchat',uidFrom:'123',dName:'Minh',content:'Hi',ts:Date.now(),msgId:'2'}};
    api.listener.emit('old_messages',[msg],0);
    assert.equal(store.history('user:123')[0].text,'Hi');
    api.listener.emit('message',{...msg,data:{...msg.data,msgId:'3',content:'Live'}});
    assert.equal(store.getChat('user:123').unread,1);
    await client.send('group:456','Hello');
    assert.deepEqual(sends,[{text:'Hello',id:'456',type:1}]);
    // Echo from the listener must not duplicate the local outgoing message.
    api.listener.emit('message',{type:1,threadId:'456',isSelf:true,data:{msgType:'webchat',uidFrom:'99',content:'Hello',msgId:'101',ts:Date.now()}});
    assert.equal(store.history('group:456').length,1);
    api.listener.emit('old_messages',Array.from({length:400},(_,i)=>({...msg,data:{...msg.data,msgId:'old'+i,ts:Date.now()-i*1000}})),0);
    assert.equal(store.history('user:123',1000).length,301); // 300 history incl initial, plus live
    await client.logout();
    assert.equal(store.chats().length,0);
    assert.ok(!existsSync(join(dir,'session.json')));
  }finally{await client.stop();store.close();rmSync(dir,{recursive:true,force:true});}
});
test('valid persisted session restored without QR',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'zalo-session-'));
  const {api}=mockAccount(),store=new Store();
  writeFileSync(join(dir,'session.json'),JSON.stringify({cookie:[{key:'mock',value:'test'}],imei:'mock-device',userAgent:'mock-agent',uid:'99'}));
  store.chat({id:'user:888',name:'Previously cached'});
  let restored=false;
  const client=new ZaloClient(store,dir,{factory:()=>({login:async s=>{restored=s.uid==='99';return api;},loginQR:()=>{throw Error('unexpected QR');}})});
  try{await client.start();assert.ok(restored);assert.ok(store.getChat('user:888'));}
  finally{await client.stop();store.close();rmSync(dir,{recursive:true,force:true});}
});

test('sync nickname pages on directory refresh; update and remove aliases while preserving original profile names',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'zalo-alias-sync-'));
  const store=new Store(),{api}=mockAccount();
  const client=new ZaloClient(store,dir);client.api=api;client.ownId='99';
  const calls=[];
  try{
    api.getAliasList=async(count,page)=>{
      calls.push([count,page]);
      return {items:page===1?Array.from({length:100},(_,i)=>({userId:String(1000+i),alias:'Alias '+i})):[{userId:'123',alias:'Biệt danh'}],updateTime:'123'};
    };
    await client.refreshDirectory();
    assert.deepEqual(calls,[[100,1],[100,2]]);
    assert.equal(store.getChat('user:123').name,'Biệt danh');
    assert.equal(store.getChat('user:123').title,'Minh');
    assert.equal(store.chats().length,2); // nicknames alone don't create phantom threads
    assert.equal(store.aliasName('1000'),'Alias 0');
    api.getAliasList=async()=>({items:[{userId:'123',alias:'Tên mới'}],updateTime:'124'});
    await client.refreshAliases();
    assert.equal(store.getChat('user:123').name,'Tên mới');
    assert.equal(store.aliasName('1000'),null);
    api.getAliasList=async()=>({items:[],updateTime:'125'});
    await client.refreshAliases();
    assert.equal(store.getChat('user:123').name,'Minh');
  }finally{await client.stop();store.close();rmSync(dir,{recursive:true,force:true});}
});
test('failed, malformed or repeated alias page does not erase cached nickname',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'zalo-alias-fail-'));
  const store=new Store(),{api}=mockAccount(),client=new ZaloClient(store,dir);client.api=api;client.ownId='99';
  store.replaceAliases([{userId:'123',alias:'Cached nickname'}]);
  const notices=[];client.on('notice',v=>notices.push(v));
  try{
    api.getAliasList=async()=>{throw new Error('offline');};
    await client.refreshAliases();assert.equal(store.aliasName('123'),'Cached nickname');
    api.getAliasList=async()=>({items:null});
    await client.refreshAliases();assert.equal(store.aliasName('123'),'Cached nickname');
    api.getAliasList=async()=>({items:Array.from({length:100},(_,i)=>({userId:String(2000+i),alias:'New'}))});
    await client.refreshAliases();assert.equal(store.aliasName('123'),'Cached nickname');
    assert.equal(notices.length,3);
  }finally{await client.stop();store.close();rmSync(dir,{recursive:true,force:true});}
});
