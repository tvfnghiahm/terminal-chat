import { join } from 'node:path';
import { Store } from './store.js';
import { WhatsApp } from './whatsapp.js';
import { Demo } from './demo.js';
import { mediaKind } from './media-kind.js';

export const platform={
  id:'whatsapp',label:'WhatsApp',directory:'.wa-chat',
  qrPrompt:'Scan this QR using WhatsApp > Linked Devices > Link a device:',
  sessionPath:dir=>join(dir,'auth','creds.json'),
  isGroup:id=>typeof id==='string'&&id.endsWith('@g.us'),
  displayName:c=>c.name===c.id&&c.id.endsWith('@s.whatsapp.net')?'+'+c.id.split('@')[0]:c.name===c.id&&c.id.endsWith('@lid')?'Unknown contact (LID '+c.id.split('@')[0]+')':c.name,
  senderName:(store,m)=>store.contactName(m.participant)||m.sender||(m.participant?.endsWith('@lid')?'LID '+m.participant.split('@')[0]:m.participant)||'Member',
  mediaKind,
  createStore:path=>new Store(path),
  createClient:(store,dir)=>new WhatsApp(store,join(dir,'auth')),
  createDemo:store=>new Demo(store)
};
