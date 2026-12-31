import D from '../running-data.js';

const HEALTH = 'https://health.googleapis.com/v4/';
const ACTIVITY = 'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly';
const METRICS = 'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly';
const LOCATION = 'https://www.googleapis.com/auth/googlehealth.location.readonly';
const SCOPES = ['openid', 'email', ACTIVITY, METRICS, LOCATION];
const now = () => Date.now();
const enc = new TextEncoder();
class HttpError extends Error { constructor(status, message, code='REQUEST_FAILED') { super(message); this.status = status; this.code = code; } }
const statement = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);
const all = async (env, sql, ...args) => (await statement(env, sql, ...args).all()).results;
const first = (env, sql, ...args) => statement(env, sql, ...args).first();
const execute = (env, sql, ...args) => statement(env, sql, ...args).run();
const base64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unbase64 = str => Uint8Array.from(atob(str.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const random = () => base64(crypto.getRandomValues(new Uint8Array(32)));
const hash = async value => base64(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value))));
function json(value, status = 200) { return Response.json(value, {status, headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}}); }
function app(env) {
  let url;
  try { url = new URL(env.APP_URL); }
  catch { throw new HttpError(503, 'Set APP_URL to your full Iron AI website URL in the Worker settings.', 'APP_URL_INVALID'); }
  if (url.protocol !== 'https:' && !['localhost','127.0.0.1'].includes(url.hostname)) throw new HttpError(503, 'Configure an HTTPS APP_URL.');
  return url;
}
function configured(env) {
  if (!env.DB || typeof env.DB.prepare !== 'function' || typeof env.DB.batch !== 'function') throw new HttpError(503, 'Attach your D1 database under Worker Bindings with the exact name DB. A text variable named DB does not connect the database.', 'DB_BINDING_MISSING');
  const missing=['APP_URL','GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','TOKEN_ENCRYPTION_KEY','ALLOWED_GOOGLE_EMAIL'].filter(name=>typeof env[name]!=='string'||!env[name].trim());
  if (missing.length) throw new HttpError(503, 'Add these Worker variables or secrets, then deploy: '+missing.join(', ')+'.', 'CONFIG_MISSING');
  app(env);
}
function serviceError(error) {
  if(error instanceof HttpError)return error;
  const detail=[error?.message,error?.cause?.message].filter(value=>typeof value==='string').join(' ');
  if(/no such table:\s*["`\[]?(?:accounts|runs|run_exports|oauth_states|tickets|sessions)\b/i.test(detail))return new HttpError(503,'The D1 database tables have not been created. Open the database attached as DB, run health-sync/schema.sql in its Console, then retry Connect Google Health.','DB_SCHEMA_MISSING');
  if(/no such column:|has no column named/i.test(detail))return new HttpError(503,'The D1 database schema does not match this Worker version. Compare the database with the current health-sync/schema.sql before retrying.','DB_SCHEMA_MISMATCH');
  return new HttpError(500,'The sync service could not complete this request. Check the Worker logs for SYNC_SERVICE_ERROR.','SYNC_SERVICE_ERROR');
}
function originCheck(request, env) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== app(env).origin) throw new HttpError(403, 'This app origin is not allowed.');
  if (request.method === 'POST' && origin !== app(env).origin) throw new HttpError(403, 'Open this connection from Iron AI.');
}
async function body(request) {
  if (Number(request.headers.get('Content-Length')) > 8192) throw new HttpError(413, 'Request is too large.');
  const reader=request.body?.getReader();let text='',size=0;const decoder=new TextDecoder();
  if(reader)while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>8192){await reader.cancel();throw new HttpError(413,'Request is too large.');}text+=decoder.decode(value,{stream:true});}
  text+=decoder.decode();
  try { const data=JSON.parse(text);if(!data||typeof data!=='object'||Array.isArray(data))throw new Error();return data; } catch { throw new HttpError(400, 'Send a JSON request body.'); }
}
async function key(env) {
  const bytes = unbase64(env.TOKEN_ENCRYPTION_KEY.trim());
  if (bytes.length !== 32) throw new HttpError(503, 'Configure a 32-byte token encryption key.');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt','decrypt']);
}
export async function seal(value, env) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},await key(env),enc.encode(JSON.stringify(value))));
  return base64(iv)+'.'+base64(encrypted);
}
export async function unseal(value, env) {
  const [iv,data]=value.split('.');
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unbase64(iv)},await key(env),unbase64(data))));
}
async function google(url, init = {}) {
  let response;
  try { response = await fetch(url, {...init, signal:AbortSignal.timeout(30000)}); }
  catch { throw new HttpError(502, 'Google Health did not respond. Your saved history is available; sync will retry.'); }
  return response;
}
async function accessToken(account, env) {
  if(account.reconnect) throw new HttpError(401,'Reconnect Google Health to resume syncing.');
  const creds=await unseal(account.credentials,env);
  const response=await google('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,refresh_token:creds.refreshToken,grant_type:'refresh_token'})});
  const data=await response.json();
  if(!response.ok){
    if(data.error==='invalid_grant'){
      await execute(env,'UPDATE accounts SET reconnect=1,last_error=? WHERE id=?','Google authorization expired or was revoked. Reconnect to resume syncing.',account.id);
      throw new HttpError(401,'Reconnect Google Health to resume syncing.');
    }
    throw new HttpError(502,'Google authorization could not refresh. Sync will retry.');
  }
  if(!data.access_token)throw new HttpError(502,'Google did not return an access token.');
  if(data.refresh_token)await execute(env,'UPDATE accounts SET credentials=? WHERE id=?',await seal({refreshToken:data.refresh_token},env),account.id);
  return data.access_token;
}
async function health(path, token) {
  const response=await google(HEALTH+path,{headers:{Authorization:'Bearer '+token}});
  if(!response.ok)throw new HttpError(response.status===401?401:response.status===403?403:502,response.status===403?'Google Health permission is missing. Reconnect and grant the requested access.':'Google Health could not return the requested data.');
  return response;
}
async function session(request, env) {
  const value=request.headers.get('Authorization')||'';
  if(!/^Bearer [A-Za-z0-9_-]{43}$/.test(value))throw new HttpError(401,'Reconnect Google Health to view synced history.');
  const account=await first(env,'SELECT a.* FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.hash=? AND s.expires_at>?',await hash(value.slice(7)),now());
  if(!account)throw new HttpError(401,'This browser connection expired. Reconnect Google Health.');
  return account;
}
function callbackUrl(request) { return new URL('/auth/callback',request.url).href; }
function redirect(env, params) {
  const url=app(env);url.hash='running?'+new URLSearchParams(params);
  return new Response(null,{status:302,headers:{Location:url.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
}
async function authStart(request,env) {
  const {challenge}=await body(request);
  if(!/^[A-Za-z0-9_-]{43}$/.test(challenge||''))throw new HttpError(400,'Invalid browser connection challenge.');
  const state=random(),verifier=random();
  await execute(env,'INSERT INTO oauth_states(hash,browser_challenge,google_verifier,expires_at) VALUES(?,?,?,?)',await hash(state),challenge,verifier,now()+10*60000);
  const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search=new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:callbackUrl(request),response_type:'code',scope:SCOPES.join(' '),state,access_type:'offline',prompt:'consent',code_challenge:await hash(verifier),code_challenge_method:'S256'}).toString();
  return json({url:url.href});
}
async function authCallback(request,env,ctx) {
  const url=new URL(request.url),state=url.searchParams.get('state');
  if(!state)return redirect(env,{error:'expired'});
  const flow=await first(env,'DELETE FROM oauth_states WHERE hash=? AND expires_at>? RETURNING *',await hash(state),now());
  if(!flow||!url.searchParams.get('code')||url.searchParams.has('error'))return redirect(env,{error:'denied'});
  try {
    const response=await google('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:callbackUrl(request),code:url.searchParams.get('code'),code_verifier:flow.google_verifier,grant_type:'authorization_code'})});
    const tokens=await response.json();
    if(!response.ok||!tokens.access_token)return redirect(env,{error:'authorization'});
    const identityResponse=await google('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+tokens.access_token}});
    const identity=await identityResponse.json();
    if(!identityResponse.ok||!identity.sub||identity.email_verified!==true||String(identity.email).toLowerCase()!==env.ALLOWED_GOOGLE_EMAIL.trim().toLowerCase())return redirect(env,{error:'account'});
    const id=await hash('google:'+identity.sub);
    const scopes=String(tokens.scope||'').split(' ');
    if(!scopes.includes(ACTIVITY))return redirect(env,{error:'activity_permission'});
    const previous=await first(env,'SELECT * FROM accounts WHERE id=?',id);
    const refreshToken=tokens.refresh_token||(previous?(await unseal(previous.credentials,env)).refreshToken:null);
    if(!refreshToken)return redirect(env,{error:'offline_permission'});
    await execute(env,`INSERT INTO accounts(id,credentials,scopes,created_at) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET credentials=excluded.credentials,scopes=excluded.scopes,reconnect=0,last_error=''`,id,await seal({refreshToken},env),scopes.join(' '),now());
    // Retry unavailable exports when the user grants additional permissions.
    await execute(env,"UPDATE runs SET retry_after=0 WHERE account_id=? AND detail_status='unavailable'",id);
    const ticket=random();
    await execute(env,'INSERT INTO tickets(hash,account_id,browser_challenge,expires_at) VALUES(?,?,?,?)',await hash(ticket),id,flow.browser_challenge,now()+120000);
    ctx.waitUntil(syncAccount(id,env));
    return redirect(env,{ticket});
  }catch{return redirect(env,{error:'connection'});}
}
async function authExchange(request,env) {
  const {ticket,verifier}=await body(request);
  if(!/^[A-Za-z0-9_-]{43}$/.test(ticket||'')||!/^[A-Za-z0-9_-]{43}$/.test(verifier||''))throw new HttpError(400,'Invalid browser connection ticket.');
  const flow=await first(env,'DELETE FROM tickets WHERE hash=? AND browser_challenge=? AND expires_at>? RETURNING account_id',await hash(ticket),await hash(verifier),now());
  if(!flow)throw new HttpError(401,'This connection attempt expired. Connect Google Health again.');
  const token=random();
  await execute(env,'INSERT INTO sessions(hash,account_id,expires_at) VALUES(?,?,?)',await hash(token),flow.account_id,now()+30*86400000);
  return json({token,owner:flow.account_id});
}
async function saveSummary(point,account,env,historyRound=0) {
  const run=D.summary(point);if(!run)return;
  const timestamp=now();
  await execute(env,`INSERT INTO runs(account_id,id,start_time,civil_date,version,summary_json,last_seen,history_seen) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(account_id,id) DO UPDATE SET start_time=excluded.start_time,civil_date=excluded.civil_date,
    summary_json=excluded.summary_json,detail_json=CASE WHEN runs.version=excluded.version THEN runs.detail_json ELSE NULL END,
    detail_status=CASE WHEN runs.version=excluded.version THEN runs.detail_status ELSE 'pending' END,
    detail_message=CASE WHEN runs.version=excluded.version THEN runs.detail_message ELSE '' END,
    retry_after=CASE WHEN runs.version=excluded.version THEN runs.retry_after ELSE 0 END,
    version=excluded.version,last_seen=excluded.last_seen,history_seen=MAX(runs.history_seen,excluded.history_seen)`,account.id,run.id,run.startTime,run.civilDate,run.version,JSON.stringify(run),timestamp,historyRound);
}
async function listPage(token,params={}) {
  const query=new URLSearchParams({pageSize:'25',dataSourceFamily:'users/me/dataSourceFamilies/google-wearables',...params});
  const response=await google(HEALTH+'users/me/dataTypes/exercise/dataPoints?'+query,{headers:{Authorization:'Bearer '+token}});
  if(!response.ok){if(response.status===400&&params.pageToken)throw new HttpError(409,'Google history pagination expired. The next sync will restart the scan without removing saved runs.');throw new HttpError(response.status===403?403:502,'Google Health could not return run history. Reconnect if permissions changed, or retry sync.');}
  const data=await response.json();
  if(!Array.isArray(data.dataPoints)&&data.dataPoints!==undefined)throw new HttpError(502,'Google returned an unexpected run history response.');
  return {points:data.dataPoints||[],cursor:data.nextPageToken||''};
}
async function recentPage(account,token,env) {
  const round=account.recent_cursor?account.recent_round:now();
  const since=account.recent_cursor?account.recent_since:new Date(now()-8*86400000).toISOString().slice(0,10);
  let page;
  try{page=await listPage(token,{filter:`exercise.interval.civil_start_time >= "${since}"`,...(account.recent_cursor?{pageToken:account.recent_cursor}:{})});}
  catch(error){if(error.status===409)await execute(env,"UPDATE accounts SET recent_cursor='',recent_since='',recent_round=0 WHERE id=?",account.id);throw error;}
  for(const point of page.points)await saveSummary(point,account,env);
  if(!page.cursor)await execute(env,'DELETE FROM runs WHERE account_id=? AND civil_date>=? AND last_seen<?',account.id,since,round);
  await execute(env,'UPDATE accounts SET recent_cursor=?,recent_since=?,recent_round=? WHERE id=?',page.cursor,since,round,account.id);
}
async function historyPage(account,token,env) {
  if(account.history_complete&&account.history_due>now())return;
  const cursor=account.history_complete?'':account.history_cursor;
  const round=cursor?account.history_round:now();
  let page;
  try{page=await listPage(token,cursor?{pageToken:cursor}:{});}
  catch(error){if(error.status===409)await execute(env,"UPDATE accounts SET history_cursor='',history_round=0,history_complete=0 WHERE id=?",account.id);throw error;}
  for(const point of page.points)await saveSummary(point,account,env,round);
  if(!page.cursor)await execute(env,'DELETE FROM runs WHERE account_id=? AND history_seen<? AND last_seen<?',account.id,round,round);
  await execute(env,'UPDATE accounts SET history_cursor=?,history_round=?,history_complete=?,history_due=? WHERE id=?',page.cursor,round,page.cursor?0:1,page.cursor?0:now()+7*86400000,account.id);
}
async function heartRateFallback(meta,token,scopes) {
  if(!scopes.includes(METRICS))return null;
  const filter=`heart_rate.sample_time.physical_time >= "${meta.startTime}" AND heart_rate.sample_time.physical_time < "${meta.endTime}"`;
  const samples=[];let cursor='';
  for(let page=0;page<10;page++){
    const query=new URLSearchParams({filter,pageSize:'10000',...(cursor?{pageToken:cursor}:{})});
    const data=await (await health('users/me/dataTypes/heart-rate/dataPoints:reconcile?'+query,token)).json();
    for(const point of data.dataPoints||[]){const p=point.heartRate;const t=D.validTime(p?.sampleTime?.physicalTime);const hr=Number(p?.beatsPerMinute);if(t!==null&&hr>0&&hr<300)samples.push({t:(t-Date.parse(meta.startTime))/1000,hr,alt:null,d:null});}
    cursor=data.nextPageToken||'';if(!cursor)break;
  }
  samples.sort((a,b)=>a.t-b.t);
  const stride=Math.max(1,Math.ceil(samples.length/20000));
  const kept=samples.filter((_,i)=>i%stride===0||i===samples.length-1);
  return kept.length?{...meta,samples:kept,detailStatus:'ready',detailMessage:'GPS workout detail is unavailable. Heart rate is shown; pace and elevation readings are missing.'}:null;
}
export async function loadDetail(row,account,token,env) {
  const meta=JSON.parse(row.summary_json),scopes=account.scopes.split(' ');
  let detail=null,exportFailed=false;
  if(scopes.includes(LOCATION)){
    try {
      const response=await google(HEALTH+'users/me/dataTypes/exercise/dataPoints/'+encodeURIComponent(row.id)+':exportExerciseTcx?alt=media&partialData=true',{headers:{Authorization:'Bearer '+token}});
      if(response.status===429||response.status>=500)throw new HttpError(502,'Google Health is busy. Detailed readings will retry on the next sync.');
      if(response.ok){
        const xml=await response.text();
        if(xml.length>12*1024*1024)throw new HttpError(413,'This export exceeds the 12 MB run-detail limit.');
        if(/<!DOCTYPE|<!ENTITY/i.test(xml)||!/<(?:[\w.-]+:)?Trackpoint\b/.test(xml)||!/<(?:[\w.-]+:)?TrainingCenterDatabase\b/.test(xml)||!/<\/(?:[\w.-]+:)?TrainingCenterDatabase\s*>\s*$/.test(xml.trim())){exportFailed=true;}
        else {
          // Keep expensive sample parsing in the browser. Strip coordinates before private storage.
          const clean=xml.replace(/<(?:[\w.-]+:)?Position(?:\s[^>]*)?>[\s\S]*?<\/(?:[\w.-]+:)?Position\s*>/gi,'')
            .replace(/<(?:[\w.-]+:)?(?:LatitudeDegrees|LongitudeDegrees)(?:\s[^>]*)?>[\s\S]*?<\/(?:[\w.-]+:)?(?:LatitudeDegrees|LongitudeDegrees)\s*>/gi,'');
          const current=await first(env,'SELECT version FROM runs WHERE account_id=? AND id=?',account.id,row.id);
          if(!current||current.version!==row.version)return {...meta,detailStatus:'pending',detailMessage:'This run changed during sync. Reload its readings.'};
          const queries=[statement(env,'DELETE FROM run_exports WHERE account_id=? AND run_id=? AND version=?',account.id,row.id,row.version)];
          // Bound each field below D1's 2 MB row limit, even for non-ASCII metadata.
          for(let offset=0,part=0;offset<clean.length;offset+=400000,part++)queries.push(statement(env,'INSERT INTO run_exports(account_id,run_id,version,part,body) VALUES(?,?,?,?,?)',account.id,row.id,row.version,part,clean.slice(offset,offset+400000)));
          queries.push(statement(env,"UPDATE runs SET detail_json=NULL,detail_status='ready',detail_message='',retry_after=0 WHERE account_id=? AND id=? AND version=?",account.id,row.id,row.version));
          await env.DB.batch(queries);
          return {...meta,detailStatus:'ready',detailMessage:'',tcxPath:'/api/runs/'+row.id+'/tcx'};
        }
      }else exportFailed=true;
    }catch(error){if(error instanceof HttpError)throw error;exportFailed=true;}
  }else exportFailed=true;
  if(!detail&&exportFailed)detail=await heartRateFallback(meta,token,scopes);
  const message=detail?.detailMessage||(!detail?'Detailed readings are unavailable. Reconnect if GPS or heart rate permission was withheld, or retry after the watch finishes syncing.':'');
  await execute(env,'UPDATE runs SET detail_json=?,detail_status=?,detail_message=?,retry_after=? WHERE account_id=? AND id=? AND version=?',detail?JSON.stringify(detail):null,detail?'ready':'unavailable',message,detail?0:now()+6*3600000,account.id,row.id,row.version);
  return detail||{...meta,detailStatus:'unavailable',detailMessage:message};
}
export async function syncAccount(id,env) {
  const account=await first(env,'UPDATE accounts SET sync_until=? WHERE id=? AND sync_until<? AND reconnect=0 RETURNING *',now()+5*60000,id,now());
  if(!account)return;
  try {
    const token=await accessToken(account,env);
    await recentPage(account,token,env);
    await historyPage(account,token,env);
    // Bounded batches stay below Worker subrequest limits. Older pages continue on subsequent invocations.
    const pending=await all(env,"SELECT * FROM runs WHERE account_id=? AND detail_status!='ready' AND retry_after<? ORDER BY start_time DESC LIMIT 1",id,now());
    for(const row of pending)await loadDetail(row,account,token,env);
    await execute(env,'DELETE FROM run_exports WHERE account_id=? AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.account_id=run_exports.account_id AND r.id=run_exports.run_id AND r.version=run_exports.version)',id);
    await execute(env,"UPDATE accounts SET last_sync=?,last_error='' WHERE id=?",now(),id);
  }catch(error){await execute(env,'UPDATE accounts SET last_error=? WHERE id=?',error instanceof HttpError?error.message:'Run sync paused. Saved history is available; the next scheduled sync will retry.',id);}
  finally{await execute(env,'UPDATE accounts SET sync_until=0 WHERE id=?',id);}
}
function publicRun(row,detail=false) {
  return {...JSON.parse(row.summary_json),...(detail&&row.detail_json?JSON.parse(row.detail_json):{}),...(detail&&row.detail_status==='ready'&&!row.detail_json?{tcxPath:'/api/runs/'+row.id+'/tcx'}:{}),detailStatus:row.detail_status,detailMessage:row.detail_message};
}
async function handle(request,env,ctx) {
  configured(env);
  const url=new URL(request.url);
  if(url.pathname==='/auth/callback'&&request.method==='GET')return authCallback(request,env,ctx);
  originCheck(request,env);
  if(request.method==='OPTIONS')return new Response(null,{status:204});
  if(url.pathname==='/auth/start'&&request.method==='POST')return authStart(request,env);
  if(url.pathname==='/auth/exchange'&&request.method==='POST')return authExchange(request,env);
  const account=await session(request,env);
  if(url.pathname==='/api/status'&&request.method==='GET'){
    return json({connected:true,requiresReconnect:Boolean(account.reconnect),syncRunning:account.sync_until>now(),lastSync:account.last_sync?new Date(account.last_sync).toISOString():null,historyComplete:Boolean(account.history_complete),message:account.last_error});
  }
  if(url.pathname==='/api/sync'&&request.method==='POST'){
    if(account.reconnect)throw new HttpError(401,'Reconnect Google Health to resume syncing.');
    ctx.waitUntil(syncAccount(account.id,env));return json({syncStarted:true},202);
  }
  if(url.pathname==='/api/runs'&&request.method==='GET'){
    let cursor=null;
    try{if(url.searchParams.has('cursor'))cursor=JSON.parse(new TextDecoder().decode(unbase64(url.searchParams.get('cursor'))));}catch{throw new HttpError(400,'Invalid run history cursor.');}
    if(cursor&&(!Array.isArray(cursor)||typeof cursor[0]!=='string'||!/^\d+$/.test(cursor[1])))throw new HttpError(400,'Invalid run history cursor.');
    const rows=cursor?await all(env,'SELECT * FROM runs WHERE account_id=? AND (start_time<? OR (start_time=? AND id<?)) ORDER BY start_time DESC,id DESC LIMIT 51',account.id,cursor[0],cursor[0],cursor[1]):await all(env,'SELECT * FROM runs WHERE account_id=? ORDER BY start_time DESC,id DESC LIMIT 51',account.id);
    const more=rows.length>50;rows.length=Math.min(rows.length,50);const last=rows.at(-1);
    return json({runs:rows.map(r=>publicRun(r)),nextCursor:more?base64(enc.encode(JSON.stringify([last.start_time,last.id]))):''});
  }
  const exportPath=/^\/api\/runs\/(\d+)\/tcx$/.exec(url.pathname);
  if(exportPath&&request.method==='GET'){
    const row=await first(env,"SELECT id,version FROM runs WHERE account_id=? AND id=? AND detail_status='ready' AND detail_json IS NULL",account.id,exportPath[1]);
    if(!row)throw new HttpError(404,'Export not found in this account.');
    const parts=await all(env,'SELECT body FROM run_exports WHERE account_id=? AND run_id=? AND version=? ORDER BY part',account.id,row.id,row.version);
    if(!parts.length)throw new HttpError(404,'Export not available yet. Reload the run readings.');
    return new Response(parts.map(p=>p.body).join(''),{headers:{'Content-Type':'application/vnd.garmin.tcx+xml; charset=utf-8','Content-Disposition':'attachment; filename="run-'+row.id+'.tcx"','Content-Security-Policy':"default-src 'none'"}});
  }
  const detailPath=/^\/api\/runs\/(\d+)(\/retry)?$/.exec(url.pathname);
  if(detailPath&&((!detailPath[2]&&request.method==='GET')||(detailPath[2]&&request.method==='POST'))){
    const row=await first(env,'SELECT * FROM runs WHERE account_id=? AND id=?',account.id,detailPath[1]);
    if(!row)throw new HttpError(404,'Run not found in this account.');
    if(!detailPath[2]&&(row.detail_status==='ready'||row.retry_after>now()||account.reconnect))return json({run:publicRun(row,true)});
    return json({run:await loadDetail(row,account,await accessToken(account,env),env)});
  }
  if(url.pathname==='/api/disconnect'&&request.method==='POST'){
    const credentials=await unseal(account.credentials,env);
    const revoke=await google('https://oauth2.googleapis.com/revoke',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:credentials.refreshToken})});
    if(!revoke.ok&&revoke.status!==400)throw new HttpError(502,'Google could not disconnect yet. Retry to remove the connection.');
    await execute(env,'DELETE FROM accounts WHERE id=?',account.id);
    return json({disconnected:true});
  }
  throw new HttpError(404,'Not found.');
}
export default {
  async fetch(request,env,ctx) {
    let response;
    try{response=await handle(request,env,ctx);}catch(error){
      const safe=serviceError(error);
      // Log only known public messages and a code; never request headers, bodies, provider responses, or credentials.
      if(safe.status>=500)console.error('Iron AI sync service error',{code:safe.code,message:safe.message});
      response=json({message:safe.message,code:safe.code},safe.status);
    }
    const headers=new Headers(response.headers);
    headers.set('Cache-Control','no-store');headers.set('Referrer-Policy','no-referrer');headers.set('X-Content-Type-Options','nosniff');
    try{if(request.headers.get('Origin')===app(env).origin){headers.set('Access-Control-Allow-Origin',app(env).origin);headers.set('Vary','Origin');headers.set('Access-Control-Allow-Methods','GET, POST, OPTIONS');headers.set('Access-Control-Allow-Headers','Authorization, Content-Type');headers.set('Access-Control-Max-Age','600');}}catch{}
    return new Response(response.body,{status:response.status,headers});
  },
  async scheduled(_controller,env,ctx) {
    configured(env);
    ctx.waitUntil((async()=>{
      const accounts=await all(env,'SELECT id FROM accounts WHERE reconnect=0');
      for(const account of accounts)await syncAccount(account.id,env);
      for(const table of ['oauth_states','tickets','sessions'])await execute(env,`DELETE FROM ${table} WHERE expires_at<?`,now());
    })());
  }
};
