import { EventEmitter } from 'node:events';
import { rm, mkdir, chmod } from 'node:fs/promises';
import { MAX_MEDIA_BYTES, readBounded } from '../../core/media.js';
import { mediaKind } from './media-kind.js';

export class WhatsApp extends EventEmitter {
  constructor(store, authDir) {
    super();
    this.store = store; this.authDir = authDir;
    this.status = 'Connecting'; this.active = null;
    this.stopping = false; this.socket = null; this.attempt = 0;
    this.saveQueue = Promise.resolve();
  }
  setStatus(s) { this.status=s; this.emit('status',s); }
  async start() {
    const [wa, qr, pino] = await Promise.all([
      import('@whiskeysockets/baileys'), import('qrcode-terminal'), import('pino')
    ]);
    this.wa = wa; this.qrcode = qr.default; this.logger = pino.default({level:'silent'});
    this.encode = message => JSON.stringify(message,wa.BufferJSON.replacer);
    await this.connect();
  }
  async connect() {
    if (this.stopping) return;
    await mkdir(this.authDir,{recursive:true,mode:0o700});
    await chmod(this.authDir,0o700);
    await this.saveQueue;
    if (this.stopping) return;
    const wa=this.wa;
    const {state,saveCreds} = await wa.useMultiFileAuthState(this.authDir);
    const sock = wa.default({
      auth: state, logger: this.logger,
      browser: wa.Browsers.macOS('Desktop'), syncFullHistory: false,
      markOnlineOnConnect: false,
      getMessage: async key => {
        const raw=this.store.raw(key);
        return raw ? JSON.parse(raw,wa.BufferJSON.reviver) : undefined;
      }
    });
    this.socket=sock;
    this.setStatus('Connecting');
    sock.ev.on('creds.update', () => {
      this.saveQueue = this.saveQueue.then(()=>saveCreds()).catch(()=>this.emit('notice','Could not save session credentials. Check disk permissions.'));
    });
    sock.ev.on('connection.update', update => {
      if (this.stopping || this.socket !== sock) return;
      if (update.qr) {
        this.setStatus('Awaiting QR scan');
        this.qrcode.generate(update.qr,{small:true},qr=>this.emit('qr',qr));
      }
      if(update.connection==='open') {
        this.attempt=0; this.setStatus('Connected');
        void this.restoreCachedMappings(sock);
      }
      if(update.connection==='close') {
        this.socket=null;
        const code=update.lastDisconnect?.error?.output?.statusCode;
        if (code === wa.DisconnectReason.loggedOut) {
          this.setStatus('Logged out');
          this.emit('notice','Device was unlinked. Choose L to clear local data, then start again.');
        } else if (code === wa.DisconnectReason.connectionReplaced || code === wa.DisconnectReason.badSession || code === wa.DisconnectReason.forbidden) {
          this.setStatus('Disconnected');
          this.emit('notice','Session rejected or replaced (code '+code+'). Check Linked Devices on your phone.');
        } else {
          this.setStatus('Reconnecting');
          if(this.attempt>=8){this.setStatus('Disconnected');this.emit('notice','Reconnect limit reached. Quit and start again when your network is available.');return;}
          const delay=code===wa.DisconnectReason.restartRequired ? 500 : Math.min(30000,1000*2**this.attempt);
          this.attempt++;
          this.timer=setTimeout(()=>this.connect().catch(err=>this.failed(err)),delay);
        }
      }
    });
    const guard = fn => payload => {
      if(this.stopping || this.socket!==sock) return;
      try { fn(payload); } catch { this.emit('notice','A sync event could not be saved. Check disk space or permissions.'); }
    };
    const changed = () => this.emit('changed');
    const messages = (items,notify) => {
      const newMessages=[];
      this.store.transaction(()=>{
        for (const m of items) {
          const saved=this.store.message(m,{notify,active:this.active,encode:this.encode});
          if(saved && notify) newMessages.push(saved);
        }
      });
      for(const msg of newMessages) this.emit('message',msg);
    };
    sock.ev.on('messaging-history.set',guard(({chats=[],contacts=[],messages:items=[],lidPnMappings=[]})=>{
      this.store.transaction(()=>{
        for(const pair of lidPnMappings)this.store.alias(pair?.lid,pair?.pn);
        for(const c of contacts) this.store.contact(c);
        for(const c of chats) this.store.chat(c);
        for(const m of items) this.store.message(m,{encode:this.encode});
      }); changed();
    }));
    sock.ev.on('lid-mapping.update',guard(pair=>{this.store.transaction(()=>this.store.alias(pair?.lid,pair?.pn));changed();}));
    sock.ev.on('chats.upsert',guard(items=>{this.store.transaction(()=>items.forEach(c=>this.store.chat(c))); changed();}));
    sock.ev.on('chats.update',guard(items=>{this.store.transaction(()=>items.forEach(c=>this.store.chat(c))); changed();}));
    sock.ev.on('chats.delete',guard(items=>{this.store.transaction(()=>items.forEach(id=>this.store.deleteChat(id))); changed();}));
    sock.ev.on('contacts.upsert',guard(items=>{this.store.transaction(()=>items.forEach(c=>this.store.contact(c))); changed();}));
    sock.ev.on('contacts.update',guard(items=>{this.store.transaction(()=>items.forEach(c=>this.store.contact(c))); changed();}));
    sock.ev.on('groups.upsert',guard(items=>{this.store.transaction(()=>items.forEach(c=>this.store.chat({id:c.id,subject:c.subject}))); changed();}));
    sock.ev.on('groups.update',guard(items=>{this.store.transaction(()=>items.forEach(c=>this.store.chat({id:c.id,subject:c.subject}))); changed();}));
    sock.ev.on('messages.upsert',guard(({messages:items,type})=>{messages(items,type==='notify'); changed();}));
  }
  // Reuse mappings already persisted by Baileys from previous sessions.
  // This is a local key-store lookup, not a contact enumeration request.
  async restoreCachedMappings(sock){
    const mapping=sock.signalRepository?.lidMapping;
    if(!mapping?.getPNsForLIDs)return;
    try{
      const lids=this.store.cachedLids();
      for(let i=0;i<lids.length;i+=100){
        const pairs=await mapping.getPNsForLIDs(lids.slice(i,i+100));
        if(this.stopping||this.socket!==sock)return;
        if(pairs?.length){
          this.store.transaction(()=>{for(const pair of pairs)this.store.alias(pair?.lid,pair?.pn);});
          this.emit('changed');
        }
      }
    }catch{/* a missing mapping is normal; continue with names available */}
  }
  failed(err) {
    this.setStatus('Disconnected');
    this.emit('notice','Connection failed: '+String(err?.message||err).slice(0,240));
  }
  async send(id,text) {return this.sendContent(id,{text});}
  async sendAttachment(id,a){
    return this.sendContent(id,a.kind==='image'?{image:a.data}:{document:a.data,mimetype:a.mimetype,fileName:a.filename});
  }
  async sendContent(id,content) {
    if(!this.socket || this.status!=='Connected') throw new Error('Not connected. Wait for reconnection and try again.');
    const msg=await this.socket.sendMessage(this.store.canonical(id),content);
    if(!msg?.key?.id) throw new Error('WhatsApp did not return a message ID.');
    if(this.stopping)throw new Error('Session closed before send confirmation.');
    const saved=this.store.message(msg,{encode:this.encode});
    if(saved) this.emit('message',saved);
    this.emit('changed');
    return {chat:this.store.canonical(id),id:msg.key.id,from_me:1};
  }
  async downloadPreview(row) {
    if(!row?.raw || !mediaKind(row.raw))throw new Error('No normal media available.');
    if(!this.wa)throw new Error('Not connected.');
    const message=JSON.parse(row.raw,this.wa.BufferJSON.reviver);
    const media=message.imageMessage||message.stickerMessage;
    // Use the existing encrypted-history thumbnail if present; no new network request.
    const thumbnail=media?.jpegThumbnail;
    if(ArrayBuffer.isView(thumbnail)&&thumbnail.byteLength&&thumbnail.byteLength<=MAX_MEDIA_BYTES)return Buffer.from(thumbnail.buffer,thumbnail.byteOffset,thumbnail.byteLength);
    if(!this.socket||this.status!=='Connected')throw new Error('Media requires a connection.');
    const bytes=Number(media?.fileLength?.toNumber?.()??media?.fileLength??0);
    if(bytes>MAX_MEDIA_BYTES)throw new Error('Image exceeds the 8 MiB preview limit.');
    const key={remoteJid:row.chat,id:row.id,fromMe:Boolean(row.from_me)};
    if(row.participant)key.participant=row.participant;
    const stream=await this.socket.downloadMediaMessage({key,message},'stream',{options:{signal:AbortSignal.timeout(12000)}});
    return readBounded(stream);
  }
  async openChat(id) {
    this.active=id;
    const chat=this.store.getChat(id);
    if(chat && chat.id.endsWith('@g.us') && !chat.title && this.socket && this.status==='Connected') {
      try {
        const info=await this.socket.groupMetadata(chat.id);
        if(info?.subject && this.store.getChat(chat.id)) this.store.chat({id:chat.id,subject:info.subject});
      }catch{/* display ID if no metadata */}
    }
  }
  async logout() {
    if(this.status!=='Logged out' && (!this.socket || this.status!=='Connected')) {
      throw new Error('Reconnect first, or unlink this device on your phone before clearing local data.');
    }
    this.stopping=true; clearTimeout(this.timer);
    try { if(this.socket) await this.socket.logout(); }
    catch(e){this.stopping=false;throw e;}
    this.socket=null;
    await this.saveQueue;
    await rm(this.authDir,{recursive:true,force:true});
    this.store.clear();
    this.setStatus('Logged out');
  }
  async stop() {
    this.stopping=true;clearTimeout(this.timer);
    const sock=this.socket;this.socket=null;
    try { sock?.end(undefined); }catch{}
    await this.saveQueue;
  }
}
