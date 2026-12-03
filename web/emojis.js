import { EMOJI_CATALOG, EMOJI_CATEGORIES, POPULAR_EMOJIS } from './emoji-data.js';

export { EMOJI_CATALOG, EMOJI_CATEGORIES } from './emoji-data.js';
export const EMOJI_RECENT_LIMIT = 24;
export const EMOJI_STORAGE_KEY = 'gambcord.emoji.recents.v1';
const entriesByEmoji = new Map(EMOJI_CATALOG.map(entry => [entry.emoji, entry]));
const normalise = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[:_-]+/gu,' ').replace(/\s+/gu,' ').trim();
const searchable = new Map(EMOJI_CATALOG.map(entry => [entry.emoji, normalise([entry.name, ...entry.keywords, ...entry.aliases].join(' '))]));

export function searchEmojis(query = '', category = 'all') {
  const words = normalise(String(query ?? '').slice(0,80)).split(' ').filter(Boolean);
  return EMOJI_CATALOG.filter(entry => (category === 'all' || entry.category === category)
    && words.every(word => entry.emoji.includes(word) || searchable.get(entry.emoji).includes(word)));
}

export function readRecentEmojis(storage, key = EMOJI_STORAGE_KEY) {
  try {
    const value = storage?.getItem(key);
    if (!value || value.length > 16384) return [];
    const saved = JSON.parse(value);
    if (!Array.isArray(saved)) return [];
    return [...new Set(saved.slice(0,128).filter(emoji => typeof emoji === 'string' && entriesByEmoji.has(emoji)))].slice(0,EMOJI_RECENT_LIMIT);
  } catch { return []; }
}

export function rememberEmoji(storage, emoji, key = EMOJI_STORAGE_KEY) {
  const recent = readRecentEmojis(storage,key);
  if (!entriesByEmoji.has(emoji)) return recent;
  const next = [emoji, ...recent.filter(value => value !== emoji)].slice(0,EMOJI_RECENT_LIMIT);
  try { storage?.setItem(key,JSON.stringify(next)); } catch { /* Choosing an emoji also works when local storage is unavailable. */ }
  return next;
}

