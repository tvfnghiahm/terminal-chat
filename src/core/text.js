import { stripVTControlCharacters } from 'node:util';
export const safeText=value=>stripVTControlCharacters(String(value??'')).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'').replace(/\r/g,'');
export const safeLine=value=>safeText(value).replace(/\s+/g,' ').trim();
