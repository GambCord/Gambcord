import test from 'node:test';
import assert from 'node:assert/strict';
import { TENOR_GIFS } from '../web/tenor-gifs.js';
import { filterTenorGifs, findTenorGif, tenorSearchUrl, validateTenorGif } from '../web/gifs.js';
import { validateMedia } from '../backend/src/media.js';

test('every selected Tenor GIF uses the existing validated message contract and an attributed source',()=>{
  assert.equal(TENOR_GIFS.length,12);const ids=new Set(),urls=new Set();
  for(const gif of TENOR_GIFS){
    assert.match(gif.id,/^\d+$/);assert.equal(ids.has(gif.id),false);assert.equal(urls.has(gif.url),false);ids.add(gif.id);urls.add(gif.url);
    assert.deepEqual(validateMedia({kind:'gif',url:gif.url}),{kind:'gif',url:gif.url});
    const media=new URL(gif.url),page=new URL(gif.pageUrl);assert.equal(media.hostname,'media.tenor.com');assert.equal(page.hostname,'tenor.com');assert.ok(page.pathname.endsWith('-'+gif.id));
    assert.ok(gif.width>0&&gif.height>0&&gif.width<=600&&gif.height<=600);assert.ok(Object.isFrozen(gif));assert.ok(Object.isFrozen(gif.tags));
  }
});

test('gallery filtering matches multiple words and tags locally, with category and empty-result handling',()=>{
  assert.equal(filterTenorGifs().length,TENOR_GIFS.length);
  assert.deepEqual(filterTenorGifs('  MINECRAFT   THUMBS  ').map(gif=>gif.title),['Minecraft thumbs-up']);
  assert.ok(filterTenorGifs('gg','gaming').length>=2);assert.equal(filterTenorGifs('minecraft','celebrate').length,0);
  assert.equal(filterTenorGifs('<script>not-a-search-result</script>').length,0);
  assert.ok(filterTenorGifs('','reactions').every(gif=>gif.category==='reactions'));
});

test('external Tenor search stays on the intended HTTPS host and bounds encoded user input',()=>{
  assert.equal(tenorSearchUrl(),'https://tenor.com/');assert.equal(tenorSearchUrl(' minecraft memes '),'https://tenor.com/search/minecraft-memes-gifs');
  for(const query of ['//evil.example/path?token=private#fragment','javascript:alert(1)','../../../../','你好 minecraft','x'.repeat(1000),'x'.repeat(79)+'😀','\ud800']){
    const url=new URL(tenorSearchUrl(query));assert.equal(url.origin,'https://tenor.com');assert.ok(url.pathname.startsWith('/search/'));assert.equal(url.search,'');assert.equal(url.hash,'');assert.equal(url.username,'');assert.ok(decodeURIComponent(url.pathname).length<=95);
  }
});

test('Tenor attribution uses catalog sources or a verified direct CDN URL, never untrusted metadata',()=>{
  const gif=TENOR_GIFS[0];assert.equal(findTenorGif(gif.url),gif);assert.equal(findTenorGif(null),null);
  assert.equal(findTenorGif('https://media.tenor.com.evil.example/fake.gif'),null);
  assert.equal(findTenorGif(gif.url+'?redirect=evil'),null);assert.equal(findTenorGif(gif.pageUrl),null);
});

const remoteGif={id:'9000001',title:'Minecraft victory',url:'https://media.tenor.com/qaResultAAAAAM/minecraft-victory.gif',pageUrl:'https://tenor.com/view/minecraft-victory-gif-9000001',width:320,height:240};
test('live GIF records are sanitized and reuse the existing backend media contract',()=>{
  const gif=validateTenorGif({...remoteGif,title:'  Minecraft victory\u0000  ',width:-1,extra:'ignored'});
  assert.equal(gif.title,'Minecraft victory');assert.equal(gif.width,240);assert.equal(gif.extra,undefined);assert.equal(Object.isFrozen(gif),true);
  assert.deepEqual(validateMedia({kind:'gif',url:gif.url}),{kind:'gif',url:remoteGif.url});
  assert.equal(findTenorGif(remoteGif.url).pageUrl,remoteGif.url);
});
test('live GIF validation rejects foreign or disguised destinations and mismatched Tenor sources',()=>{
  for(const url of ['http://media.tenor.com/a/b.gif','https://media.tenor.com.evil.example/a/b.gif','https://user@media.tenor.com/a/b.gif','https://media.tenor.com:443/a/b.gif','https://media.tenor.com/a/b.gif?redirect=1','https://media.tenor.com/a/b.gif#fragment','https://media.tenor.com/a/b.mp4','https://media.tenor.com/a/../b.gif','data:image/gif;base64,abc']){
    assert.equal(validateTenorGif({...remoteGif,url}),null,url);assert.equal(findTenorGif(url),null,url);
  }
  for(const pageUrl of ['https://tenor.com.evil.example/view/a-gif-9000001','https://tenor.com/view/a-gif-9000002','https://tenor.com/view/a-gif-9000001?evil=1','https://tenor.com/embed/9000001','javascript:alert(1)'])assert.equal(validateTenorGif({...remoteGif,pageUrl}),null,pageUrl);
  assert.equal(validateTenorGif({...remoteGif,id:9000001}),null);assert.equal(validateTenorGif({...remoteGif,id:'../../1'}),null);
});
