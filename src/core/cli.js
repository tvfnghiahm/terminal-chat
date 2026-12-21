import readline from 'node:readline';
import { safeLine, safeText } from './text.js';
import { renderAnsi } from './media.js';
import { COMMANDS,completeCommand,parseCommand,filteredChats,unreadChats } from './commands.js';
import { prepareAttachment,prepareImage,clipboardImage,attachmentLabel } from './attachments.js';

const stamp = value => new Date(value*1000).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
export class CLI {
  constructor(store,client,{platform,demo=false,media=true,input=process.stdin,output=process.stdout,onClose=()=>{}}={}) {
    if(!platform)throw new Error('A platform descriptor is required.');
    this.platform=platform;
    this.store=store;this.client=client;this.demo=demo;this.input=input;this.output=output;this.onClose=onClose;
    this.view='waiting';this.snapshot=[];this.active=null;this.busy=false;this.closing=false;this.shown=false;
    this.page=0;this.pageSize=30;this.search='';this.mediaEnabled=media;this.mediaEntries=[];this.previewEpoch=0;this.previewCache=new Map();
    this.previewPending=new Set();this.previewQueue=Promise.resolve();
    this.listMode='recent';this.outbox=[];this.sending=null;this.visibleIds=new Set();this.capture=null;this.captureEpoch=0;
    this.colorEnabled=!Object.hasOwn(process.env,'NO_COLOR');
    this.canSyncHistory=platform.id==='zalo'&&typeof client.syncHistory==='function';
    this.chatCommands=Object.keys(COMMANDS).filter(cmd=>cmd!=='/sync'||this.canSyncHistory);
    this.listCommands=['/read','/unread',...(this.canSyncHistory?['/sync']:[])];
    this.rl=readline.createInterface({input,output,terminal:Boolean(input.isTTY&&output.isTTY),historySize:0,prompt:'',completer:line=>this.view==='chat'?completeCommand(line,this.chatCommands):this.view==='list'?completeCommand(line,this.listCommands):[[],line]});
    // Readline echoes a submitted line before firing 'line'. Capture its
    // wrapped height before the editor clears it, then replace it in chat.
    this.beforeKey=(_str,key)=>{
      if(this.rl.terminal&&['return','enter'].includes(key?.name)){
        const cursor=this.rl.cursor;
        try{this.rl.cursor=this.rl.line.length;this.submittedRows=this.rl.getCursorPos().rows;}
        finally{this.rl.cursor=cursor;}
      }
    };
    input.prependListener('keypress',this.beforeKey);
    this.keypress=(_str,key)=>{if(key?.name==='escape'&&!this.closing){
      if(this.view==='confirm'||this.view==='capture'){
        this.captureEpoch++;this.capture=null;this.busy=false;this.view='chat';this.clearInput();this.notice('Attachment cancelled.');
      }else if(!this.busy&&(this.view==='chat'||this.view==='logout'))this.list(true);
    }};
    input.on('keypress',this.keypress);
    this.rl.on('line',line=>{
      if(['chat','confirm'].includes(this.view)&&this.rl.terminal){
        readline.moveCursor(this.output,0,-(1+(this.submittedRows||0)));
        readline.cursorTo(this.output,0);readline.clearScreenDown(this.output);
        if(typeof this.rl.prevRows==='number')this.rl.prevRows=0;
      }
      this.submittedRows=0;
      this.handle(line).catch(e=>this.notice('Error: '+safeLine(e.message||e)));
    });
    this.rl.on('SIGINT',()=>this.exit());
    this.rl.on('close',()=>{if(!this.closing)this.exit();});
    client.on('status',status=>this.status(status));
    client.on('qr',qr=>{this.print('\n'+this.platform.qrPrompt);this.print(qr);this.prompt();});
    client.on('notice',msg=>this.notice(msg));
    client.on('changed',()=>this.changed());
    client.on('directoryReady',()=>{if(this.view==='list'&&!this.closing)this.notice('Contacts/groups synchronized. Press R to refresh the numbered list.');});
    client.on('historyReady',()=>{if(this.view==='list'&&!this.closing)this.notice('Recent history synchronized. Press R to refresh the numbered list.');});
    client.on('message',m=>this.message(m));
  }
  erasePrompt() {
    if(!this.shown || !this.rl.terminal)return;
    const pos=this.rl.getCursorPos();
    readline.moveCursor(this.output,0,-pos.rows);
    readline.cursorTo(this.output,0);
    readline.clearScreenDown(this.output);
    // readline tracks the previous wrapped input rows; we've erased them ourselves.
    if (typeof this.rl.prevRows === 'number') this.rl.prevRows=0;
    this.shown=false;
  }
  clearInput(){
    if(this.rl.terminal && this.rl.line){
      this.rl.write(null,{ctrl:true,name:'e'});this.rl.write(null,{ctrl:true,name:'u'});
    }
  }
  print(s='') {this.erasePrompt();this.output.write(String(s)+'\n');}
  prompt() {
    if(this.busy||this.closing)return;
    this.rl.setPrompt(({list:'Select: ',chat:'> ',confirm:'Send attachment? [Enter/Y to send, Esc/N to cancel]: ',logout:'Logout and delete local session/cache? [y/N]: ',waiting:'(Q to quit) '})[this.view]||'> ');
    this.rl.prompt(true);this.shown=true;
  }
  paint(text,color){return this.colorEnabled?'\x1b['+color+'m'+text+'\x1b[0m':text;}
  notice(text){const line=safeLine(text);this.print(this.paint(line,/^(Error|Send failed|Logout failed)/i.test(line)?'31':'90'));this.prompt();}
  status(status) {
    if(this.closing)return;
    if((status==='Connected'||status==='Logged out') && this.view==='waiting'){this.list();return;}
    this.notice('['+status+']');
  }
  changed(){
    if(this.closing||this.view!=='list'||this.busy)return;
    clearTimeout(this.updateTimer);
    this.updateTimer=setTimeout(()=>{
      if(this.view!=='list'||this.closing||this.busy)return;
      // Keep numbered entries stable until the user requests refresh,
      // especially while a number is being typed.
      if(this.snapshot.length===0 && filteredChats(this.store,this.platform,this.listMode,this.search,c=>this.displayName(c)).length && !this.rl.line)this.list();
    },200);
  }
  list(clear=false,{keepPage=false,keepSnapshot=false}={}) {
    if(clear)this.clearInput();
    this.previewEpoch++;this.mediaEntries=[];
    this.view='list';this.active=null;this.client.active=null;
    if(!keepPage)this.page=0;
    if(!keepSnapshot)this.snapshot=filteredChats(this.store,this.platform,this.listMode,this.search,c=>this.displayName(c));
    this.page=Math.min(this.page,Math.max(0,Math.ceil(this.snapshot.length/this.pageSize)-1));
    this.print('\nTerminal Chat · '+this.platform.label+(this.demo?' [DEMO]':'')+' — '+this.client.status);
    this.print('────────────────────────────────────────');
    const start=this.page*this.pageSize;
    if(this.platform.id==='zalo')this.print(this.search?'Search all chats & contacts: '+safeLine(this.search):this.listMode==='recent'?'Recent Chats (synced/cache)':'Contacts & Groups');
    else if(this.search)this.print('Search: '+safeLine(this.search));
    if(!this.snapshot.length)this.print(this.search?'No matching chats. Press R to clear search.':(this.platform.id==='zalo'&&this.listMode==='recent'?'No recent chats cached yet. Wait for sync, press R or C for contacts.':'No chats yet. Wait for sync, then R to refresh.'));
    else this.snapshot.slice(start,start+this.pageSize).forEach((c,i)=>this.print('  '+(start+i+1)+'. '+this.displayName(c)+(this.platform.isGroup(c.id)?' [Group]':'')+(c.unread?' ('+c.unread+' unread)':'')));
    if(this.snapshot.length>this.pageSize)this.print('\n  Page '+(this.page+1)+'/'+Math.ceil(this.snapshot.length/this.pageSize)+'    N. Next    P. Previous');
    this.print('\n  R. Refresh list    L. Logout    Q. Quit    S <name>. Search');
    if(this.platform.id==='zalo')this.print('  C. Contacts & Groups    H. Recent Chats');
    this.print('  /read. Open newest unread chat    /unread. List unread chats');
    if(this.canSyncHistory)this.print('  /sync [days]. Sync older messages from phone');
    this.prompt();
  }
  displayName(c){return c?safeLine(this.platform.displayName(c)):'Chat';}
  previewSize(){
    return {columns:Math.max(2,Math.min(28,(this.output.columns||80)-4)),rows:12};
  }
  previewKey(m){
    return JSON.stringify([m.chat,m.id,m.from_me,m.participant,this.previewSize().columns]);
  }
  identity(m){return JSON.stringify([this.store.canonical(m.chat),String(m.id),Number(Boolean(m.from_me))]);}
  renderMessage(m) {
    if(!m)return null;
    if(m.id){const key=this.identity(m);if(this.visibleIds.has(key))return null;this.visibleIds.add(key);}
    const chat=this.store.getChat(m.chat);
    const sender=m.from_me?'You':(this.platform.isGroup(chat?.id)?(this.platform.senderName?.(this.store,m) || m.sender || m.participant || 'Member'):this.displayName(chat));
    const kind=this.mediaEnabled?this.platform.mediaKind(m.raw):null;
    let entry=null;
    if(kind){
      entry={m,kind,n:this.mediaEntries.length+1};
      this.mediaEntries.push(entry);
    }
    const text=entry?m.text.replace(/^\[(Image|Sticker)\]/,'['+kind+' #'+entry.n+']'):m.text;
    const parts=safeText(text).split('\n');
    this.print(this.paint(stamp(m.stamp),'90')+'  '+this.paint(safeLine(sender)+':',m.from_me?'32':'36')+' '+parts[0]);
    for(const line of parts.slice(1))this.print('    '+line);
    if(entry){
      const cached=this.previewCache.get(this.previewKey(m));
      if(cached){this.printPreviewRows(cached);entry.displayed=true;}
    }
    return entry;
  }
  printPreviewRows(rows){
    // Escape sequences are generated only by renderAnsi(), never received chat text.
    for(const row of rows)this.print('  '+row);
  }
  preview(entry,{force=false}={}){
    if(!entry||!this.mediaEnabled||(!force&&entry.displayed)||this.closing)return;
    const epoch=this.previewEpoch, key=this.previewKey(entry.m), pending=JSON.stringify([epoch,key]);
    if(this.previewPending.has(pending))return;
    if(!force&&this.previewPending.size>=6)return;
    this.previewPending.add(pending);
    const inView=()=>this.previewEpoch===epoch&&this.view==='chat'&&!this.closing;
    const task=async()=>{
      try{
        if(!inView())return;
        let rows=this.previewCache.get(key);
        if(!rows){
          const buffer=await this.client.downloadPreview(entry.m);
          if(!inView())return;
          rows=await renderAnsi(buffer,this.previewSize());
          if(!inView())return;
          this.previewCache.set(key,rows);
          if(this.previewCache.size>40)this.previewCache.delete(this.previewCache.keys().next().value);
        }
        if(inView()){
          this.print('  ['+entry.kind+' #'+entry.n+' preview]');
          this.printPreviewRows(rows);entry.displayed=true;this.prompt();
        }
      }catch(err){
        if(inView()){this.print('  ['+entry.kind+' #'+entry.n+': preview unavailable — '+safeLine(err?.message||err).slice(0,100)+']');this.prompt();}
      }finally{this.previewPending.delete(pending);}
    };
    this.previewQueue=this.previewQueue.then(task,task);
  }
  message(m) {
    if(!m||this.closing)return;
    // An SDK may emit our outbound echo before returning its authoritative
    // message ID. Buffer only that chat's self events; never dedup by text.
    if(this.sending&&m.from_me&&this.store.canonical(this.sending.chat)===this.store.canonical(m.chat)){
      this.sending.events.push(m);return;
    }
    this.deliver(m);
  }
  deliver(m){
    const chat=this.store.getChat(m.chat);
    if(['chat','confirm','capture'].includes(this.view)&&this.active&&this.store.canonical(this.active)===this.store.canonical(m.chat)){
      this.store.markRead(m.chat);const entry=this.renderMessage(m);this.preview(entry);
    }else if(!m.from_me&&this.view!=='waiting'){
      const hint=['chat','list'].includes(this.view)?' — /read to open unread chat':' — unread in chat list';
      const count=chat?.unread?(' ('+chat.unread+' unread)'):'';
      this.print(this.paint('[New message] '+this.displayName(chat)+count+hint,'33'));
    }
    this.prompt();
  }
  enqueue(text,attachment=null){
    if(this.outbox.length>=10)return this.notice('Send failed: queue is full. Wait and try again.');
    const job={chat:this.active,text,attachment,epoch:this.previewEpoch,events:[]};
    this.renderMessage({chat:job.chat,from_me:1,text,stamp:Math.floor(Date.now()/1000),raw:null});
    this.outbox.push(job);this.prompt();void this.drain();
  }
  async drain(){
    if(this.sending||this.closing)return;
    while(this.outbox.length&&!this.closing){
      const job=this.outbox[0];this.sending=job;
      let result,error;
      try{result=job.attachment?await this.client.sendAttachment(job.chat,job.attachment):await this.client.send(job.chat,job.text);}
      catch(e){error=e;}
      if(this.closing)return;
      this.sending=null;this.outbox.shift();
      const ids=new Set((Array.isArray(result)?result:[result]).filter(m=>m?.id).map(m=>this.identity(m)));
      const sameView=job.epoch===this.previewEpoch;
      if(sameView)for(const id of ids)this.visibleIds.add(id);
      for(const m of job.events)this.deliver(m);
      // In a re-opened chat the old optimistic line is not present; the
      // echoed row (or stored history) is displayed instead.
      if(error)this.notice('Send failed ('+this.displayName(this.store.getChat(job.chat))+'): '+safeLine(error.message||error)+' — '+safeLine(job.text));
    }
  }
  async captureAttachment(command,arg){
    const epoch=++this.captureEpoch;
    this.busy=true;this.view='capture';
    try{
      let a=command==='/paste'?await clipboardImage():await prepareAttachment(command.slice(1),arg);
      if(this.platform.id==='zalo'&&a.kind==='file'&&/\.(png|jpe?g|webp|gif)$/i.test(a.filename)){
        a=await prepareImage(a.data,a.filename);
      }
      if(this.closing||epoch!==this.captureEpoch)return;
      this.capture=a;
      this.print(this.paint(safeLine(attachmentLabel(a))+' · '+Math.ceil(a.data.length/1024)+' KiB','90'));
      if(a.kind==='image'&&this.mediaEnabled){
        try{const rows=await renderAnsi(a.data,this.previewSize());if(this.closing||epoch!==this.captureEpoch)return;this.printPreviewRows(rows);}catch{}
      }
      if(this.closing||epoch!==this.captureEpoch)return;
      this.busy=false;this.view='confirm';this.prompt();
    }catch(e){
      if(this.closing||epoch!==this.captureEpoch)return;
      this.busy=false;this.view='chat';this.notice('Error: '+safeLine(e.message||e));
    }
  }
  enterChat(id){
    const chat=this.store.getChat(id);
    if(!chat){this.notice('Chat no longer exists. Refresh the list.');return;}
    this.previewEpoch++;this.mediaEntries=[];this.visibleIds.clear();
    this.view='chat';this.active=chat.id;this.client.active=chat.id;
    this.store.markRead(chat.id);
    this.print('\n'+this.displayName(chat));
    this.print('────────────────────────────────────────');
    const messages=this.store.history(chat.id,50);
    if(!messages.length)this.print('(No cached messages yet)');
    for(const m of messages)this.renderMessage(m);
    this.print('────────────────────────────────────────');
    this.print('Text + Enter · Esc: back · /read: unread · /help: commands · Tab: autocomplete');
    if(this.mediaEntries.length)this.print('Media: /media <number> to show a preview again.');
    this.prompt();
    // Preview only the last three historical media items automatically.
    for(const entry of this.mediaEntries.slice(-3))this.preview(entry);
    Promise.resolve(this.client.openChat(chat.id)).catch(()=>{});
  }
  handleUnreadCommand(command){
    const {name,arg}=command;
    if(name==='/read'&&arg&&arg.toLowerCase()!=='next')return this.notice('Usage: /read [next]');
    if(name==='/unread'&&arg)return this.notice('Usage: /unread');
    const unread=unreadChats(this.store,this.active);
    if(!unread.length)return this.notice('No unread chats.');
    if(name==='/read'){
      // enterChat switches both active IDs, renders cached history and marks
      // this chat read locally. Existing outbox jobs retain their recipients.
      return this.enterChat(unread[0].id);
    }
    this.print(this.paint('Unread chats ('+unread.length+')','33'));
    for(const c of unread)this.print('  '+this.displayName(c)+(this.platform.isGroup(c.id)?' [Group]':'')+' ('+c.unread+' unread)');
    this.print('  /read to open the most recent unread chat.');
    this.prompt();
  }
  handleSyncCommand({arg}){
    if(!this.canSyncHistory)return this.notice('Phone history sync is only available for Zalo.');
    if(arg&&!/^(?:[1-9]|1[0-4])$/.test(arg))return this.notice('Usage: /sync [1-14 days] (default 7)');
    // Keep the prompt and normal messaging responsive during phone approval.
    void Promise.resolve().then(()=>this.client.syncHistory(arg?Number(arg):undefined)).catch(err=>{
      if(!this.closing)this.notice('Error: '+safeLine(err.message||err));
    });
    this.prompt();
  }
  async handle(line) {
    this.shown=false;
    if(this.busy||this.closing)return;
    const clean=line.trim();
    if(this.view==='waiting') {
      if(/^q$/i.test(clean))return this.exit();
      return this.prompt();
    }
    if(this.view==='confirm'){
      const a=this.capture;this.capture=null;this.view='chat';
      if(!clean||/^y(es)?$/i.test(clean))return this.enqueue(attachmentLabel(a),a);
      return this.notice('Attachment cancelled.');
    }
    if(this.view==='logout'){
      if(!/^y(es)?$/i.test(clean))return this.list();
      this.busy=true;
      try{
        await this.client.logout();
        this.print('Logged out. Local session and cached messages deleted.');
        return this.exit();
      }catch(err){this.busy=false;this.print('Logout failed: '+safeLine(err.message));return this.list();}
    }
    if(this.view==='list'){
      const command=parseCommand(clean);
      if(command?.name==='/sync')return this.handleSyncCommand(command);
      if(command&&['/read','/unread'].includes(command.name))return this.handleUnreadCommand(command);
      if(/^q$/i.test(clean)){if(this.client.historySyncBusy)return this.notice('Wait for history sync to finish, or Ctrl+C to quit.');if(this.outbox.length)return this.notice('Wait for queued messages before quitting. Ctrl+C to force exit.');return this.exit();}
      if(this.platform.id==='zalo'&&/^[ch]$/i.test(clean)){this.listMode=clean.toLowerCase()==='c'?'contacts':'recent';this.search='';return this.list();}
      if(/^r$/i.test(clean)){this.search='';this.list();return;}
      if(/^n$/i.test(clean)){this.page++;return this.list(false,{keepPage:true,keepSnapshot:true});}
      if(/^p$/i.test(clean)){this.page=Math.max(0,this.page-1);return this.list(false,{keepPage:true,keepSnapshot:true});}
      if(/^s\s+.+/i.test(clean)){this.search=clean.slice(1).trim();return this.list();}
      if(/^l$/i.test(clean)){if(this.client.historySyncBusy)return this.notice('Wait for history sync to finish before logout.');if(this.outbox.length)return this.notice('Wait for queued messages before logout.');this.view='logout';return this.prompt();}
      if(/^\d+$/.test(clean)) {
        const c=this.snapshot[Number(clean)-1];
        if(c&&Number(clean)>this.page*this.pageSize&&Number(clean)<=(this.page+1)*this.pageSize)return this.enterChat(c.id);
      }
      return this.notice('Select a displayed chat number, R, L, Q, N/P, or S <name>.'+(this.platform.id==='zalo'?' C contacts, H recent.':''));
    }
    if(this.view==='chat'){
      if(!clean)return this.prompt();
      const command=parseCommand(clean);
      if(command){
        const {name,arg}=command;
        if(name==='/read'||name==='/unread')return this.handleUnreadCommand(command);
        if(name==='/sync')return this.handleSyncCommand(command);
        if(name==='/help'){for(const cmd of this.chatCommands)this.print(this.paint(cmd,'36')+'  '+COMMANDS[cmd]);return this.prompt();}
        if(name==='/image'||name==='/file'||name==='/paste'){
          if(name!=='/paste'&&!arg)return this.notice('Usage: '+name+' <local path>');
          if(name==='/paste'&&arg)return this.notice('Usage: /paste');
          return this.captureAttachment(name,arg);
        }
        if(name==='/media'){
          if(!this.mediaEnabled)return this.notice('Media previews are disabled. Restart without --no-media to view them.');
          const entry=/^\d+$/.test(arg)?this.mediaEntries[Number(arg)-1]:!arg?this.mediaEntries.at(-1):null;
          if(!entry)return this.notice('Use /media <number> for a numbered image or sticker.');
          this.preview(entry,{force:true});return this.prompt();
        }
        if(!clean.startsWith('//'))return this.notice('Unknown command. /help lists commands; // sends a literal leading slash.');
      }
      this.enqueue(clean.startsWith('//')?line.replace(/^(\s*)\//,'$1'):line);
    }
  }
  async start(){
    this.print('Terminal Chat · '+this.platform.label+(this.demo?' — offline demo':''));
    this.prompt();
    try{await this.client.start();}catch(err){if(this.closing)return;this.notice('Startup failed. Check your connection and QR/session, then restart.');if(this.view==='waiting'){this.print('Quit with Q or Ctrl+C.');this.prompt();}}
  }
  async exit(){
    if(this.closing)return;
    if(this.outbox.length)this.print(this.paint('Exiting with '+this.outbox.length+' unconfirmed message(s). Check '+this.platform.label+' before retrying.','31'));
    this.closing=true;this.captureEpoch++;this.capture=null;this.outbox.length=0;this.previewEpoch++;this.previewCache.clear();clearTimeout(this.updateTimer);
    this.erasePrompt();this.input.off('keypress',this.keypress);this.input.off('keypress',this.beforeKey);
    try{await this.client.stop();}catch{}
    this.rl.close();
    try{this.store.close();}catch{}
    try{await this.onClose();}catch{}
    this.output.write('Bye.\n');
  }
}
