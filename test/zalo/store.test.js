import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store,normalizeMessage,parseThread,threadKey,safeLine } from '../../src/providers/zalo/store.js';
const data={msgId:'101',msgType:'webchat',uidFrom:'1234567890123456789',dName:'Minh',ts:'1730000000000',content:'Xin chào',ttl:0};
const dm={type:0,threadId:'1234567890123456789',isSelf:false,data};
test('preserve Zalo IDs as strings and distinguish users/groups',()=>{
  assert.equal(threadKey(0,dm.threadId),'user:'+dm.threadId);
  assert.equal(threadKey(1,dm.threadId),'group:'+dm.threadId);
  assert.equal(threadKey(0,1234567890123456789),null);
  assert.deepEqual(parseThread('group:'+dm.threadId),{type:1,id:dm.threadId});
});
test('normalize real ZCA-like message payloads, captions and sticker metadata',()=>{
  const m=normalizeMessage(dm,'99');
  assert.equal(m.text,'Xin chào');assert.equal(m.from_me,0);assert.equal(m.stamp,1730000000);
  const own=normalizeMessage({...dm,isSelf:true},'99');assert.equal(own.from_me,1);
  const img=normalizeMessage({...dm,data:{...data,msgType:'chat.photo',content:{thumb:'https://f63.zdn.vn/photo.jpg',title:'Ảnh'}}},'99');
  assert.equal(img.text,'[Image] Ảnh');assert.equal(JSON.parse(img.raw).kind,'Image');
  const sticker=normalizeMessage({...dm,data:{...data,msgType:'chat.sticker',content:{sticker_id:42}}},'99');
  assert.equal(JSON.parse(sticker.raw).stickerId,42);
  assert.equal(normalizeMessage({...dm,data:{...data,ttl:100}},'99').raw,null);
  assert.equal(normalizeMessage({...dm,data:{...data,msgType:'reaction'}},'99'),null);
  assert.equal(safeLine('\x1b[2Jhello\nfriend'),'hello friend');
});
test('store: sort recent, unread, dedup, clear and reopen',()=>{
  const dir=mkdtempSync(join(tmpdir(),'zalo-db-'));
  try{
    const path=join(dir,'chat.sqlite');let s=new Store(path);
    s.chat({id:'user:99',name:'Contact'});
    const m=normalizeMessage(dm,'99');s.message(m,{notify:true});
    assert.equal(s.chats()[0].id,m.chat);
    assert.equal(s.getChat(m.chat).unread,1);
    assert.equal(s.message(m,{notify:true}),null);
    assert.equal(s.getChat(m.chat).unread,1);
    s.markRead(m.chat);s.close();
    s=new Store(path);assert.equal(s.history(m.chat)[0].text,'Xin chào');assert.equal(s.getChat(m.chat).unread,0);
    s.clear();assert.equal(s.chats().length,0);s.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('Zalo saved nickname overrides profile name in chats, group sender and search without rewriting original names',async()=>{
  const {platform}=await import('../../src/providers/zalo/index.js');
  const {filteredChats}=await import('../../src/core/commands.js');
  const s=new Store();
  try{
    const uid='1234567890123456789',id='user:'+uid,group='group:'+uid;
    s.chat({id,name:'Nguyễn Văn Minh',last:10});
    s.chat({id:group,name:'Team'});
    s.replaceAliases([{userId:uid,alias:'Bạn thân'}]);
    assert.equal(s.getChat(id).name,'Bạn thân');
    assert.equal(s.getChat(id).title,'Nguyễn Văn Minh');
    assert.equal(s.getChat(group).name,'Team');
    assert.equal(platform.senderName(s,{participant:uid,sender:'Original'}),'Bạn thân');
    assert.equal(platform.senderName(s,{participant:'111',sender:'Original'}),'Original');
    assert.deepEqual(filteredChats(s,platform,'recent','ban than',c=>c.name).map(c=>c.id),[id]);
    assert.deepEqual(filteredChats(s,platform,'recent','nguyen van minh',c=>c.name).map(c=>c.id),[id]);
    s.chat({id,name:'Profile updated'});
    assert.equal(s.getChat(id).name,'Bạn thân');
    s.replaceAliases([]);assert.equal(s.getChat(id).name,'Profile updated');
  }finally{s.close();}
});
test('alias snapshot persists across restart and clears on logout; invalid snapshot preserves previous alias',()=>{
  const dir=mkdtempSync(join(tmpdir(),'zalo-alias-test-'));
  try{
    const path=join(dir,'chat.sqlite');let s=new Store(path);
    s.chat({id:'user:123',name:'Original',last:1});
    s.replaceAliases([{userId:'123',alias:'Nickname'}]);
    assert.throws(()=>s.replaceAliases([{userId:'bad',alias:'invalid'}]),/Invalid alias entry/);
    s.close();s=new Store(path);
    assert.equal(s.getChat('user:123').name,'Nickname');
    s.clear();assert.equal(s.aliasName('123'),null);s.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});
