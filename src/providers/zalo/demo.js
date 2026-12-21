import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { demoMedia } from '../../core/media.js';
import { HISTORY_SYNC_DEFAULT_DAYS,validSyncDays,importSyncedHistory } from './history.js';
import { mediaKind } from './media-kind.js';

export class Demo extends EventEmitter {
  constructor(store){super();this.store=store;this.status='Connecting';this.active=null;this.timers=new Set();}
  start(){
    const now=Math.floor(Date.now()/1000);
    const seed=[
      ['user:111','Minh',['Mai đi cà phê không?','Ok, hẹn chiều mai nhé!']],
      ['group:222','Development Team',['Pull request is ready.','Cảm ơn nhé!']],
      ['user:333','Linh',['Hôm nay thế nào?']],
      ['group:444','Gia đình',['Mọi người ăn cơm chưa?']]
    ];
    seed.forEach(([id,name,lines],i)=>{
      this.store.chat({id,name,unread:i===1?2:0,last:now-i*100});
      lines.forEach((text,j)=>this.store.message({chat:id,id:randomUUID(),from_me:Number(j===1),participant:'',sender:name,text,stamp:now-i*100-10+j,raw:null}));
    });
    for(const [i,kind] of ['Image','Sticker'].entries()){
      this.store.message({chat:seed[0][0],id:randomUUID(),from_me:0,participant:'',sender:'Minh',stamp:now-3+i,text:'['+kind+']'+(kind==='Image'?' Ảnh đi chơi':''),raw:JSON.stringify({kind,demo:true})});
    }
    this.store.chat({id:'user:555',name:'New contact (no history)'});
    this.status='Connected';this.emit('status',this.status);this.emit('changed');
  }
  async syncHistory(days=HISTORY_SYNC_DEFAULT_DAYS){
    if(!validSyncDays(days))throw new Error('Usage: /sync [1-14 days]');
    const now=Date.now(),ts=now-3600000;
    const result={conversations:[{threadId:'555',type:0,lastTs:ts,messages:[{msgId:'99001',cliMsgId:'99001',uidFrom:'555',ts,msgType:1,status:5,content:'Demo: tin nhắn trước khi đăng nhập'}]}],errors:[]};
    const stats=importSyncedHistory(this.store,result,{ownId:'999',from:now-days*86400000,to:now});
    this.emit('changed');
    this.emit('notice','Demo history sync: '+stats.imported+' new sample message(s). Press R or reopen the chat.');
  }
  async openChat(id){this.active=id;}
  async downloadPreview(row){return demoMedia(mediaKind(row.raw));}
  async send(id,text){
    if(this.status!=='Connected')throw new Error('Not connected');
    const mk=(value,fromMe)=>({chat:id,id:randomUUID(),from_me:Number(fromMe),participant:'',sender:this.store.getChat(id)?.name,stamp:Math.floor(Date.now()/1000),text:value,raw:null});
    const sent=this.store.message(mk(text,true));this.emit('message',sent);
    const timer=setTimeout(()=>{
      this.timers.delete(timer);
      const reply=this.store.message(mk('Demo reply: '+text,false),{notify:true,active:this.active});
      if(reply)this.emit('message',reply);this.emit('changed');
    },1100);
    this.timers.add(timer);return sent;
  }
  async sendAttachment(id,a){return this.send(id,'['+(a.kind==='image'?'Image':'File')+'] '+a.filename);}
  async logout(){await this.stop();this.store.clear();this.status='Logged out';this.emit('status',this.status);}
  async stop(){for(const timer of this.timers)clearTimeout(timer);this.timers.clear();}
}
