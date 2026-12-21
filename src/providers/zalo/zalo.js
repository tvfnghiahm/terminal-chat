import { EventEmitter } from 'node:events';
import { writeFileSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { Zalo, LoginQRCallbackEventType as QR, ThreadType, SyncDeviceStatus } from 'zca-js';
import { threadKey,parseThread,normalizeMessage,validUid,timestamp } from './store.js';
import { MAX_MEDIA_BYTES,readBounded } from '../../core/media.js';
import { attachmentLabel, prepareImage } from '../../core/attachments.js';
import { extname } from 'node:path';
import { mediaKind } from './media-kind.js';
import { qrTerminal } from './qr.js';
import { readSession,saveSession } from './session.js';
import { HISTORY_SYNC_DEFAULT_DAYS,validSyncDays,importSyncedHistory } from './history.js';

// Only actual Zalo-hosted media, no arbitrary chat URLs, cookies or redirects to other hosts.
const mediaDomains=['zdn.vn','zalo.me','zaloapp.com'];
export function safeMediaUrl(input){
  try{
    const url=new URL(input);
    const host=url.hostname.toLowerCase();
    if(url.protocol!=='https:'||url.username||url.password||url.port||!mediaDomains.some(d=>host===d||host.endsWith('.'+d)))return null;
    return url;
  }catch{return null;}
}
export async function downloadZaloMedia(input,fetcher=fetch,parentSignal){
  let url=safeMediaUrl(input);
  if(!url)throw new Error('Unsupported or unsafe media host.');
  const signal=parentSignal?AbortSignal.any([parentSignal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000);
  for(let attempt=0;attempt<3;attempt++){
    const response=await fetcher(url,{redirect:'manual',signal,headers:{Accept:'image/*'}});
    if([301,302,303,307,308].includes(response.status)){
      const location=response.headers.get('location');
      await response.body?.cancel().catch(()=>{});
      if(!location)throw new Error('Media redirect missing.');
      url=safeMediaUrl(new URL(location,url));
      if(!url)throw new Error('Media redirect refused.');
      continue;
    }
    if(!response.ok){await response.body?.cancel().catch(()=>{});throw new Error('Media unavailable (HTTP '+response.status+').');}
    if(Number(response.headers.get('content-length')||0)>MAX_MEDIA_BYTES){await response.body?.cancel().catch(()=>{});throw new Error('Image exceeds the 8 MiB preview limit.');}
    if(!response.body)throw new Error('Empty media response.');
    return readBounded(response.body);
  }
  throw new Error('Too many media redirects.');
}

export class ZaloClient extends EventEmitter {
  constructor(store,dir,{factory=options=>new Zalo(options),qrRender=qrTerminal,fetcher=fetch}={}){
    super();
    this.store=store;this.dir=dir;this.sessionPath=join(dir,'session.json');this.qrPath=join(dir,'login-qr.png');
    this.factory=factory;this.qrRender=qrRender;this.fetcher=fetcher;
    this.status='Connecting';this.active=null;this.stopping=false;this.api=null;this.attempt=0;
    this.controller=new AbortController();this.qrEpoch=0;this.directoryBusy=false;this.historySyncBusy=false;this.cipherReady=false;
  }
  setStatus(status){this.status=status;this.emit('status',status);}
  async start(){
    const session=readSession(this.sessionPath);
    const options={
      selfListen:true,logging:false,checkUpdate:false,
      polyfill:(input,init={})=>this.fetcher(input,{...init,signal:AbortSignal.any([this.controller.signal,AbortSignal.timeout(90000),...(init.signal?[init.signal]:[])])})
    };
    let api;
    if(session){
      this.setStatus('Restoring session');
      try{api=await this.factory(options).login(session);}
      catch{
        if(this.stopping)return;
        this.emit('notice','Saved session could not be restored. Scan a new QR to sign in.');
      }
    }
    if(!api&&!this.stopping){
      this.setStatus('Awaiting QR scan');
      api=await this.factory(options).loginQR({language:'vi'},event=>this.handleQR(event));
    }
    if(this.stopping){try{api?.listener.stop();}catch{}return;}
    if(!api)throw new Error('Login did not return an account.');
    this.api=api;
    const uid=validUid(api.getOwnId());
    if(!uid)throw new Error('Could not determine logged-in account.');
    // Keep cache only if it is associated with the same account.
    if(!session?.uid||String(session.uid)!==uid)this.store.clear();
    this.ownId=uid;
    try{saveSession(this.sessionPath,api);}catch{this.emit('notice','Session could not be saved; you may need to scan again next time.');}
    this.qrEpoch++;this.qrAbort=null;rmSync(this.qrPath,{force:true});
    this.bind(api);
    this.setStatus('Connecting listener');
    api.listener.start({retryOnClose:false});
    void this.refreshDirectory();
  }
  handleQR(event){
    if(this.stopping){event.actions?.abort?.();return;}
    this.qrAbort=event.actions?.abort??null;
    switch(event.type){
      case QR.QRCodeGenerated: {
        const epoch=++this.qrEpoch;
        const image=event.data?.image;
        this.qrRender(image).then(qr=>{
          if(!this.stopping&&this.qrEpoch===epoch)this.emit('qr',qr);
        }).catch(()=>{
          if(this.stopping||this.qrEpoch!==epoch)return;
          try{
            const data=Buffer.from(String(image??'').replace(/^data:image\/png;base64,/,''),'base64');
            if(!data.length||data.length>2_000_000)throw new Error('Invalid QR');
            writeFileSync(this.qrPath,data,{mode:0o600});
            this.emit('notice','QR could not be rendered. Open '+this.qrPath+' on this machine to scan it.');
          }catch{this.emit('notice','Unable to display QR. Quit and try again.');}
        });break;
      }
      case QR.QRCodeScanned:
        this.qrEpoch++;this.setStatus('QR scanned — confirm on your phone');break;
      case QR.QRCodeExpired:
        this.qrEpoch++;this.emit('notice','QR expired. Generating another QR code…');event.actions.retry();break;
      case QR.QRCodeDeclined:
        this.qrEpoch++;this.emit('notice','Login declined on phone.');event.actions.abort();break;
      case QR.GotLoginInfo:
        this.qrEpoch++;this.setStatus('Confirming login');break;
    }
  }
  bind(api){
    const listener=api.listener;
    const current=()=>!this.stopping&&this.api===api;
    listener.on('connected',()=>{
      if(!current())return;
      this.attempt=0;this.cipherReady=false;this.historyRequested=false;this.historyBudget={0:300,1:300};this.historyNotified=new Set();
      this.setStatus('Connected');
      clearTimeout(this.historyTimer);
      this.historyTimer=setTimeout(()=>this.requestHistory(api),1000);
    });
    listener.on('cipher_key',()=>{if(current()){this.cipherReady=true;this.requestHistory(api);}});
    listener.on('message',message=>{
      if(!current())return;
      try{
        const m=this.store.message(normalizeMessage(message,this.ownId),{notify:true,active:this.active});
        if(m){this.emit('message',m);this.emit('changed');}
      }catch{this.emit('notice','A message could not be saved. Check available disk space.');}
    });
    listener.on('old_messages',(messages,type)=>{
      if(!current()||!Array.isArray(messages)||![0,1].includes(type))return;
      try{
        const budget=this.historyBudget?.[type]??0;
        if(!budget)return;
        const latest=messages.slice().sort((a,b)=>timestamp(b?.data?.ts)-timestamp(a?.data?.ts)).slice(0,budget).reverse();
        this.historyBudget[type]-=latest.length;
        this.store.transaction(()=>{for(const message of latest)this.store.message(normalizeMessage(message,this.ownId));});
        this.emit('changed');
        if(latest.length&&!this.historyNotified.has(type)){this.historyNotified.add(type);this.emit('historyReady',type);}
      }catch{this.emit('notice','Some recent history could not be saved.');}
    });
    listener.on('disconnected',()=>{if(current()){this.cipherReady=false;clearTimeout(this.historyTimer);this.setStatus('Disconnected');}});
    listener.on('closed',code=>{
      if(!current())return;
      this.cipherReady=false;clearTimeout(this.historyTimer);
      // Do not fight another device/session or reconnect after a kick.
      if(code===1000||code===3000||code===3003||this.attempt>=5){
        this.setStatus('Disconnected');this.emit('notice','Zalo listener closed ('+Number(code)+'). Quit and reopen the CLI if needed.');return;
      }
      this.setStatus('Reconnecting');
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer=setTimeout(()=>{
        if(current())try{listener.start({retryOnClose:false});}catch{this.setStatus('Disconnected');}
      },Math.min(30000,1000*2**this.attempt++));
    });
    listener.on('error',()=>{if(current())this.emit('notice','Zalo listener reported a connection error.');});
  }
  requestHistory(api){
    if(this.stopping||this.api!==api||this.historyRequested||this.status!=='Connected')return;
    this.historyRequested=true;clearTimeout(this.historyTimer);
    // One request per type; never walk history pages or call broken group-history endpoint.
    try{api.listener.requestOldMessages(ThreadType.User);}catch{}
    try{api.listener.requestOldMessages(ThreadType.Group);}catch{}
  }
  async syncHistory(days=HISTORY_SYNC_DEFAULT_DAYS){
    if(!validSyncDays(days))throw new Error('Usage: /sync [1-14 days]');
    if(this.historySyncBusy)throw new Error('History sync is already running. Check your phone.');
    const api=this.api;
    if(this.stopping||!api||this.status!=='Connected'||!this.cipherReady)throw new Error('Wait for Zalo to connect, then try /sync again.');
    if(typeof api.syncMessages!=='function')throw new Error('Phone history sync is unavailable in this SDK.');
    this.historySyncBusy=true;
    const current=()=>!this.stopping&&this.api===api;
    const start=Date.now(),from=start-days*86400000;
    let waiting=false;
    try{
      this.emit('notice','Syncing the last '+days+' day(s). Open Zalo on your phone and approve the sync if prompted.');
      const result=await api.syncMessages({from,deviceName:'Terminal Chat',messages:true,onProgress:progress=>{
        if(!current())return;
        if(progress.type==='device_status'&&progress.status===SyncDeviceStatus.WaitingConfirm&&!waiting){
          waiting=true;this.emit('notice','Waiting for approval on your phone…');
        }else if(progress.type==='conversations'&&Number.isSafeInteger(progress.total)){
          this.emit('notice','Phone sync: '+progress.total+' conversations found.');
        }
      }});
      if(!current())return;
      const stats=importSyncedHistory(this.store,result,{ownId:this.ownId,from,to:Date.now()});
      this.emit('changed');
      this.emit('notice','History sync '+(stats.errors?'partially complete':'complete')+': '+stats.imported+' new message(s), '+stats.chats+' chat(s).'
        +(stats.limited?' '+stats.limited+' beyond cache limit.':'')
        +(stats.skipped?' '+stats.skipped+' unsupported/out-of-range.':'')
        +(stats.errors?' '+stats.errors+' sync error(s); some history may be missing.':'')
        +' Press R in the list, or reopen the chat to view history.');
      return stats;
    }catch{
      if(current())throw new Error('Could not sync phone history. Keep Zalo online, approve the request and try /sync again. Existing cache retained.');
    }finally{this.historySyncBusy=false;}
  }
  async refreshAliases(api=this.api){
    if(!api||this.stopping||this.api!==api||typeof api.getAliasList!=='function')return;
    const current=()=>!this.stopping&&this.api===api;
    // The SDK exposes {items: [{userId, alias}], updateTime}, count and page.
    // Bound startup requests and leave the previous cache intact on any
    // partial/malformed response, including repeated pages.
    const count=100,maxPages=20,items=[],seen=new Set();
    try{
      for(let page=1;page<=maxPages;page++){
        const result=await api.getAliasList(count,page);
        if(!current())return;
        if(!Array.isArray(result?.items)||result.items.length>count)throw new Error('Invalid alias page.');
        for(const item of result.items){
          const uid=validUid(item?.userId);
          if(!uid||typeof item?.alias!=='string'||seen.has(uid))throw new Error('Invalid or duplicate alias entry.');
          seen.add(uid);
          if(uid!==this.ownId)items.push({userId:uid,alias:item.alias});
        }
        if(result.items.length<count){
          this.store.replaceAliases(items);
          this.emit('changed');
          return;
        }
      }
      throw new Error('Alias page limit reached.');
    }catch{if(current())this.emit('notice','Could not sync all Zalo nicknames. Previously cached names retained.');}
  }
  async refreshDirectory(){
    const api=this.api;
    if(!api||this.stopping||this.directoryBusy)return;
    this.directoryBusy=true;
    const current=()=>!this.stopping&&this.api===api;
    try{
      let friends;
      try{friends=await api.getAllFriends();}catch{if(current())this.emit('notice','Could not refresh friends. Recent chats remain available.');}
      if(!current())return;
      if(Array.isArray(friends)){
        this.store.transaction(()=>{
          for(const f of friends){
            const id=threadKey(ThreadType.User,f?.userId??f?.uid);
            if(id&&parseThread(id).id!==this.ownId)this.store.chat({id,name:f?.displayName||f?.zaloName||f?.display_name||f?.zalo_name});
          }
        });this.emit('changed');
      }
      await this.refreshAliases(api);
      if(!current())return;
      let groups;
      try{groups=await api.getAllGroups();}catch{if(current())this.emit('notice','Could not refresh groups. Recent group chats remain available.');}
      if(!current())return;
      const ids=Object.keys(groups?.gridVerMap||{}).filter(validUid);
      this.store.transaction(()=>{for(const uid of ids)this.store.chat({id:threadKey(ThreadType.Group,uid)});});
      this.emit('changed');
      // Resolve names in bounded batches. Other groups stay accessible by ID.
      const unnamed=ids.filter(uid=>!this.store.getChat(threadKey(ThreadType.Group,uid))?.title).slice(0,300);
      for(let i=0;i<unnamed.length;i+=30){
        if(!current())return;
        try{
          const info=await api.getGroupInfo(unnamed.slice(i,i+30));
          if(!current())return;
          this.store.transaction(()=>{for(const [uid,g] of Object.entries(info?.gridInfoMap||{}))this.store.chat({id:threadKey(ThreadType.Group,uid),name:g?.name});});
          this.emit('changed');
        }catch{if(current())this.emit('notice','Some group names could not be resolved.');break;}
      }
    }catch{if(current())this.emit('notice','Directory sync did not finish.');}
    finally{this.directoryBusy=false;if(current())this.emit('directoryReady');}
  }
  async openChat(id){
    this.active=id;
    const api=this.api,chat=this.store.getChat(id),thread=parseThread(id);
    if(api&&thread?.type===ThreadType.Group&&!chat?.title){
      try{
        const info=await api.getGroupInfo(thread.id);
        if(!this.stopping&&this.api===api&&info?.gridInfoMap?.[thread.id]?.name)this.store.chat({id,name:info.gridInfoMap[thread.id].name});
      }catch{}
    }
  }
  async send(id,text){
    const thread=parseThread(id),api=this.api;
    if(!thread||!api||this.status!=='Connected')throw new Error('Not connected. Wait for reconnection.');
    let result;
    try{result=await api.sendMessage(text,thread.id,thread.type);}catch{throw new Error('Zalo rejected the message or the request failed. Check your connection.');}
    if(this.stopping||this.api!==api)throw new Error('Session closed before send confirmation.');
    const msgId=result?.message?.msgId;
    if(msgId==null)throw new Error('Zalo did not return a message ID. Check Zalo before retrying.');
    const m=normalizeMessage({threadId:thread.id,type:thread.type,isSelf:true,data:{msgId,msgType:'webchat',uidFrom:this.ownId,content:text,ts:Date.now()}},this.ownId);
    if(!m)throw new Error('Zalo accepted the message but the local message ID could not be saved.');
    const saved=this.store.message(m);
    if(saved)this.emit('message',saved);
    this.emit('changed');
    return {chat:id,id:m.id,from_me:1};
  }
  async sendAttachment(id,a){
    const thread=parseThread(id),api=this.api;
    if(!thread||!api||this.status!=='Connected')throw new Error('Not connected. Wait for reconnection.');
    // SDK selects image/video upload by extension. Normalize known images even under /file.
    if(a.kind==='file'&&/\.(png|jpe?g|webp|gif)$/i.test(a.filename))a=await prepareImage(a.data,a.filename);
    const filename=extname(a.filename)?a.filename:a.filename+'.bin';
    const source={data:a.data,filename,metadata:{totalSize:a.data.length,...(a.kind==='image'?{width:a.width,height:a.height}:{})}};
    let result;
    try{result=await api.sendMessage({msg:'',attachments:[source]},thread.id,thread.type);}catch{throw new Error('Zalo upload/send failed. Check connection and file limits.');}
    if(this.stopping||this.api!==api)throw new Error('Session closed before send confirmation.');
    const ids=(result?.attachment||[]).map(r=>r?.msgId).filter(x=>x!=null);
    if(!ids.length)throw new Error('Zalo did not return an attachment ID. Check Zalo before retrying.');
    const receipts=[];
    for(const value of ids){
      if(typeof value==='number'&&!Number.isSafeInteger(value))throw new Error('Zalo returned an unsafe message ID. Check Zalo before retrying.');
      const m={chat:id,id:String(value),from_me:1,participant:'',sender:'',stamp:Math.floor(Date.now()/1000),text:attachmentLabel(a),raw:null};
      const saved=this.store.message(m);if(saved)this.emit('message',saved);receipts.push(m);
    }
    this.emit('changed');return receipts;
  }
  async downloadPreview(row){
    if(!row?.raw||!mediaKind(row.raw))throw new Error('No media metadata.');
    const meta=JSON.parse(row.raw);
    const urls=[meta.url,meta.alternate].filter(Boolean);
    if(meta.kind==='Sticker'&&meta.stickerId&&this.api&&!urls.some(safeMediaUrl)){
      try{
        const details=await this.api.getStickersDetail(meta.stickerId);
        const d=Array.isArray(details)?details.find(x=>Number(x?.id)===meta.stickerId)||details[0]:null;
        urls.push(d?.stickerWebpUrl,d?.stickerUrl);
      }catch{/* placeholder */}
    }
    let err;
    for(const url of [...new Set(urls)].filter(safeMediaUrl).slice(0,2)){
      try{return await downloadZaloMedia(url,this.fetcher,this.controller.signal);}catch(e){err=e;}
    }
    throw err||new Error('No supported media URL; open in Zalo.');
  }
  async logout(){
    if(this.historySyncBusy)throw new Error('Wait until history sync finishes before logging out.');
    if(!this.api)throw new Error('Not logged in. Quit and manage sessions in Zalo on your phone.');
    const api=this.api;
    this.stopping=true;clearTimeout(this.historyTimer);clearTimeout(this.reconnectTimer);
    try{
      const result=await api.logout();
      if(!result?.status)throw new Error('Logout rejected');
    }catch{this.stopping=false;throw new Error('Zalo logout could not be confirmed. Retry or revoke this session from your phone.');}
    this.api=null;rmSync(this.sessionPath,{force:true});rmSync(this.qrPath,{force:true});this.store.clear();
    this.setStatus('Logged out');
  }
  async stop(){
    this.stopping=true;this.qrEpoch++;clearTimeout(this.historyTimer);clearTimeout(this.reconnectTimer);
    try{this.qrAbort?.();}catch{}
    this.controller.abort();
    const api=this.api;this.api=null;
    if(api&&this.status==='Connected'){try{saveSession(this.sessionPath,api);}catch{}}
    try{api?.listener.stop();}catch{}
    try{rmSync(this.qrPath,{force:true});}catch{}
  }
}
