import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker, { seal, unseal, syncAccount } from '../health-sync/worker.mjs';

const ACTIVITY='https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly';
const METRICS='https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly';
const LOCATION='https://www.googleapis.com/auth/googlehealth.location.readonly';
const base='https://sync.example.com';
const origin='https://example.github.io';
const b64=b=>Buffer.from(b).toString('base64url');
const digest=async s=>b64(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
function setup(t){
  const db=new DatabaseSync(':memory:');db.exec(readFileSync(new URL('../health-sync/schema.sql',import.meta.url),'utf8'));t.after(()=>db.close());
  const DB={prepare(sql){let args=[];return {bind(...values){args=values;return this;},async first(){return db.prepare(sql).get(...args)||null;},async all(){return {results:db.prepare(sql).all(...args)};},async run(){return db.prepare(sql).run(...args);}};},async batch(queries){db.exec('BEGIN');try{const results=[];for(const q of queries)results.push(await q.run());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}};
  const env={DB,APP_URL:origin+'/iron-ai-tracker/',GOOGLE_CLIENT_ID:'client.example',GOOGLE_CLIENT_SECRET:'private-secret',TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,5).toString('base64'),ALLOWED_GOOGLE_EMAIL:'owner@example.com'};
  const queue=[],ctx={waitUntil(p){queue.push(p);}};
  const call=(path,{method='GET',data,token,requestOrigin=origin}={})=>worker.fetch(new Request(base+path,{method,headers:{...(requestOrigin?{Origin:requestOrigin}:{}),...(data?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{})},...(data?{body:JSON.stringify(data)}:{})}),env,ctx);
  return {db,env,ctx,queue,call};
}
async function account(s,id='owner',token='A'.repeat(43)){
  s.db.prepare('INSERT INTO accounts(id,credentials,scopes,created_at) VALUES(?,?,?,?)').run(id,await seal({refreshToken:'refresh-'+id},s.env),[ACTIVITY,METRICS,LOCATION].join(' '),Date.now());
  s.db.prepare('INSERT INTO sessions(hash,account_id,expires_at) VALUES(?,?,?)').run(await digest(token),id,Date.now()+3600000);return token;
}
function point(id,daysAgo=1){
  const start=new Date(Date.now()-daysAgo*86400000);start.setUTCHours(12,0,0,0);
  return {name:'users/me/dataTypes/exercise/dataPoints/'+id,exercise:{exerciseType:'RUNNING',displayName:'Synthetic run '+id,interval:{startTime:start.toISOString(),endTime:new Date(+start+60000).toISOString(),startUtcOffset:'0s'},updateTime:start.toISOString(),metricsSummary:{distanceMillimeters:120000,averageHeartRateBeatsPerMinute:'130'}}};
}
function xml(p){const start=Date.parse(p.exercise.interval.startTime);return `<TrainingCenterDatabase><Activities><Activity Sport="Running"><Id>${new Date(start).toISOString()}</Id><Lap><Track>${[0,1,2,58,59,60].map((v,i)=>`<Trackpoint><Time>${new Date(start+v*1000).toISOString()}</Time><DistanceMeters>${v*2}</DistanceMeters><AltitudeMeters>${100+i}</AltitudeMeters><HeartRateBpm><Value>${125+i}</Value></HeartRateBpm><Position><LatitudeDegrees>42.123</LatitudeDegrees></Position></Trackpoint>`).join('')}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`;}

test('private endpoints require a valid session and exact allowed origin',async t=>{
  const s=setup(t);assert.equal((await s.call('/api/runs')).status,401);
  const token=await account(s);
  assert.equal((await s.call('/api/status',{token,requestOrigin:'https://attacker.example'})).status,403);
  const response=await s.call('/api/status',{token});assert.equal(response.status,200);assert.equal(response.headers.get('Cache-Control'),'no-store');assert.equal(response.headers.get('Access-Control-Allow-Origin'),origin);
  assert.equal((await s.call('/api/sync',{method:'POST',data:{},token,requestOrigin:null})).status,403);
});
test('an attached but uninitialized D1 database explains how to create its tables',async t=>{
  const s=setup(t);t.mock.method(console,'error',()=>{});
  s.db.exec('DROP TABLE oauth_states');
  const response=await s.call('/auth/start',{method:'POST',data:{challenge:'C'.repeat(43)}});
  assert.equal(response.status,503);const data=await response.json();assert.equal(data.code,'DB_SCHEMA_MISSING');assert.match(data.message,/schema\.sql/);assert(!JSON.stringify(data).includes(s.env.GOOGLE_CLIENT_SECRET));
});
test('a text variable named DB is distinguished from a real D1 binding',async t=>{
  const s=setup(t);t.mock.method(console,'error',()=>{});s.env.DB='database-name';
  const response=await s.call('/auth/start',{method:'POST',data:{challenge:'C'.repeat(43)}});
  assert.equal(response.status,503);assert.equal((await response.json()).code,'DB_BINDING_MISSING');
});
test('missing app configuration is reported without returning any configured values',async t=>{
  const s=setup(t);t.mock.method(console,'error',()=>{});delete s.env.APP_URL;
  const response=await s.call('/auth/start',{method:'POST',data:{challenge:'C'.repeat(43)}});const data=await response.json();
  assert.equal(response.status,503);assert.equal(data.code,'CONFIG_MISSING');assert.match(data.message,/APP_URL/);assert(!JSON.stringify(data).includes(s.env.GOOGLE_CLIENT_SECRET));
});
test('account-scoped history and details never expose another account',async t=>{
  const s=setup(t),token=await account(s);await account(s,'other','B'.repeat(43));
  s.db.prepare('INSERT INTO runs(account_id,id,start_time,civil_date,version,summary_json) VALUES(?,?,?,?,?,?)').run('other','999','2026-01-01T12:00:00Z','2026-01-01','1',JSON.stringify({id:'999',name:'Other account run'}));
  assert.deepEqual((await (await s.call('/api/runs',{token})).json()).runs,[]);
  assert.equal((await s.call('/api/runs/999',{token})).status,404);
});
test('OAuth uses PKCE, enforces the allowed account, encrypts refresh tokens and binds one-time tickets to this browser',async t=>{
  const s=setup(t),verifier='V'.repeat(43),challenge=await digest(verifier);
  const start=await (await s.call('/auth/start',{method:'POST',data:{challenge}})).json();
  const auth=new URL(start.url);assert.equal(auth.origin,'https://accounts.google.com');assert.equal(auth.searchParams.get('code_challenge_method'),'S256');assert.equal(auth.searchParams.get('redirect_uri'),base+'/auth/callback');
  const flow=s.db.prepare('SELECT * FROM oauth_states').get();
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(String(url).includes('/token')){const values=new URLSearchParams(init.body);if(values.get('grant_type')==='authorization_code')assert.equal(values.get('code_verifier'),flow.google_verifier);return Response.json({access_token:'access',refresh_token:'never-send-this-to-browser',scope:[ACTIVITY,METRICS,LOCATION].join(' ')});}
    if(String(url).includes('/userinfo'))return Response.json({sub:'google-subject',email:'owner@example.com',email_verified:true});
    return Response.json({dataPoints:[]});
  });
  const callback=await s.call('/auth/callback?state='+auth.searchParams.get('state')+'&code=test',{requestOrigin:null});assert.equal(callback.status,302);
  await Promise.all(s.queue);
  const stored=s.db.prepare('SELECT * FROM accounts').get();assert(!stored.credentials.includes('never-send-this'));
  assert.equal((await unseal(stored.credentials,s.env)).refreshToken,'never-send-this-to-browser');
  const ticket=new URLSearchParams(new URL(callback.headers.get('Location')).hash.split('?')[1]).get('ticket');
  assert(ticket);assert.equal((await s.call('/auth/exchange',{method:'POST',data:{ticket,verifier:'X'.repeat(43)}})).status,401);
  const exchange=await s.call('/auth/exchange',{method:'POST',data:{ticket,verifier}}),result=await exchange.json();assert.equal(exchange.status,200);assert.equal(result.owner,stored.id);assert(!JSON.stringify(result).includes('refresh'));
  assert.equal((await s.call('/auth/exchange',{method:'POST',data:{ticket,verifier}})).status,401);
  assert.equal((await s.call('/api/status',{token:result.token})).status,200);
});
test('OAuth rejects an account that is not the configured owner',async t=>{
  const s=setup(t);const data=await (await s.call('/auth/start',{method:'POST',data:{challenge:'C'.repeat(43)}})).json();const state=new URL(data.url).searchParams.get('state');
  t.mock.method(globalThis,'fetch',async url=>String(url).includes('/token')?Response.json({access_token:'access'}):Response.json({sub:'other',email:'stranger@example.com',email_verified:true}));
  const response=await s.call('/auth/callback?state='+state+'&code=test',{requestOrigin:null});assert.match(response.headers.get('Location'),/error=account/);assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n,0);
});
test('sync paginates historical runs, preserves summary totals, strips GPS and removes deleted source runs',async t=>{
  const s=setup(t);await account(s);let phase=0;
  const recent=point('1'),older=point('2',30);
  t.mock.method(globalThis,'fetch',async(url)=>{
    const u=new URL(url);
    if(u.pathname.endsWith('/token'))return Response.json({access_token:'access'});
    if(u.pathname.endsWith(':exportExerciseTcx'))return new Response(xml(u.pathname.includes('/1:')?recent:older));
    if(u.searchParams.has('filter'))return Response.json({dataPoints:phase===2?[]:[recent]});
    if(u.searchParams.get('pageToken')==='older')return Response.json({dataPoints:[older]});
    return Response.json({dataPoints:[recent],nextPageToken:'older'});
  });
  await syncAccount('owner',s.env);assert.equal(s.db.prepare('SELECT history_cursor FROM accounts').get().history_cursor,'older');
  let row=s.db.prepare('SELECT * FROM runs WHERE id=?').get('1');assert.equal(JSON.parse(row.summary_json).distance,120);const stored=s.db.prepare('SELECT body FROM run_exports WHERE run_id=?').all('1').map(r=>r.body).join('');assert(!stored.includes('Latitude'));assert(!stored.includes('42.123'));
  phase=1;await syncAccount('owner',s.env);assert.equal(s.db.prepare('SELECT history_complete FROM accounts').get().history_complete,1);assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM runs').get().n,2);
  phase=2;await syncAccount('owner',s.env);assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM runs WHERE id=?').get('1').n,0);assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM runs WHERE id=?').get('2').n,1);
});
test('missing TCX falls back to heart rate and exposes absent sensors honestly',async t=>{
  const s=setup(t),token=await account(s),run=point('1');
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url);if(u.pathname.endsWith('/token'))return Response.json({access_token:'access'});
    if(u.pathname.endsWith(':exportExerciseTcx'))return new Response('',{status:404});
    if(u.pathname.includes('/heart-rate/'))return Response.json({dataPoints:[{heartRate:{sampleTime:{physicalTime:run.exercise.interval.startTime},beatsPerMinute:'125'}}]});
    return Response.json({dataPoints:[run]});
  });
  await syncAccount('owner',s.env);const response=await (await s.call('/api/runs/1',{token})).json();assert.equal(response.run.samples[0].hr,125);assert.equal(response.run.samples[0].alt,null);assert.match(response.run.detailMessage,/missing/);
});
test('invalid Google grant requests reconnection without leaking provider errors or secrets',async t=>{
  const s=setup(t),token=await account(s);
  t.mock.method(globalThis,'fetch',async()=>Response.json({error:'invalid_grant',error_description:'private token detail'},{status:400}));
  await syncAccount('owner',s.env);const response=await (await s.call('/api/status',{token})).json();assert.equal(response.requiresReconnect,true);assert(!JSON.stringify(response).includes('private token'));
});
test('disconnect revokes Google access and removes cached runs and sessions',async t=>{
  const s=setup(t),token=await account(s);
  t.mock.method(globalThis,'fetch',async()=>new Response(''));
  assert.equal((await s.call('/api/disconnect',{method:'POST',data:{},token})).status,200);assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n,0);assert.equal((await s.call('/api/status',{token})).status,401);
});
test('a cached sanitized TCX export is private and contains the chart fields',async t=>{
  const s=setup(t),token=await account(s),run=point('123');
  t.mock.method(globalThis,'fetch',async url=>String(url).includes('/token')?Response.json({access_token:'access'}):String(url).includes(':exportExerciseTcx')?new Response(xml(run)):Response.json({dataPoints:[run]}));
  await syncAccount('owner',s.env);
  const detail=await (await s.call('/api/runs/123',{token})).json();assert.equal(detail.run.tcxPath,'/api/runs/123/tcx');
  assert.equal((await s.call('/api/runs/123/tcx')).status,401);
  const response=await s.call('/api/runs/123/tcx',{token}),text=await response.text();
  assert.equal(response.status,200);assert.equal(response.headers.get('Cache-Control'),'no-store');assert.match(text,/AltitudeMeters/);assert.match(text,/HeartRateBpm/);assert(!text.includes('LatitudeDegrees'));assert(!text.includes('42.123'));
  await s.call('/api/disconnect',{method:'POST',data:{},token});assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM run_exports').get().n,0);
});
test('manual detail retry bypasses a prior temporary unavailable result',async t=>{
  const s=setup(t),token=await account(s),run=point('123');let ready=false;
  t.mock.method(globalThis,'fetch',async url=>{
    const value=String(url);if(value.includes('/token'))return Response.json({access_token:'access'});
    if(value.includes(':exportExerciseTcx'))return ready?new Response(xml(run)):new Response('',{status:404});
    if(value.includes('/heart-rate/'))return Response.json({dataPoints:[]});return Response.json({dataPoints:[run]});
  });
  await syncAccount('owner',s.env);assert.equal(s.db.prepare('SELECT detail_status FROM runs').get().detail_status,'unavailable');
  ready=true;const response=await s.call('/api/runs/123/retry',{method:'POST',data:{},token});assert.equal(response.status,200);assert.equal((await response.json()).run.detailStatus,'ready');
});
