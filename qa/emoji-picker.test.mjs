// DOM and keyboard-event coverage; layout is not simulated by jsdom.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createEmojiPicker, readRecentEmojis } from '../web/emojis.js';
import { EMOJI_CATALOG } from '../web/emoji-data.js';
import { createGifPicker } from '../web/gifs.js';

function fixture(options = {}) {
  const dom = new JSDOM('<!doctype html><body></body>',{url:'https://gambcord.example/',pretendToBeVisual:true});
  const doc = dom.window.document,selected = [],closed = [];
  const picker = createEmojiPicker({document:doc,onSelect:(...args) => selected.push(args),onClose:() => closed.push(true),...options});
  doc.body.append(picker);
  return {dom,doc,picker,selected,closed};
}

test('the picker searches aliases safely and returns the chosen catalog entry without sending anything',() => {
  const {dom,picker,selected} = fixture();
  try {
    assert.equal(picker.querySelectorAll('.emoji-choice').length,EMOJI_CATALOG.length);
    assert.equal(new Set([...picker.querySelectorAll('.emoji-choice')].map(button => button.dataset.emoji)).size,EMOJI_CATALOG.length);
    const input = picker.querySelector('input');
    input.value = ':thumbsup:';input.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
    assert.equal(picker.querySelectorAll('.emoji-choice').length,1);
    picker.querySelector('.emoji-choice').click();
    assert.equal(selected[0][0],'👍');assert.equal(selected[0][1].name,'Thumbs up');
    input.value = '<img src=x onerror=bad()>';input.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
    assert.equal(picker.querySelectorAll('img,script').length,0);
    assert.equal(picker.querySelectorAll('.emoji-choice').length,0);
    assert.match(picker.querySelector('.emoji-empty').textContent,/No matching emojis/);
  } finally { picker.dispose();dom.window.close(); }
});

test('categories, recent history and clearing are local and scoped to the signed-in account key',() => {
  const saved = new Map([['account-a',JSON.stringify(['🎮','👍'])],['account-b',JSON.stringify(['💜'])]]);
  const storage = {getItem:key => saved.get(key) ?? null,setItem:(key,value) => saved.set(key,value),removeItem:key => saved.delete(key)};
  const {dom,picker} = fixture({storage,storageKey:'account-a'});
  try {
    picker.querySelector('[data-category="recent"]').click();
    assert.deepEqual([...picker.querySelectorAll('.emoji-choice')].map(button => button.dataset.emoji),['🎮','👍']);
    picker.querySelector('[aria-label="Clear recent emojis"]').click();
    assert.match(picker.querySelector('.emoji-empty').textContent,/Your shortcuts start here/);
    assert.deepEqual(readRecentEmojis(storage,'account-a'),[]);
    assert.deepEqual(readRecentEmojis(storage,'account-b'),['💜']);
    picker.querySelector('[data-category="food"]').click();
    assert.ok(picker.querySelector('[data-emoji="🍩"]'));
    assert.equal(picker.querySelector('[data-emoji="🎮"]'),null);
    const input = picker.querySelector('input');
    input.value = 'minecraft';input.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
    assert.equal(picker.querySelector('[data-category="all"]').getAttribute('aria-pressed'),'true');
    assert.ok(picker.querySelector('[data-emoji="⛏️"]'));
  } finally { picker.dispose();dom.window.close(); }
});

test('keyboard navigation moves from search into emoji choices and updates the name preview',() => {
  const {dom,doc,picker} = fixture();
  try {
    picker.focusSearch();
    const input = picker.querySelector('input');assert.equal(doc.activeElement,input);
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    const choices = [...picker.querySelectorAll('.emoji-choice')];assert.equal(doc.activeElement,choices[0]);
    choices[0].dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
    assert.equal(doc.activeElement,choices[1]);
    assert.equal(picker.querySelector('.emoji-preview-copy strong').textContent,choices[1].title);
    choices[1].dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'End',bubbles:true}));
    assert.equal(doc.activeElement,choices.at(-1));
    assert.equal(picker.querySelectorAll('.emoji-choice[tabindex="0"]').length,1);
    choices.at(-1).dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Home',bubbles:true}));
    assert.equal(doc.activeElement,choices[0]);
  } finally { picker.dispose();dom.window.close(); }
});

test('reaction mode exposes accessible controls, closes on Escape and blocks stale/disposed selections',() => {
  let available = true;
  const {dom,picker,selected,closed} = fixture({mode:'reaction',isAvailable:() => available});
  try {
    const choice = picker.querySelector('[aria-label="React with 🎮"]');assert.ok(choice);
    available = false;choice.click();assert.equal(selected.length,0);
    assert.equal(closed.length,1);
    available = true;choice.click();assert.equal(selected.length,0);
    picker.dispose();picker.querySelector('[aria-label="Close emoji picker"]').click();assert.equal(closed.length,1);
  } finally { picker.dispose();dom.window.close(); }
  const escape = fixture();
  try {
    escape.picker.dispatchEvent(new escape.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.equal(escape.closed.length,1);
    escape.picker.querySelector('.emoji-choice').click();assert.equal(escape.selected.length,0);
  } finally { escape.picker.dispose();escape.dom.window.close(); }
});

test('a denied storage API leaves emoji selection functional',() => {
  const storage = {getItem(){throw Error('denied');},setItem(){throw Error('denied');},removeItem(){throw Error('denied');}};
  const {dom,picker,selected} = fixture({storage});
  try {
    picker.querySelector('[data-emoji="🎮"]').click();
    assert.equal(selected.length,1);
  } finally { picker.dispose();dom.window.close(); }
});

test('GIF choices have intrinsic dimensions and no persistent caption overlay, with usable failure feedback',() => {
  const dom = new JSDOM('<!doctype html><body></body>',{url:'https://gambcord.example/'});
  const picker = createGifPicker({document:dom.window.document,onSelect(){},onUpload(){}});
  dom.window.document.body.append(picker);
  try {
    const tile = picker.querySelector('.tenor-gif'),picture = tile.querySelector('img'),caption = tile.querySelector('.tenor-gif-title');
    assert.ok(Number(picture.getAttribute('width')) > 0 && Number(picture.getAttribute('height')) > 0);
    assert.equal(caption.hidden,true);assert.equal(caption.textContent,'');
    assert.equal(picker.querySelector('.tenor-attribution').href,'https://tenor.com/');
    picture.dispatchEvent(new dom.window.Event('error'));
    assert.equal(tile.disabled,true);assert.equal(caption.hidden,false);assert.equal(caption.textContent,'GIF unavailable');
  } finally { picker.dispose();dom.window.close(); }
});