function element(doc, tag, attrs = {}, text = '') {
  const node = doc.createElement(tag);
  for (const [key,value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else node.setAttribute(key,String(value));
  }
  if (text) node.textContent = text;
  return node;
}

function searchIcon(doc) {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('width','18');svg.setAttribute('height','18');
  svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.8');svg.setAttribute('aria-hidden','true');
  const circle = doc.createElementNS(svg.namespaceURI,'circle');circle.setAttribute('cx','10.5');circle.setAttribute('cy','10.5');circle.setAttribute('r','6.5');
  const path = doc.createElementNS(svg.namespaceURI,'path');path.setAttribute('d','m16 16 4.5 4.5');path.setAttribute('stroke-linecap','round');
  svg.append(circle,path);return svg;
}

/**
 * Reusable, browser-local picker for message composition and reactions.
 * The caller owns popover positioning, outside-click handling and disposal.
 * Selection is returned as (emoji, catalogEntry); no messages are sent here.
 */
export function createEmojiPicker({
  document: doc = globalThis.document,
  onSelect,
  onClose = () => {},
  isAvailable = () => true,
  mode = 'message',
  storage,
  storageKey = EMOJI_STORAGE_KEY,
} = {}) {
  if (!doc?.createElement || typeof onSelect !== 'function') throw new TypeError('A document and emoji selection callback are required.');
  let localStorage = storage;
  if (localStorage === undefined) { try { localStorage = doc.defaultView?.localStorage; } catch { localStorage = null; } }
  let recent = readRecentEmojis(localStorage,storageKey), category = 'all', disposed = false;
  const active = () => !disposed && isAvailable();
  const requestClose = () => { if (disposed) return;disposed = true;onClose(); };
  const root = element(doc,'section',{class:'emoji-picker','aria-label':mode === 'reaction' ? 'Choose a reaction' : 'Choose an emoji'});
  const header = element(doc,'header',{class:'emoji-picker-header'});
  const title = element(doc,'div',{class:'emoji-picker-title'});
  title.append(element(doc,'span',{class:'emoji-picker-mark','aria-hidden':'true'},'✦'),
    element(doc,'h2',{},mode === 'reaction' ? 'Add a reaction' : 'Emojis'));
  const close = element(doc,'button',{type:'button',class:'emoji-picker-close','aria-label':'Close emoji picker',title:'Close'},'×');
  close.addEventListener('click',requestClose);
  header.append(title,close);
  const field = element(doc,'label',{class:'emoji-search-field'});
  const search = element(doc,'input',{type:'search',class:'emoji-search',placeholder:'Search emojis…',maxlength:'80',autocomplete:'off',spellcheck:'false','aria-label':'Search emojis'});
  field.append(searchIcon(doc),search);
  const nav = element(doc,'div',{class:'emoji-categories',role:'toolbar','aria-label':'Emoji categories'});
  const results = element(doc,'div',{class:'emoji-results','aria-label':'Emoji choices'});
  const status = element(doc,'span',{class:'emoji-results-status',role:'status','aria-live':'polite'});
  const clear = element(doc,'button',{type:'button',class:'emoji-clear-recents',hidden:'','aria-label':'Clear recent emojis'},'Clear recent');
  const summary = element(doc,'div',{class:'emoji-results-summary'});summary.append(status,clear);
  const footer = element(doc,'footer',{class:'emoji-preview'});
  const previewIcon = element(doc,'span',{class:'emoji-preview-icon','aria-hidden':'true'},'🎮');
  const previewName = element(doc,'strong',{},'Game controller');
  const previewAlias = element(doc,'span',{class:'emoji-preview-alias'},':video_game:');
  const previewText = element(doc,'div',{class:'emoji-preview-copy'});previewText.append(previewName,previewAlias);
  const hint = element(doc,'span',{class:'emoji-keyboard-hint'},'Enter to choose');
  footer.append(previewIcon,previewText,hint);
  const categories = [{id:'all',name:'All emojis',icon:'✦'},{id:'recent',name:'Recently used',icon:'◷'},...EMOJI_CATEGORIES];
  const buttons = () => [...results.querySelectorAll('.emoji-choice')];
  const preview = entry => { previewIcon.textContent = entry.emoji;previewName.textContent = entry.name;previewAlias.textContent = ':' + entry.aliases[0] + ':'; };
  const focusEmoji = button => {
    if (!button) return;
    for (const item of buttons()) item.tabIndex = item === button ? 0 : -1;
    button.focus();
    try { button.scrollIntoView?.({block:'nearest',inline:'nearest'}); } catch { /* Optional in older browsers. */ }
  };
  const choose = entry => {
    if (!active()) { requestClose();return; }
    recent = rememberEmoji(localStorage,entry.emoji,storageKey);
    onSelect(entry.emoji,entry);
  };
  const section = (name, entries) => {
    if (!entries.length) return;
    const group = element(doc,'section',{class:'emoji-section','aria-label':name});
    const heading = element(doc,'h3',{class:'emoji-section-heading'},name);
    const grid = element(doc,'div',{class:'emoji-grid emoji-result-grid'});
    for (const entry of entries) {
      const button = element(doc,'button',{type:'button',class:'emoji-choice',tabindex:'-1',title:entry.name,
        'aria-label':(mode === 'reaction' ? 'React with ' : 'Insert ') + entry.emoji,'aria-description':entry.name,'data-emoji':entry.emoji});
      button.append(element(doc,'span',{'aria-hidden':'true'},entry.emoji));
      button.addEventListener('click',() => choose(entry));
      button.addEventListener('mouseenter',() => preview(entry));
      button.addEventListener('focus',() => {
        for (const item of buttons()) item.tabIndex = item === button ? 0 : -1;
        preview(entry);
      });
      grid.append(button);
    }
    group.append(heading,grid);results.append(group);
  };
  const render = () => {
    results.replaceChildren();
    for (const button of nav.children) button.setAttribute('aria-pressed',String(button.dataset.category === category));
    const query = search.value.slice(0,80).trim();
    let matches;
    if (category === 'recent') matches = recent.map(emoji => entriesByEmoji.get(emoji)).filter(Boolean);
    else matches = searchEmojis(query,category);
    clear.hidden = !recent.length || Boolean(query) || !['all','recent'].includes(category);
    if (category === 'all' && !query) {
      const seen = new Set();
      const add = (name, entries) => { const unique = entries.filter(entry => !seen.has(entry.emoji));unique.forEach(entry => seen.add(entry.emoji));section(name,unique); };
      add('Recently used',recent.map(emoji => entriesByEmoji.get(emoji)).filter(Boolean));
      add('Quick picks',POPULAR_EMOJIS.map(emoji => entriesByEmoji.get(emoji)));
      for (const item of EMOJI_CATEGORIES) add(item.name,EMOJI_CATALOG.filter(entry => entry.category === item.id));
    } else section(query ? 'Search results' : categories.find(item => item.id === category)?.name || 'Emojis',matches);
    if (!matches.length) {
      const empty = element(doc,'div',{class:'emoji-empty'});
      empty.append(element(doc,'span',{class:'emoji-empty-mark','aria-hidden':'true'},category === 'recent' ? '◷' : '⌕'),
        element(doc,'strong',{},category === 'recent' ? 'Your shortcuts start here' : 'No matching emojis'),
        element(doc,'p',{},category === 'recent' ? 'Choose an emoji and it will appear here next time.' : 'Try a name, a game, or a shortcode like :fire:.'));
      results.append(empty);
    }
    status.textContent = String(matches.length) + (category === 'recent' ? ' recently used' : ' emojis');
    const first = buttons()[0];if (first) first.tabIndex = 0;
    results.scrollTop = 0;
  };
  for (const item of categories) {
    const button = element(doc,'button',{type:'button',class:'emoji-category',title:item.name,'aria-label':item.name,'aria-pressed':String(item.id === category),'data-category':item.id});
    button.append(element(doc,'span',{'aria-hidden':'true'},item.icon));
    button.addEventListener('click',() => { if (!active()) return;category = item.id;search.value = '';render(); });
    nav.append(button);
  }
  nav.addEventListener('keydown',event => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    const choices = [...nav.querySelectorAll('button')],index = choices.indexOf(doc.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + choices.length) % choices.length;
    choices[next].focus();
  });
  search.addEventListener('input',event => { if (!event.isComposing) { if (search.value.trim()) category = 'all';render(); } });
  search.addEventListener('compositionend',() => { if (search.value.trim()) category = 'all';render(); });
  search.addEventListener('keydown',event => {
    if (!event.isComposing && ['ArrowDown','Enter'].includes(event.key)) { event.preventDefault();focusEmoji(buttons()[0]); }
  });
  results.addEventListener('keydown',event => {
    const choices = buttons(),index = choices.indexOf(doc.activeElement);
    if (index < 0 || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
    event.preventDefault();
    let columns = 8;
    try { const count = doc.defaultView?.getComputedStyle(doc.activeElement.parentElement).gridTemplateColumns?.split(' ').filter(Boolean).length;if (count > 1) columns = count; } catch { /* Eight columns is the default. */ }
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : index + ({ArrowLeft:-1,ArrowRight:1,ArrowUp:-columns,ArrowDown:columns}[event.key]);
    focusEmoji(choices[Math.max(0,Math.min(choices.length - 1,next))]);
  });
  clear.addEventListener('click',() => {
    if (!active()) return;
    recent = [];try { localStorage?.removeItem(storageKey); } catch { /* A blocked storage API does not block the picker. */ }
    render();
  });
  root.addEventListener('keydown',event => {
    if (event.key === 'Escape' && !disposed) { event.preventDefault();event.stopPropagation();requestClose(); }
  });
  Object.defineProperties(root,{
    dispose: {value:() => { disposed = true; }},
    focusSearch: {value:() => { if (!disposed) search.focus(); }},
  });
  root.append(header,field,nav,summary,results,footer);render();return root;
}
