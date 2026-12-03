/**
 * MixMind Local — Decode Queue (2b gap)
 * Discovery-first: fast MediaStore scan → Room discovered → background analyze queue-first
 * Priority: playing → next 5 in Queue → recently played (Session) → rest (dateAdded DESC)
 * Native path: AndroidBridge.openFile(contentUri) → readFile(cachePath) → base64 → AudioContext.decodeAudioData → MixMind analysis (heur enrich for now; FileEngine when bundle loaded)
 * Web path: heuristic enrich only (demo)
 * Emits: window.dispatchEvent('mixmind:decode', {state, pending, completed, total})
 */
(function(){
  'use strict';
  if (window.MixMindDecodeQueue) return;
  const LS_PAUSED='mm.decode.paused';
  let _queue=[], _state='idle', _current=null, _completed=0, _total=0, _errors=[];
  let _store=null; // {getAll, getById, upsertTrack}

  function isAndroid(){return typeof window.AndroidBridge!=='undefined' && typeof AndroidBridge.openFile==='function'}
  function getStore(){
    if(_store) return _store;
    // in-memory store backed by Library scans
    const mem={tracks:[]};
    mem.getAll=()=>mem.tracks.slice();
    mem.getById=(id)=>mem.tracks.find(t=>String(t.id)===String(id));
    mem.upsertTrack=(t)=>{ const i=mem.tracks.findIndex(x=>String(x.id)===String(t.id)); if(i>=0) mem.tracks[i]=t; else mem.tracks.push(t); };
    _store=mem; return mem;
  }
  function isAnalyzed(t){
    if(!t) return false;
    if(t.state==='analyzing') return false;
    if(t.bpm!=null && t.key!=null && t.overallConf!=null && Number(t.overallConf)>=0.25) return true;
    if(t.analyzed===true && t.bpm!=null) return true;
    return false;
  }
  function emit(){
    const detail={state:_state, current:_current, pending:_queue.length, total:_total, completed:_completed, errors:_errors.slice(-3)};
    try{ window.dispatchEvent(new CustomEvent('mixmind:decode',{detail})); }catch(e){}
  }
  function buildPriority(){
    const store=getStore(); const all=store.getAll().filter(t=>!isAnalyzed(t));
    if(!all.length) return [];
    // try to get Queue/Transport for priority
    let playingId=null, nextIds=[], recentIds=[];
    try{ if(window.MixMindEverywhere && window._queue){ const q=window._queue; const cur=q.current(); playingId=cur?String(cur.id):null; } }catch(e){}
    try{
      const q=window._queue;
      if(q && q.snapshot){
        const snap=q.snapshot(); const idx=q.getCursor();
        nextIds=snap.slice(idx+1, idx+6).map(t=>String(t.id));
      }
    }catch(e){}
    const scores={};
    all.forEach(t=>{
      const id=String(t.id);
      let s=100;
      if(id===String(playingId)) s=0;
      else if(nextIds.indexOf(id)!==-1) s=1+nextIds.indexOf(id);
      else if(recentIds.indexOf(id)!==-1) s=10+recentIds.indexOf(id);
      scores[id]=s;
    });
    all.sort((a,b)=> scores[String(a.id)]-scores[String(b.id)]);
    return all.map(t=>String(t.id));
  }
  function publishAnalysis(track){
    const fields=['bpm','key','energy','overallConf','analysisConfidence','beatGrid','sections','vocalRisk','introVocalRisk','outroVocalRisk','vocalRiskUnassessed','analysisSource','analysisComplete','status','analyzed'];
    const patch={};fields.forEach(k=>{if(track[k]!==undefined)patch[k]=track[k]});
    const apply=list=>{if(!Array.isArray(list))return;const hit=list.find(t=>String(t.id)===String(track.id));if(hit)Object.assign(hit,patch)};
    apply(window._libTracks);apply(window._visibleLibraryTracks);
    try{if(typeof _queueTracks!=='undefined')apply(_queueTracks)}catch(_){}
    try{
      const cache=JSON.parse(localStorage.getItem('mm.analysisCache')||'{}');
      cache[String(track.id)]={bpm:track.bpm,key:track.key,energy:track.energy,overallConf:track.overallConf,analysisConfidence:track.analysisConfidence,
        beatGrid:track.beatGrid?{bpm:track.beatGrid.bpm,confidence:track.beatGrid.confidence,firstBeat:track.beatGrid.firstBeat,beatInterval:track.beatGrid.beatInterval,barInterval:track.beatGrid.barInterval,downbeatTime:track.beatGrid.downbeatTime,downbeatConfidence:track.beatGrid.downbeatConfidence}:null,
        sections:track.sections?{introEnd:track.sections.introEnd,dropStart:track.sections.dropStart,breakdownStart:track.sections.breakdownStart,outroStart:track.sections.outroStart,confidence:track.sections.confidence}:null,
        vocalRisk:track.vocalRisk,introVocalRisk:track.introVocalRisk,outroVocalRisk:track.outroVocalRisk,vocalRiskUnassessed:track.vocalRiskUnassessed,
        analysisSource:track.analysisSource,analysisComplete:track.analysisComplete,status:track.status,analyzed:track.analyzed};
      localStorage.setItem('mm.analysisCache',JSON.stringify(cache));
    }catch(e){}
    try{if(typeof updateTransitionPill==='function')updateTransitionPill()}catch(_){}
  }
  async function decodeOne(id){
    const store=getStore(); let track=store.getById(id);
    if(!track) return {ok:false, reason:'not found'};
    if(isAnalyzed(track)) return {ok:true, skipped:true};
    // mark analyzing
    track={...track, state:'analyzing', analyzing:true};
    store.upsertTrack(track); emit();
    const t0=Date.now();let cachePathToDelete=null;
    try{
      let buf=null;
      if(isAndroid()){
        const openRaw=AndroidBridge.openFile(track.contentUri, track.title||'track');
        let open; try{ open=JSON.parse(openRaw);}catch(e){ open={error:openRaw};}
        if(open.error) throw new Error(open.error);
        const cachePath=open.cachePath;
        if(!cachePath) throw new Error('no cachePath');
        cachePathToDelete=cachePath;
        const sourceSize=Number(open.size)||0;
        // AudioContext demuxers generally require a complete container/stream;
        // do not pass a byte prefix as though it were a valid audio file.
        if(!sourceSize||sourceSize>30*1024*1024)throw new Error('File exceeds the 30 MiB local-analysis limit; playback remains available, analysis was not truncated.');
        const readRaw=AndroidBridge.readFile(cachePath,0,sourceSize);
        let read; try{ read=JSON.parse(readRaw);}catch(e){ read={};}
        if(read.error) throw new Error(read.error);
        if(!read.base64) throw new Error('empty audio data');
        const bytes=Uint8Array.from(atob(read.base64),c=>c.charCodeAt(0));
        if(bytes.length!==sourceSize)throw new Error('Incomplete local audio read; analysis not run on a truncated file.');
        // decode via AudioContext
        const ctx=getAudioCtx();
        const ab=bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset+bytes.byteLength);
        buf=await ctx.decodeAudioData(ab);
      } else {
        // web/demo: no native decode, heuristic synthesis
        await new Promise(r=>setTimeout(r, 60)); // simulate decode
        // keep analyzing flag briefly to show badge
      }
      // Use MixMind's bundled analysis engine only. Never turn a title-based guess
      // into a fake BPM/key or present it as completed analysis.
      if(!buf||!window.FileEngine)throw new Error('Audio analysis could not decode this local file; no synthetic BPM/key was assigned.');
      const bg=FileEngine.detectBeatGrid(buf);
      const kd=FileEngine.detectKeyDetailed?FileEngine.detectKeyDetailed(buf):null;
      const energyCurve=FileEngine.detectEnergyCurve?FileEngine.detectEnergyCurve(buf,2):null;
      const energy=energyCurve&&FileEngine.energyScoreFromCurve?FileEngine.energyScoreFromCurve(energyCurve):null;
      const sections=FileEngine.detectSections?FileEngine.detectSections(buf,bg?.bpm,bg,energyCurve):null;
      const texture=FileEngine.detectVocalDensityCurve?FileEngine.detectVocalDensityCurve(buf,2):null;
      const bpmConfidence=Number(bg?.confidence)||0.2,keyConfidence=Number(kd?.confidence)||0.2,sectionConfidence=Number(sections?.confidence)||0.2;
      const overallConf=(bpmConfidence+keyConfidence+sectionConfidence)/3;
      const summary=texture?.summary||{};
      track={...track,bpm:bg?.bpm||track.bpm,key:kd?.key||track.key,energy:energy||track.energy,overallConf,
        analysisConfidence:{overall:overallConf,bpm:bpmConfidence,key:keyConfidence,sections:sectionConfidence},
        beatGrid:bg||null,sections:sections||null,vocalRisk:summary.vocalRisk,
        introVocalRisk:summary.introVocalRisk,vocalRiskUnassessed:false,
        outroVocalRisk:summary.outroVocalRisk,vocalCurve:texture?.curve||null,
        analysisSource:'MixMind local DSP · full file',analysisComplete:true,state:'analyzed',analyzed:true,analyzing:false,
        analyzedAt:Date.now(),analyzedMs:Date.now()-t0};
      store.upsertTrack(track);publishAnalysis(track); emit();
      return {ok:true,id,analysisConfidence:overallConf};
    }catch(e){
      const msg=String(e.message||e).slice(0,200);
      track={...track,state:'discovered',analyzing:false,lastError:msg};
      store.upsertTrack(track);publishAnalysis(track);
      _errors.push({id, reason:msg}); if(_errors.length>20) _errors.shift();
      emit(); return {ok:false, reason:msg};
    } finally {
      if(cachePathToDelete&&window.AndroidBridge&&typeof AndroidBridge.deleteCachedFile==='function'){
        try{AndroidBridge.deleteCachedFile(cachePathToDelete)}catch(_){}
      }
    }
  }
  function getAudioCtx(){
    if(window._mixmindAudioCtx) return window._mixmindAudioCtx;
    const AC=window.AudioContext||window.webkitAudioContext;
    const ctx=new AC(); window._mixmindAudioCtx=ctx; return ctx;
  }
  async function runNext(){
    if(_state==='paused') return;
    if(document.hidden){ await new Promise(r=>setTimeout(r,800)); }
    if(!_queue.length){
      const next=buildPriority(); if(!next.length){ _state='idle'; _current=null; emit(); return;}
      _queue=next; _total=_queue.length; _completed=0;
    }
    const id=_queue.shift(); _current=id; _state='running'; emit();
    await decodeOne(id); _completed++;
    await new Promise(r=>{ if(window.requestIdleCallback){ try{ requestIdleCallback(r,{timeout:80}); return; }catch(e){ try{ requestIdleCallback(r); return; }catch(e2){} } } setTimeout(r,80); });
    if(_queue.length) runNext();
    else { const more=buildPriority(); if(more.length){ _queue=more; _total+=more.length; runNext(); } else { _state='idle'; _current=null; emit(); } }
  }
  function start(tracks){
    if(tracks && Array.isArray(tracks)){
      const store=getStore(); tracks.forEach(t=> store.upsertTrack(t));
    }
    if(_state==='running') return;
    if(localStorage.getItem(LS_PAUSED)==='1'){ _state='paused'; emit(); return;}
    _queue=buildPriority(); if(!_queue.length){ _state='idle'; emit(); return;}
    _total=_queue.length; _completed=0; _errors=[]; _state='running'; emit(); runNext();
  }
  function pause(){ try{localStorage.setItem(LS_PAUSED,'1')}catch(e){} _state='paused'; emit();}
  function resume(){ try{localStorage.setItem(LS_PAUSED,'0')}catch(e){} if(_state==='paused'){ _state='idle'; emit(); start();}}
  function seedFromTracks(tracks){ const s=getStore(); s.tracks=tracks.slice(); emit(); }
  window.MixMindDecodeQueue={start, pause,resume, getStore, seedFromTracks, isAnalyzed, buildPriority, getState:()=>({state:_state, pending:_queue.length, total:_total, completed:_completed, errors:_errors.slice(-3), current:_current})};
})();
