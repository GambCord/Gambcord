import test from 'node:test';
import assert from 'node:assert/strict';
import { EMOJI_CATALOG, EMOJI_CATEGORIES, EMOJI_VALUES, POPULAR_EMOJIS } from '../web/emoji-data.js';
import { searchEmojis, readRecentEmojis, rememberEmoji, EMOJI_RECENT_LIMIT } from '../web/emojis.js';

function memoryStorage() {
  const data = new Map();
  return { getItem:key => data.get(key) ?? null, setItem:(key,value) => data.set(key,String(value)), removeItem:key => data.delete(key) };
}

test('the shared picker catalog is bounded, immutable, diverse and compatible with existing reactions',() => {
  assert.ok(EMOJI_CATALOG.length >= 150 && EMOJI_CATALOG.length <= 250);
  assert.equal(new Set(EMOJI_VALUES).size,EMOJI_CATALOG.length);
  assert.equal(Object.isFrozen(EMOJI_CATALOG),true);
  assert.equal(Object.isFrozen(EMOJI_VALUES),true);
  const categoryIds = new Set(EMOJI_CATEGORIES.map(category => category.id));
  for (const entry of EMOJI_CATALOG) {
    assert.ok(categoryIds.has(entry.category));
    assert.ok(Array.from(entry.emoji).length <= 16);
    assert.ok(entry.name.length > 1 && entry.name.length < 80);
    assert.ok(Object.isFrozen(entry) && Object.isFrozen(entry.keywords) && Object.isFrozen(entry.aliases));
    assert.match(entry.aliases[0],/^[a-z0-9_]+$/);
  }
  for (const category of EMOJI_CATEGORIES) assert.ok(searchEmojis('',category.id).length >= 15);
  for (const emoji of ['👍','❤️','😂','🎉','🔥','👀','✅','🙌','💯','😮','😢','🚀','🍩','✨','🎮','💜','🤝','👏','🤔','😎','💀','😭','🙏','😍']) assert.ok(EMOJI_VALUES.includes(emoji));
  for (const emoji of POPULAR_EMOJIS) assert.ok(EMOJI_VALUES.includes(emoji));
});

test('emoji search supports shortcodes, aliases, multiple words, gaming terms and category filtering',() => {
  assert.deepEqual(searchEmojis('  :THUMBSUP:  ').map(entry => entry.emoji),['👍']);
  assert.deepEqual(searchEmojis('mind blown').map(entry => entry.emoji),['🤯']);
  assert.deepEqual(searchEmojis('🎮').map(entry => entry.emoji),['🎮']);
  assert.ok(searchEmojis('minecraft','gaming').some(entry => entry.emoji === '⛏️'));
  assert.equal(searchEmojis('minecraft','food').length,0);
  assert.ok(searchEmojis('donut').some(entry => entry.emoji === '🍩'));
  assert.ok(searchEmojis('video-game').some(entry => entry.emoji === '🎮'));
  assert.equal(searchEmojis('<script>alert(1)</script>').length,0);
  assert.equal(searchEmojis('unmatchable'.repeat(1000)).length,0);
  assert.equal(searchEmojis('','unknown-category').length,0);
});

test('recent choices are deduplicated, ordered, bounded and scoped to the supplied account key',() => {
  const storage = memoryStorage(),key = 'gambcord:alice';
  for (const emoji of EMOJI_VALUES.slice(0,40)) rememberEmoji(storage,emoji,key);
  const recent = readRecentEmojis(storage,key);
  assert.equal(recent.length,EMOJI_RECENT_LIMIT);
  assert.equal(recent[0],EMOJI_VALUES[39]);
  const earlier = recent.at(-1);
  rememberEmoji(storage,earlier,key);
  assert.equal(readRecentEmojis(storage,key)[0],earlier);
  assert.equal(readRecentEmojis(storage,key).filter(value => value === earlier).length,1);
  rememberEmoji(storage,'🎮','gambcord:bob');
  assert.deepEqual(readRecentEmojis(storage,'gambcord:bob'),['🎮']);
  assert.equal(readRecentEmojis(storage,key).length,EMOJI_RECENT_LIMIT);
});

test('corrupted, oversized, foreign or inaccessible saved history cannot inject choices or break selection',() => {
  const storage = memoryStorage(),key = 'gambcord:test';
  for (const value of ['{bad json','null','{}','"👍"','x'.repeat(17000)]) {
    storage.setItem(key,value);assert.deepEqual(readRecentEmojis(storage,key),[]);
  }
  storage.setItem(key,JSON.stringify(['👍','<img onerror=bad()>',null,{},'👍','🔥']));
  assert.deepEqual(readRecentEmojis(storage,key),['👍','🔥']);
  assert.deepEqual(rememberEmoji(storage,'NOT_AN_EMOJI',key),['👍','🔥']);
  const blocked = {getItem(){throw Error('Storage denied');},setItem(){throw Error('Storage denied');}};
  assert.deepEqual(readRecentEmojis(blocked),[]);
  assert.deepEqual(rememberEmoji(blocked,'🎮'),['🎮']);
  assert.deepEqual(rememberEmoji(null,'🎮'),['🎮']);
});
