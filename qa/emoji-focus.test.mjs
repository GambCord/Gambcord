// Integration coverage for native event ordering that HTMLElement.click() omits.
// Layout is still browser-verified separately; these tests deliberately yield
// between a search blur and the following pointer/keyboard activation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';
import * as voice from '../web/voice.js';
import * as uploads from '../web/uploads.js';
import * as effects from '../web/effects.js';
import * as crop from '../web/crop.js';
import * as queue from '../web/queue.js';
import * as gifs from '../web/gifs.js';
import * as emojis from '../web/emojis.js';
import * as emojiData from '../web/emoji-data.js';

const modules = {
  'voice.js': voice, 'uploads.js': uploads, 'effects.js': effects,
  'crop.js': crop, 'queue.js': queue, 'gifs.js': gifs,
  'emojis.js': emojis, 'emoji-data.js': emojiData,
};
const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  .replace("import config from './config.js';", 'const config = { firebase: {}, apiBaseUrl: "" };')
  .replace(/^import \{ ([^}]+) \} from '\.\/([^']+)';$/gm,
    (_, names, path) => `const { ${names} } = window.__modules[${JSON.stringify(path)}];`)
  + '\nwindow.__focusQA = { state, startDemo, stopPolling, stopVoicePresencePolling, closeEmojiPicker };';

function fixture() {
  const errors = [], virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(html, {
    url: 'https://gambcord.example/GambCord/', runScripts: 'outside-only',
    pretendToBeVisual: true, virtualConsole,
  });
  const win = dom.window, doc = win.document;
  win.__modules = modules;
  win.fetch = async () => { throw new Error('Emoji selection must not request the network in the demo.'); };
  win.eval(source);win.__focusQA.startDemo();
  const textarea = doc.querySelector('#message-input');
  const anchor = doc.querySelector('[aria-label="Add an emoji"]');
  const open = () => { anchor.focus();anchor.click();return doc.querySelector('.emoji-popover'); };
  const findController = () => {
    const search = doc.querySelector('.emoji-search');
    search.value = 'controller';search.dispatchEvent(new win.Event('input', { bubbles: true }));
    const choice = doc.querySelector('.emoji-choice[data-emoji="🎮"]');
    assert.ok(choice);return { search, choice };
  };
  const finish = () => {
    win.__focusQA.stopPolling();win.__focusQA.stopVoicePresencePolling();
    win.__focusQA.closeEmojiPicker(false);dom.window.close();
    assert.deepEqual(errors, [], 'Unexpected DOM errors');
  };
  return { dom, win, doc, textarea, anchor, open, findController, finish };
}

async function blurBeforeActivation(win, doc, search, choice, pointerType) {
  const target = choice.firstElementChild || choice;
  target.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, pointerType }));
  if (pointerType === 'mouse') target.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true }));
  search.blur();assert.equal(doc.activeElement, doc.body);
  // Browsers can process this checkpoint before a button gets focus/click.
  await Promise.resolve();await Promise.resolve();
  assert.ok(doc.querySelector('.emoji-popover'), 'An internal blur must not dispose an unfinished click');
  if (pointerType === 'mouse') choice.focus(); // Some touch browsers never focus a tapped button.
  target.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, pointerType }));
  if (pointerType === 'mouse') target.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true }));
  choice.click();
}

for (const pointerType of ['mouse', 'touch']) {
  test(`${pointerType} emoji selection survives search blur and inserts once at the saved caret`, async () => {
    const f = fixture();
    try {
      f.textarea.value = 'hey squad';
      f.textarea.dispatchEvent(new f.win.Event('input', { bubbles: true }));
      f.textarea.focus();f.textarea.setSelectionRange(4, 4);
      f.open();const { search, choice } = f.findController();
      await blurBeforeActivation(f.win, f.doc, search, choice, pointerType);
      assert.equal(f.textarea.value, 'hey 🎮squad');
      assert.equal(f.win.__focusQA.state.drafts.get('demo-general'), 'hey 🎮squad');
      assert.equal(f.textarea.selectionStart, 6);assert.equal(f.textarea.selectionEnd, 6);
      assert.equal(f.doc.activeElement, f.textarea);assert.equal(f.doc.querySelector('.emoji-popover'), null);
    } finally { f.finish(); }
  });
}

test('keyboard movement inside the picker stays open, while focusing outside dismisses without stealing focus', async () => {
  const f = fixture();
  try {
    f.open();const { search, choice } = f.findController();
    search.dispatchEvent(new f.win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await Promise.resolve();
    assert.equal(f.doc.activeElement, choice);assert.ok(f.doc.querySelector('.emoji-popover'));
    f.textarea.focus();
    assert.equal(f.doc.querySelector('.emoji-popover'), null);
    assert.equal(f.doc.activeElement, f.textarea);assert.equal(f.textarea.value, '');
    assert.equal(f.anchor.getAttribute('aria-expanded'), 'false');
  } finally { f.finish(); }
});

test('outside pointer presses and Escape still dismiss the picker', () => {
  const f = fixture();
  try {
    f.open();
    f.doc.body.dispatchEvent(new f.win.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
    assert.equal(f.doc.querySelector('.emoji-popover'), null);assert.equal(f.textarea.value, '');
    f.open();
    f.doc.querySelector('.emoji-search').dispatchEvent(new f.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(f.doc.querySelector('.emoji-popover'), null);assert.equal(f.doc.activeElement, f.anchor);
  } finally { f.finish(); }
});

test('a native reaction click survives the same blur transition and adds its selected emoji', async () => {
  const f = fixture();
  try {
    const action = f.doc.querySelector('[aria-label="React to message"]');
    const message = action.closest('[data-message-id]');
    action.focus();action.click();const { search, choice } = f.findController();
    await blurBeforeActivation(f.win, f.doc, search, choice, 'mouse');
    assert.equal(f.doc.querySelector('.emoji-popover'), null);
    const updated = f.doc.querySelector(`[data-message-id="${message.dataset.messageId}"]`);
    assert.ok(updated.querySelector('[aria-label="Remove 🎮 reaction, 1 person"]'));
    assert.equal(f.textarea.value, '');
  } finally { f.finish(); }
});
