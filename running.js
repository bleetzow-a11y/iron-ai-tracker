/* Running history stays separate from strength logs and is never sent to workout generation. */
(function () {
  'use strict';
  const D = window.RunningData;
  const storageKey = 'iron-ai-running.connection.v1';
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
  let config = {}, runs = [], selected = '', chart = null, prepared = null, selectedTime = 0;
  let mounted = false, busy = false, message = '', status = null, timer = null, loaded = false, selectedGeneration = 0;
  let refreshing = false, indexVersion = '', viewDirty = false;
  const detailAttempts = new Set();
  try { config = JSON.parse(localStorage.getItem(storageKey) || '{}'); } catch { /* Defaults allow local imports. */ }
  const dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open('iron-ai-running', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('runs', { keyPath: 'cacheKey' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error('Run storage is unavailable in this browser.'));
  });
  // The error is shown when the view opens, without disrupting the strength tracker.
  dbPromise.catch(() => {});
  function persistConfig() { localStorage.setItem(storageKey, JSON.stringify(config)); }
  async function cache(action, value) {
    const db = await dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('runs', action === 'getAll' ? 'readonly' : 'readwrite');
      const req = tx.objectStore('runs')[action](...(value === undefined ? [] : [value]));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(new Error('Run history could not be saved. Free browser storage and retry.'));
    });
  }
  async function reloadCache() {
    runs = (await cache('getAll')).filter(run => run.owner === 'local' || run.owner === config.owner)
      .sort((a, b) => Date.parse(b.startTime) - Date.parse(a.startTime));
  }
  async function clearOwner(owner) {
    if (!owner) return;
    const items = await cache('getAll');
    for (const run of items.filter(r => r.owner === owner)) await cache('delete', run.cacheKey);
  }
  async function api(path, options = {}, anonymous = false) {
    if (!config.service) throw new Error('Add your sync service URL in Connection settings first.');
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (!anonymous && config.token) headers.Authorization = 'Bearer ' + config.token;
    const { responseType, ...requestOptions } = options;
    let response;
    try { response = await fetch(config.service + path, { ...requestOptions, headers, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(45000) }); }
    catch { throw new Error('Cannot reach Google Health sync. Your downloaded runs are still available.'); }
    if(response.ok&&responseType==='text')return response.text();
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 && !anonymous) { delete config.token; persistConfig(); }
      throw new Error(data.message || 'Google Health sync is temporarily unavailable.');
    }
    return data;
  }
  function b64(bytes) { return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  async function connect() {
    const verifier = b64(crypto.getRandomValues(new Uint8Array(32)));
    sessionStorage.setItem('iron-ai-running.verifier', verifier);
    const challenge = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    const data = await api('/auth/start', { method: 'POST', body: JSON.stringify({ challenge }) }, true);
    const url = new URL(data.url);
    if (url.origin !== 'https://accounts.google.com') throw new Error('The sync service returned an invalid Google authorization URL.');
    location.assign(url.href);
  }
  async function completeConnection() {
    const params = new URLSearchParams(location.hash.split('?')[1] || '');
    if (!params.has('ticket') && !params.has('error')) return;
    history.replaceState(null, '', location.pathname + location.search + '#running');
    if (params.has('error')) throw new Error('Google Health could not connect. Check the allowed Google account and permissions, then retry.');
    const verifier = sessionStorage.getItem('iron-ai-running.verifier');
    sessionStorage.removeItem('iron-ai-running.verifier');
    if (!verifier) throw new Error('This connection attempt expired. Start Connect Google Health again in this browser.');
    const data = await api('/auth/exchange', { method: 'POST', body: JSON.stringify({ ticket: params.get('ticket'), verifier }) }, true);
    if (config.owner && config.owner !== data.owner) await clearOwner(config.owner);
    config = { service: config.service, token: data.token, owner: data.owner };
    persistConfig();
    message = 'Google Health connected. Importing your run history…';
  }
  const distance = v => v === null || v === undefined ? '—' : (v / D.MILE).toFixed(2);
  const date = value => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(value));
  const when = value => value ? new Intl.DateTimeFormat(undefined, { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }).format(new Date(value)) : 'Not synced yet';
  function heading() {
    return `<div class="page-heading run-heading"><div><div class="eyebrow">YOUR TRAINING, IN MOTION</div><h1>Running</h1><p>Explore your pace, heart rate and elevation over time.</p></div><span class="run-status ${config.token ? 'connected' : ''}"><span></span>${config.token ? status?.requiresReconnect ? 'Reconnect needed' : 'Google Health connected' : 'Run history'}</span></div>`;
  }
  function connectionCard() {
    const connected = Boolean(config.token);
    const syncing = Boolean(status?.syncRunning);
    return `<section class="card page-card run-connection"><div class="run-connection-copy"><h2>Google Health</h2><p>${connected ? `Last sync: ${esc(when(status?.lastSync))}${status && !status.historyComplete ? ' · Importing older runs' : ''}. Runs sync automatically about every 15 minutes after your watch uploads them.` : 'Connect your account to automatically bring your run history into Iron AI.'}</p></div><div class="button-row"><button type="button" class="button primary" data-run-action="${connected && !status?.requiresReconnect ? 'sync' : config.service ? 'connect' : 'setup'}" ${busy || syncing ? 'disabled' : ''}>${syncing ? 'Syncing…' : connected && !status?.requiresReconnect ? 'Sync now' : config.service ? 'Connect Google Health' : 'Set up Google Health'}</button><button type="button" class="button secondary" data-run-action="import" ${busy ? 'disabled' : ''}>Import TCX</button><input id="run-import" type="file" accept=".tcx,.xml,application/xml,text/xml" hidden></div><p class="run-disclosure">Connecting lets Iron AI read workouts, heart rate and GPS exports to display these charts. Your private sync service stores the connection and run history. Route coordinates are discarded. Running data is not sent for AI suggestions.</p><details id="run-connection-settings"><summary>Connection settings</summary><form id="run-service-form" class="stack"><div><label for="run-service">Sync service URL</label><input type="url" id="run-service" name="service" value="${esc(config.service || '')}" placeholder="https://iron-ai-health.your-account.workers.dev" required><small class="muted">Use the URL from your Google Health sync setup.</small></div><div class="button-row"><button class="button secondary" type="submit">Save connection</button>${connected ? '<button type="button" class="button ghost" data-run-action="disconnect">Disconnect and remove synced runs</button>' : ''}</div></form></details></section>`;
  }
  function render() {
    if (!mounted) return;
    chart?.destroy(); chart = null;
    const root = $('running');
    if (!runs.some(r => r.cacheKey === selected)) selected = runs[0]?.cacheKey || '';
    const run = runs.find(r => r.cacheKey === selected);
    root.innerHTML = `${heading()}${connectionCard()}<p class="run-message ${message ? 'has-message' : ''}" role="status">${esc(message || status?.message || '')}</p>${runs.length ? `<section class="card page-card run-detail"><div class="run-detail-top"><div><label for="run-select">Selected run · ${runs.length} ${runs.length === 1 ? 'run' : 'runs'}</label><select id="run-select">${runs.map(r => `<option value="${esc(r.cacheKey)}"${r.cacheKey === selected ? ' selected' : ''}>${esc(date(r.startTime))} · ${esc(r.name)} · ${distance(r.distance)} mi${r.owner === 'local' ? ' · Imported' : ''}</option>`).join('')}</select></div>${run?.owner === 'local' ? '<button type="button" class="button ghost" data-run-action="delete">Remove import</button>' : ''}</div><div id="run-content"></div></section>` : `<section class="card empty run-empty"><div class="run-empty-icon" aria-hidden="true">↗</div><h2>Your next perspective</h2><p>${config.token ? 'Your run history will appear as Google Health syncs. You can also import a TCX export.' : 'Connect Google Health or import your TCX export to explore a run.'}</p><p class="muted">Pace · Heart rate · Elevation</p></section>`}`;
    if (run) renderRun(run);
  }
  function renderRun(run) {
    const content = $('run-content'); if (!content) return;
    const stat = (label, value, unit) => `<div class="run-stat"><span>${label}</span><strong>${value}<small>${unit}</small></strong></div>`;
    content.innerHTML = `<div class="run-stats">${stat('Distance',distance(run.distance),'mi')}${stat('Active time',D.formatTime(run.active),'')}${stat('Avg. pace',D.formatPace(run.averagePace),'/mi')}${stat('Avg. heart rate',run.averageHr === null || run.averageHr === undefined ? '—' : Math.round(run.averageHr),'BPM')}${stat('Climb',run.climb === null || run.climb === undefined ? '—' : Math.round(run.climb / .3048),'ft')}</div><div id="run-detail-body"></div>`;
    const body = $('run-detail-body');
    if (!run.samples?.length) {
      body.innerHTML = `<div class="run-data-empty"><p>${esc(run.detailMessage || (run.detailStatus === 'unavailable' ? 'Detailed readings are not available for this run yet.' : 'Loading readings for this run…'))}</p>${config.token && run.owner !== 'local' ? '<button type="button" class="button secondary" data-run-action="retry">Load readings</button>' : ''}</div>`;
      return;
    }
    prepared = D.prepare(run);
    selectedTime = Math.min(selectedTime, run.elapsed);
    body.innerHTML = `<div class="run-legend"><span class="run-pace">● Pace <small>min/mi</small></span><span class="run-hr">● Heart rate <small>BPM</small></span><span class="run-elevation">● Elevation <small>ft vs. start</small></span></div><div class="run-chart-area"><canvas id="run-chart" role="img" aria-label="Pace, heart rate and elevation throughout the selected run. Use the time slider below for exact measurements."></canvas><p id="run-chart-fallback" hidden>Chart is unavailable. You can still inspect every time using the slider below.</p></div><div class="run-inspector"><div class="run-inspector-heading"><label for="run-time">Inspect time <output id="run-time-label"></output></label><span id="run-clock" class="muted"></span></div><input id="run-time" type="range" min="0" max="${Math.floor(run.elapsed)}" step="1" value="${Math.floor(selectedTime)}" aria-describedby="run-slider-help"><div class="run-slider-labels"><span>0:00</span><span>${D.formatTime(run.elapsed)}</span></div><div class="run-readings" id="run-readings" role="status" aria-live="polite" aria-atomic="true"></div><p class="muted" id="run-slider-help">Drag the slider or tap the chart. Arrow keys adjust one second. Pace uses 15-second smoothing; the chart caps pace at 30:00/mi. Each metric has its own scale.</p></div>${!prepared.hasElevation || !prepared.hasHr || !prepared.hasDistance ? `<p class="run-availability">${[!prepared.hasDistance && 'Pace readings unavailable',!prepared.hasHr && 'Heart rate unavailable',!prepared.hasElevation && 'Elevation unavailable'].filter(Boolean).join(' · ')}. Available measurements are still shown.</p>` : ''}${run.detailMessage ? `<p class="muted">${esc(run.detailMessage)}</p>` : ''}`;
    renderChart(run); updateInspector();
  }
  function renderChart(run) {
    chart?.destroy(); chart = null;
    if (!$('run-chart') || !prepared) return;
    if (!window.Chart) { $('run-chart').hidden = true; $('run-chart-fallback').hidden = false; return; }
    $('run-chart').hidden = false; $('run-chart-fallback').hidden = true;
    const line = (label, field, color, axis) => ({ label, data: prepared.series.map(p => ({ x:p.t, y:field === 'pace' ? p.pace === Infinity ? 1800 : p.pace === null ? null : Math.min(1800,p.pace) : p[field] })), yAxisID:axis, borderColor:color, backgroundColor:color, borderWidth:2, pointRadius:0, pointHitRadius:8, tension:0, spanGaps:false });
    const cursor = { id:'runCursor', afterDraw(c) {
      const x = c.scales.x.getPixelForValue(selectedTime), {top,bottom,left,right} = c.chartArea;
      if (x < left || x > right) return;
      const ctx=c.ctx; ctx.save(); ctx.strokeStyle='#edf3e3aa'; ctx.lineWidth=1; ctx.setLineDash([4,4]); ctx.beginPath(); ctx.moveTo(x,top); ctx.lineTo(x,bottom); ctx.stroke(); ctx.restore();
    } };
    const tick = color => ({ color, font:{size:10}, maxTicksLimit:5 });
    chart = new Chart($('run-chart'), {
      type:'line', data:{datasets:[line('Pace','pace','#6ec9ff','pace'),line('Heart rate','hr','#ff9b71','hr'),line('Elevation','elevation','#c1f65a','elevation')]}, plugins:[cursor],
      options:{responsive:true,maintainAspectRatio:false,animation:false,normalized:true,parsing:false,
        plugins:{legend:{display:false},tooltip:{enabled:false}},
        onClick(event){const px=event.x;if(px>=chart.chartArea.left&&px<=chart.chartArea.right){selectedTime=Math.round(chart.scales.x.getValueForPixel(px));updateInspector();}},
        scales:{x:{type:'linear',min:0,max:run.elapsed,ticks:{...tick('#a1a9a4'),callback:v=>D.formatTime(v)},grid:{color:'#2a332d'}},
          pace:{type:'linear',position:'left',reverse:true,min:Math.max(0,Math.floor(Math.min(...prepared.series.map(p=>p.pace).filter(v=>Number.isFinite(v)&&v>0),600)/60)*60-60),max:1800,display:prepared.hasDistance,ticks:{...tick('#6ec9ff'),callback:v=>D.formatTime(v)},grid:{color:'#2a332d'}},
          hr:{type:'linear',position:'right',display:prepared.hasHr,ticks:tick('#ff9b71'),grid:{drawOnChartArea:false}},
          elevation:{type:'linear',position:'right',offset:true,display:prepared.hasElevation,ticks:tick('#c1f65a'),grid:{drawOnChartArea:false}}}}
    });
  }
  function updateInspector() {
    const run = runs.find(r=>r.cacheKey===selected); if (!run || !prepared || !$('run-time')) return;
    selectedTime=Math.max(0,Math.min(Math.floor(run.elapsed),selectedTime));
    const value=prepared.read(selectedTime);
    $('run-time').value=selectedTime;
    $('run-time').setAttribute('aria-valuetext',D.formatTime(selectedTime)+' into the run');
    $('run-time-label').textContent=D.formatTime(selectedTime);
    $('run-clock').textContent=new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit',second:'2-digit'}).format(new Date(Date.parse(run.startTime)+selectedTime*1000));
    $('run-readings').innerHTML=`<div class="run-pace"><span>Pace</span><strong>${D.formatPace(value.pace)}</strong><small>${value.pace===Infinity?'':'min/mi'}</small></div><div class="run-hr"><span>Heart rate</span><strong>${value.hr===null?'—':Math.round(value.hr)}</strong><small>BPM</small></div><div class="run-elevation"><span>Elevation</span><strong>${value.elevation===null?'—':(value.elevation>0?'+':'')+value.elevation.toFixed(1)}</strong><small>ft vs. start</small></div><div><span>Distance</span><strong>${distance(value.distance)}</strong><small>mi</small></div>`;
    chart?.draw();
  }
  async function loadDetail(force=false) {
    const run=runs.find(r=>r.cacheKey===selected); if(!run||run.owner==='local'||!config.token||run.samples?.length&&!force)return;
    const attempt=run.cacheKey+'|'+run.version+'|'+status?.lastSync;
    if(!force&&detailAttempts.has(attempt))return;
    detailAttempts.add(attempt);
    const generation=++selectedGeneration;
    try {
      const data=await api('/api/runs/'+encodeURIComponent(run.id)+(force?'/retry':''),force?{method:'POST',body:'{}'}:{});
      if(data.run?.tcxPath){
        if(data.run.tcxPath!=='/api/runs/'+run.id+'/tcx')throw new Error('Invalid workout export location.');
        data.run=D.parseTcx(await api(data.run.tcxPath,{responseType:'text'}),data.run);
        delete data.run.tcxPath;
      }
      if(data.run){await cache('put',{...data.run,owner:config.owner,cacheKey:config.owner+':'+data.run.id});await reloadCache();}
      if(mounted&&generation===selectedGeneration)render();
    }catch(error){message=error.message;if(mounted&&generation===selectedGeneration)render();}
  }
  async function refresh(startSync=false) {
    if(!config.token||refreshing)return;
    refreshing=true;
    try {
    const previous=JSON.stringify(status);
    status=await api('/api/status');
    const version=[config.owner,status.lastSync,status.historyComplete].join('|');
    const changed=version!==indexVersion;
    if(changed){
    let cursor='', seen=new Set(), remoteIds=new Set();
    do {
      const data=await api('/api/runs'+(cursor?'?cursor='+encodeURIComponent(cursor):''));
      for(const run of data.runs){remoteIds.add(run.id);const old=runs.find(r=>r.owner===config.owner&&r.id===run.id);await cache('put',{...run,...(old?.version===run.version&&old.samples?{samples:old.samples,detailStatus:old.detailStatus}:{}),owner:config.owner,cacheKey:config.owner+':'+run.id});}
      cursor=data.nextCursor||'';if(cursor&&seen.has(cursor))throw new Error('Run history pagination stopped unexpectedly. Retry sync.');seen.add(cursor);
    }while(cursor);
    // The service's complete current index is authoritative for source deletions.
    for(const run of runs.filter(r=>r.owner===config.owner&&!remoteIds.has(r.id)))await cache('delete',run.cacheKey);
    await reloadCache();
    indexVersion=version;
    }
    const age=status.lastSync?Date.now()-Date.parse(status.lastSync):Infinity;
    if(startSync&&!status.syncRunning&&!status.requiresReconnect&&age>(status.historyComplete?15*60000:60000))await api('/api/sync',{method:'POST',body:'{}'});
    if(mounted&&(changed||previous!==JSON.stringify(status))){
      if($('running').contains(document.activeElement)&&document.activeElement.matches('input,select,textarea'))viewDirty=true;
      else{render();await loadDetail();}
    }
    }finally{refreshing=false;}
  }
  async function perform(action) {
    if(busy)return;
    busy=true;message='';
    try {
      if(action==='setup'){$('run-connection-settings').open=true;$('run-service').focus();return;}
      if(action==='connect')await connect();
      if(action==='sync'){await api('/api/sync',{method:'POST',body:'{}'});message='Sync started. Your history will update automatically.';await refresh();}
      if(action==='retry')await loadDetail(true);
      if(action==='import'){$('run-import').click();return;}
      if(action==='disconnect'){
        if(!confirm('Disconnect Google Health and remove its downloaded run history from this browser and your sync service? Imported TCX runs stay on this device.'))return;
        await api('/api/disconnect',{method:'POST',body:'{}'});await clearOwner(config.owner);config={service:config.service};persistConfig();status=null;indexVersion='';await reloadCache();message='Google Health disconnected. Synced runs removed.';
      }
      if(action==='delete'){const run=runs.find(r=>r.cacheKey===selected);if(run?.owner==='local'&&confirm('Remove this imported run from this browser?')){await cache('delete',run.cacheKey);await reloadCache();selected='';}}
    }catch(error){message=error.message;}
    finally{busy=false;if(mounted&&action!=='setup'&&action!=='import')render();}
  }
  $('running').addEventListener('click',event=>{const button=event.target.closest('[data-run-action]');if(button)void perform(button.dataset.runAction);});
  $('running').addEventListener('input',event=>{if(event.target.id==='run-time'){selectedTime=Number(event.target.value);updateInspector();}});
  $('running').addEventListener('focusout',()=>{if(viewDirty){viewDirty=false;setTimeout(()=>{if(mounted){render();loadDetail().catch(error=>{message=error.message;render();});}},0);}});
  $('running').addEventListener('change',async event=>{
    try {
      if(event.target.id==='run-select'){selectedGeneration++;selected=event.target.value;selectedTime=0;prepared=null;render();await loadDetail();}
      if(event.target.id==='run-import'){
        const file=event.target.files[0];if(!file)return;if(file.size>12*1024*1024)throw new Error('Choose a TCX file smaller than 12 MB.');
        const run=D.parseTcx(await file.text());run.name=file.name.replace(/\.(tcx|xml)$/i,'').slice(0,180)||'Imported run';run.owner='local';run.cacheKey='local:'+run.id;
        await cache('put',run);await reloadCache();selected=run.cacheKey;selectedTime=Math.round(run.samples[0].t+15);message='Run imported. Its route coordinates were discarded.';render();
      }
    }catch(error){message=error.message;render();}
  });
  $('running').addEventListener('submit',async event=>{
    if(event.target.id!=='run-service-form')return;event.preventDefault();
    try {
      const service=new URL(new FormData(event.target).get('service'));
      if(service.protocol!=='https:'&&!(service.protocol==='http:'&&['localhost','127.0.0.1'].includes(service.hostname)))throw new Error('Use an HTTPS sync service URL.');
      if(service.username||service.password||service.search||service.hash||!['','/'].includes(service.pathname))throw new Error('Enter the service origin without a path, query or credentials.');
      if(config.service!==service.origin){await clearOwner(config.owner);config={service:service.origin};persistConfig();status=null;indexVersion='';await reloadCache();}
      message='Connection saved. Select Connect Google Health to authorize your account.';
    }catch(error){message=error.message;}
    render();
  });
  async function mount(){
    mounted=true;render();
    try{if(!loaded){loaded=true;await completeConnection();}await reloadCache();render();await refresh(true);}
    catch(error){message=error.message;render();}
    if(!timer)timer=setInterval(()=>{if(mounted&&!document.hidden&&!busy&&config.token)refresh(true).catch(error=>{message=error.message;render();});},15000);
  }
  function unmount(){mounted=false;selectedGeneration++;chart?.destroy();chart=null;clearInterval(timer);timer=null;}
  window.addEventListener('iron-chart-ready',()=>{if(mounted){const run=runs.find(r=>r.cacheKey===selected);if(run&&prepared)renderChart(run);}});
  window.RunningPage={mount,unmount};
})();
