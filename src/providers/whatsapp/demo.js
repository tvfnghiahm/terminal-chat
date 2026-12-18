import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { demoMedia } from '../../core/media.js';
import { mediaKind } from './media-kind.js';
export class Demo extends EventEmitter {
  constructor(store){super();this.store=store;this.status='Connecting';this.active=null;this.timers=new Set();}
  start(){
    const now=Math.floor(Date.now()/1000);
    const seed=[
      ['111@s.whatsapp.net','Flynn',['Hey! Is the task ready?','Yes, almost done.']],
      ['111-222@g.us','Development Team',['Pull request is ready for review.','Great, thanks!']],
      ['333@s.whatsapp.net','Alex',['See you tomorrow!']],
      ['444@s.whatsapp.net','Family',['How are you?']]
    ];
    seed.forEach(([id,name,lines],i)=>{
      this.store.chat({id,name,unreadCount:i===1?2:0,conversationTimestamp:now-i*100});
      lines.forEach((text,j)=>this.store.message({key:{remoteJid:id,id:randomUUID(),fromMe:j===1},pushName:name,messageTimestamp:now-i*100-10+j,message:{conversation:text}}));
    });
    for(const [i,message] of [
      {imageMessage:{caption:'View from my hike!'}},
      {stickerMessage:{}}
    ].entries()){
      this.store.message({key:{remoteJid:seed[0][0],id:randomUUID(),fromMe:false},pushName:'Flynn',messageTimestamp:now-3+i,message},{encode:JSON.stringify});
    }
    this.status='Connected';this.emit('status',this.status);this.emit('changed');
  }
  async openChat(id){this.active=id;}
  async downloadPreview(row){return demoMedia(mediaKind(row.raw));}
  async send(id,text){
    if(this.status!=='Connected')throw new Error('Not connected');
    const mk=(text,fromMe)=>({key:{remoteJid:id,id:randomUUID(),fromMe},pushName:this.store.getChat(id)?.name,messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:text}});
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
