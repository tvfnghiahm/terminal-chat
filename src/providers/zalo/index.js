import { join } from 'node:path';
import { Store,isGroup } from './store.js';
import { ZaloClient } from './zalo.js';
import { Demo } from './demo.js';
import { mediaKind } from './media-kind.js';

export const platform={
  id:'zalo',label:'Zalo',directory:'.zalo-chat',
  qrPrompt:'Scan this QR using Zalo on your phone > QR scanner:',
  sessionPath:dir=>join(dir,'session.json'),
  isGroup,displayName:c=>c.name,mediaKind,
  senderName:(store,m)=>store.aliasName(m.participant)||m.sender||store.getChat('user:'+m.participant)?.title||m.participant||'Member',
  createStore:path=>new Store(path),
  createClient:(store,dir)=>new ZaloClient(store,dir),
  createDemo:store=>new Demo(store)
};
