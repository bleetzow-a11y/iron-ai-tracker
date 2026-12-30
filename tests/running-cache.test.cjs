const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
function setup(){
  const handlers={},scope='https://example.github.io/iron-ai-tracker/';
  const cached=[];
  const context={self:{registration:{scope},addEventListener:(name,fn)=>{handlers[name]=fn;}},URL,Request,Response,AbortSignal,
    caches:{open:async()=>({match:async key=>{cached.push(key);return new Response('app shell');}})},fetch:async()=>new Response('network')};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../sw.js'),'utf8'),context);
  return {handlers,scope,cached};
}
test('root app navigation uses the offline shell',async()=>{
  const s=setup();let result;
  s.handlers.fetch({request:{method:'GET',mode:'navigate',url:s.scope+'?test=1'},respondWith:p=>{result=p;}});
  assert.equal(await (await result).text(),'app shell');assert.equal(s.cached[0],s.scope+'index.html');
});
test('the setup key generator retains its own HTML instead of receiving the app shell',()=>{
  const s=setup();let intercepted=false;
  s.handlers.fetch({request:{method:'GET',mode:'navigate',url:s.scope+'health-sync/keygen.html'},respondWith:()=>{intercepted=true;}});
  assert.equal(intercepted,false);
});
test('private sync responses are never intercepted by the PWA cache',()=>{
  const s=setup();let intercepted=false;
  s.handlers.fetch({request:{method:'GET',mode:'cors',url:'https://private.example.com/api/runs/1/tcx'},respondWith:()=>{intercepted=true;}});
  assert.equal(intercepted,false);
});
