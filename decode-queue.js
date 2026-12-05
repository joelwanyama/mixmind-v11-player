/**
 * MixMind Local — Decode Queue
 *
 * Discovery-first: fast MediaStore scan → the library is known → the songs
 * that are about to be heard are measured in the background.
 *
 * What is measured, and in what order:
 *   1. the song that is playing,
 *   2. the songs queued behind it — the ones the Queue tab calls "Next up",
 *   3. the rest of the library, newest first, but only when the person asks
 *      for it with the "All" button.
 *
 * A song in a folder the person switched off is never measured.
 *
 * A song that has already been measured is never measured again, not even
 * after the app has been closed and opened.  The mark of a song is its
 * number, the size of its file and the time the file was last changed, so
 * the measurement belongs to the file: as long as the file is the same, the
 * measurement is the same, and when the file is replaced the song is
 * measured again.
 *
 * A song that cannot be measured is remembered too, so the app does not
 * keep trying the same song over and over.  A song that failed because the
 * file was half-written is tried again the next time the app is opened; a
 * song that failed because the file cannot be read at all is left alone
 * until the file itself changes.
 *
 * The measuring itself happens on a worker of its own, so that the screen
 * is never held still by it.  The screen is also given a turn between the
 * parts of the work, so the app stays usable while a song is being
 * measured.
 *
 * Emits: window.dispatchEvent('mixmind:decode', {state, pending, completed, total})
 */
(function(){
  'use strict';
  if (window.MixMindDecodeQueue) return;
  const LS_PAUSED='mm.decode.paused';
  const LS_SCOPE='mm.decode.scope';
  const LS_CACHE='mm.analysisCache';
  const LS_FAILURES='mm.analysisFailures';
  /**
   * How many songs ahead of the one that is playing are measured.
   *
   * <p>The queue holds every song in the library, so measuring the whole
   * queue would mean measuring the whole library.  Only the songs that are
   * about to be heard are measured, which is what the player actually needs
   * and what keeps the work off the person's screen.
   */
  const QUEUE_WINDOW=25;
  /**
   * How long the app waits between two songs, at the very least.
   *
   * <p>Without a pause the app keeps itself busy and the person cannot
   * tap anything.  This is the gap between two songs.
   */
  const GAP_MS=120;
  /**
   * How long the measuring of one song may take before the app gives up
   * and does it on the screen itself.
   */
  const WORKER_TIMEOUT_MS=90000;
  /**
   * The fields of a measurement that are kept.
   */
  const ANALYSIS_FIELDS=['bpm','key','energy','overallConf','analysisConfidence','beatGrid','sections',
                         'vocalRisk','introVocalRisk','outroVocalRisk','vocalRiskUnassessed','analysisSource',
                         'analysisComplete','status','analyzed'];
  let _queue=[], _state='idle', _current=null, _completed=0, _total=0, _errors=[];
  let _store=null; // {getAll, getById, upsertTrack}
  let _librarySize=0; // how many songs the library holds
  let _scope='queue'; // 'queue' or 'library'
  let _attempted=new Set(); // the songs tried in this session
  let _failed={}; // the songs that could not be measured, and why

  /**
   * Gives the screen a turn.
   *
   * <p>The measurement of one song is a piece of work.  Without a turn in
   * the middle of it the screen cannot move at all until the song is done,
   * which is what made the app feel slow.
   */
  const yieldToUI=()=>new Promise(resolve=>{
    setTimeout(()=>{
      if(window.requestIdleCallback){
        try{requestIdleCallback(()=>resolve(),{timeout:120});return}catch(e){}
      }
      resolve();
    },GAP_MS);
  });

  /**
   * The mark of a song.
   *
   * <p>The mark is the number the media database gives the song, the size of
   * the file and the time the file was last changed.  The measurement of a
   * song belongs to this mark, so the song is measured once for as long as
   * the file is the same, and measured again when the file changes.
   */
  function fingerprintOf(track){
    try{if(typeof window.trackFingerprint==='function')return window.trackFingerprint(track)}catch(e){}
    if(!track) return '';
    const id=track.id!=null?String(track.id):'';
    const size=(track.size!=null&&track.size!=='')?String(track.size):'';
    const modified=(track.modified!=null&&track.modified!=='')?String(track.modified):'';
    if(size&&modified)return id+'|'+size+'|'+modified;
    return id+'|'+(track.contentUri||'')+'|'+(track.duration||'')+'|'+(track.dateAdded||'');
  }

  function isAndroid(){return typeof window.AndroidBridge!=='undefined' && typeof window.AndroidBridge.scanLibrary==='function'}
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

  /**
   * Whether a song lies in a folder the person switched off.
   *
   * <p>A song that is switched off is not measured.  Measuring it would
   * take the screen away from the person for a song they asked not to see.
   */
  function folderIsOff(track){
    try{
      if(typeof matchesFolderFilter==='function') return !matchesFolderFilter(track);
    }catch(e){}
    return false;
  }

  /**
   * What the measurement covers.
   *
   * <p>By default it is the queue: the song that is playing and the songs
   * queued behind it.  A song the person has not queued is not measured,
   * because measuring it takes the screen away from the person.
   */
  function scopeIsLibrary(){
    try{return localStorage.getItem(LS_SCOPE)==='library'}catch(e){return false}
  }
  function setScope(scope){
    _scope=(scope==='library')?'library':'queue';
    try{localStorage.setItem(LS_SCOPE,_scope)}catch(e){}
    if(_state==='running'){
      // The new scope takes effect at once.  The list of songs to measure is
      // put together again from the songs that are left, so a person who
      // changes their mind does not have to wait for the whole library to
      // be measured first.
      const next=buildPriority();
      const have=new Set(_queue);
      for(const id of next) if(!have.has(id)) _queue.push(id);
      _total=_completed+_queue.length;
    }
    emit();
  }
  function getScope(){return _scope}

  /**
   * The measurements that were made before, kept between sessions.
   *
   * <p>Without this the app measured every song in the library again every
   * time it was opened, which is exactly what the person said must not
   * happen.
   *
   * <p>The store is read once, not once per song.  Reading it once per song
   * meant reading the whole of it thousands of times when the library was
   * large, and that was one of the reasons the app was slow even with the
   * measuring stopped.
   */
  let _cacheIndex=null;
  function cacheIndex(){
    if(_cacheIndex) return _cacheIndex;
    const byId=new Map(),byMark=new Map();
    try{
      const raw=localStorage.getItem(LS_CACHE);
      const parsed=raw?JSON.parse(raw):null;
      if(parsed&&typeof parsed==='object'){
        for(const key of Object.keys(parsed)){
          const value=parsed[key];
          if(!value||typeof value!=='object')continue;
          const k=String(key);
          // A key with a bar in it is the mark of a file.  Anything else is
          // from an older build, where the key was the number of the song.
          if(k.indexOf('|')>=0)byMark.set(k,value);
          if(value.id!=null)byId.set(String(value.id),value);
          if(k.indexOf('|')<0)byId.set(k,value);
        }
      }
    }catch(e){}
    _cacheIndex={byId,byMark};
    return _cacheIndex;
  }
  /**
   * Forgets the store that was read, so that the next read sees what is
   * really there.
   */
  function forgetCacheIndex(){
    _cacheIndex=null;
    try{if(typeof window.refreshAnalysisStore==='function')window.refreshAnalysisStore()}catch(e){}
  }
  /**
   * What was measured about a song before.
   */
  function cachedFor(track){
    if(!track) return null;
    // A song that knows its size and the time it was last changed is looked
    // for by its mark alone.  The number of a song is not enough: a song
    // whose file has been replaced keeps its number and changes its file,
    // and it has to be measured again.
    const marked=!!(track.size!=null&&track.size!==''&&track.modified!=null&&track.modified!=='');
    try{
      if(typeof window.analysisFor==='function'){
        const hit=window.analysisFor(track);
        if(hit) return hit;
        if(marked) return null;
      }
    }catch(e){}
    const index=cacheIndex();
    const mark=fingerprintOf(track);
    if(mark&&index.byMark.has(mark)) return index.byMark.get(mark);
    if(marked) return null;
    if(index.byId.has(String(track.id))) return index.byId.get(String(track.id));
    return null;
  }
  function applyCache(track){
    if(!track) return track;
    if(isAnalyzed(track)) return track;
    const hit=cachedFor(track);
    if(!hit||typeof hit!=='object') return track;
    const merged={...track};
    let changed=false;
    for(const k of ANALYSIS_FIELDS){
      if(hit[k]!==undefined){merged[k]=hit[k];changed=true}
    }
    if(!changed) return track;
    merged.analyzing=false;
    merged.state='analyzed';
    return merged;
  }

  /**
   * The songs that could not be measured, and why.
   *
   * <p>Kept between sessions so that the app does not try the same song
   * over and over.  A song whose file has been replaced is tried again,
   * because the reason it failed may be gone.
   */
  function readFailures(){
    try{const raw=localStorage.getItem(LS_FAILURES);return raw?JSON.parse(raw)||{}:{}}catch(e){return {}}
  }
  function fileSignature(track){
    return fingerprintOf(track);
  }
  /**
   * Whether a song that failed before should be tried again.
   *
   * <p>A failure that was caused by the file being half-written is tried
   * again the next time the app is opened.  A failure that was caused by the
   * file not being readable is left alone until the file changes, because
   * trying it again would cost the person the same work for the same
   * result.
   */
  function mayRetry(track){
    const rec=_failed[String(track&&track.id)];
    if(!rec) return true;
    if(rec.signature!==fileSignature(track)) return true;
    return rec.transient===true;
  }
  function noteFailure(track,msg){
    const transient=/half-written|Incomplete local audio read|no cachePath|could not be read|bridge|timed out|incomplete/i.test(msg);
    _failed[String(track&&track.id)]={reason:msg,at:Date.now(),signature:fileSignature(track),transient};
    try{
      const all=readFailures();
      all[String(track&&track.id)]=_failed[String(track&&track.id)];
      localStorage.setItem(LS_FAILURES,JSON.stringify(all));
    }catch(e){}
  }

  function emit(){
    const detail={state:_state, current:_current, pending:_queue.length, total:_total, completed:_completed,
                  errors:_errors.slice(-3), scope:_scope, librarySize:_librarySize};
    try{ window.dispatchEvent(new CustomEvent('mixmind:decode',{detail})); }catch(e){}
  }

  /**
   * The queue, in the order the songs are in it.
   *
   * <p>Only the songs from the one that is playing onwards are of interest.
   * The songs that have already been played are behind the person.
   */
  function queueTracks(){
    try{
      const list=(typeof _queueTracks!=='undefined'&&Array.isArray(_queueTracks))?_queueTracks:null;
      return (list&&list.length)?list:null;
    }catch(e){return null}
  }
  function currentIndex(){
    try{
      const idx=(typeof _currentIndex!=='undefined')?Number(_currentIndex):0;
      return (Number.isFinite(idx)&&idx>=0)?idx:0;
    }catch(e){return 0}
  }

  /**
   * The ids of the songs that are in the queue and still to come.
   *
   * <p>Only the ones that are about to be heard are listed.  The queue holds
   * every song in the library, and measuring all of them is what made the
   * app feel slow.
   */
  function queueIds(){
    const ids=[];
    const list=queueTracks();
    if(!list) return ids;
    const idx=currentIndex();
    const end=Math.min(list.length, idx+QUEUE_WINDOW);
    for(let i=idx;i<end;i++){
      const id=list[i]&&list[i].id;
      if(id!=null)ids.push(String(id));
    }
    return ids;
  }

  function buildPriority(){
    const store=getStore();
    const all=store.getAll().filter(t=>!isAnalyzed(t) && !t.isVideo && !folderIsOff(t) && mayRetry(t) && !_attempted.has(String(t.id)));
    if(!all.length) return [];
    const byId=new Map();
    all.forEach(t=>byId.set(String(t.id),t));

    if(scopeIsLibrary()){
      // The whole library, newest first, so the songs that were just added
      // are measured first.
      const ordered=all.slice().sort((a,b)=>Number(b.dateAdded||0)-Number(a.dateAdded||0));
      return ordered.map(t=>String(t.id));
    }

    // The queue only: the song that is playing, then the ones behind it.
    const qIds=queueIds();
    const wanted=new Set(qIds);
    const out=[];
    for(const id of qIds){
      if(wanted.has(id)&&byId.has(id)){ out.push(id); wanted.delete(id); }
    }
    return out;
  }

  function publishAnalysis(track){
    const patch={};
    for(const k of ANALYSIS_FIELDS){if(track[k]!==undefined)patch[k]=track[k]}
    const apply=list=>{if(!Array.isArray(list))return;const hit=list.find(t=>String(t.id)===String(track.id));if(hit)Object.assign(hit,patch)};
    apply(window._libTracks);apply(window._visibleLibraryTracks);
    try{if(typeof _queueTracks!=='undefined')apply(_queueTracks)}catch(_){}
    // The measurement is kept against the mark of the file, in the app's own
    // store and in the phone's store, so that it is still there the next
    // time the app is opened.
    try{
      if(typeof window.saveAnalysisResult==='function'){
        window.saveAnalysisResult(track,patch);
      }else{
        const all=cacheIndex();
        const mark=fingerprintOf(track)||String(track.id);
        const value=Object.assign({},patch,{id:String(track.id)});
        let raw={};
        try{const parsed=JSON.parse(localStorage.getItem(LS_CACHE)||'{}');if(parsed&&typeof parsed==='object')raw=parsed}catch(e){}
        raw[mark]=value;
        localStorage.setItem(LS_CACHE,JSON.stringify(raw));
        forgetCacheIndex();
      }
    }catch(e){}
    try{if(typeof updateTransitionPill==='function')updateTransitionPill()}catch(_){}
  }

  // ------------------------------------------------------------------
  // The measuring
  // ------------------------------------------------------------------

  /**
   * The worker that does the measuring.
   *
   * <p>There is one, and it is made once.  If it cannot be made, the
   * measuring is done on the screen's own thread, which is slower for the
   * person but still works.
   */
  let _worker=null,_workerBroken=false,_jobSeq=0;
  function getWorker(){
    if(_workerBroken) return null;
    if(_worker) return _worker;
    try{
      if(typeof Worker!=='function'){_workerBroken=true;return null}
      _worker=new Worker('mixmind-analysis-worker.js');
      _worker.onerror=()=>{_workerBroken=true;_worker=null};
    }catch(e){_workerBroken=true;_worker=null}
    return _worker;
  }

  /**
   * Reads the sound of a song.
   *
   * <p>The sound is read from the place the phone already has it, as bytes.
   * The old way made the phone copy the whole song into its own cache, read
   * it all into a string of base64, and then turn that string back into
   * bytes: three copies of every song, and the screen was held still for
   * each one.  When the phone will not give the sound this way, the old
   * way is still used, so the measuring still happens.
   */
  async function readSongBytes(track){
    const bridge=window.AndroidBridge;
    if(bridge&&typeof bridge.getAudioStreamUrl==='function'){
      try{
        const url=bridge.getAudioStreamUrl(String(track.id));
        if(url){
          const response=await fetch(url,{cache:'no-store'});
          if(response&&response.ok){
            const buffer=await response.arrayBuffer();
            if(buffer&&buffer.byteLength) return buffer;
          }
        }
      }catch(e){}
    }
    if(bridge&&typeof bridge.openFile==='function'&&typeof bridge.readFile==='function'){
      const openRaw=bridge.openFile(track.contentUri,track.title||'track');
      let open;try{open=JSON.parse(openRaw)}catch(e){open={error:openRaw}}
      if(open.error)throw new Error(open.error);
      const cachePath=open.cachePath;
      if(!cachePath)throw new Error('no cachePath');
      const sourceSize=Number(open.size)||0;
      if(!sourceSize||sourceSize>30*1024*1024)throw new Error('File exceeds the 30 MiB local-analysis limit; playback remains available, analysis was not truncated.');
      const readRaw=bridge.readFile(cachePath,0,sourceSize);
      let read;try{read=JSON.parse(readRaw)}catch(e){read={}}
      if(read.error)throw new Error(read.error);
      if(!read.base64)throw new Error('empty audio data');
      const bytes=await unbase64InWorker(read.base64);
      if(bytes.length!==sourceSize)throw new Error('Incomplete local audio read; analysis not run on a truncated file.');
      return bytes;
    }
    throw new Error('the phone cannot give the sound of this song');
  }

  /**
   * The text the phone sent, turned into the bytes of the song.
   *
   * <p>Only used when the phone will not give the sound in any other way.
   *
   * <p>The turning happens on the worker.  The text of a whole song is
   * millions of characters, and doing that work on the screen's own
   * thread stopped the app for a moment every time a song was measured.
   */
  function base64ToBytes(text){
    const bin=atob(text);
    const n=bin.length;
    const out=new Uint8Array(n);
    for(let i=0;i<n;i++)out[i]=bin.charCodeAt(i);
    return out;
  }

  /**
   * The text the phone sent, turned into bytes on the worker.
   *
   * <p>The worker is asked first, and the screen's own thread is used
   * only when there is no worker to ask.
   *
   * @param text the sound of the song, as base64
   * @return the sound, as bytes
   */
  function unbase64InWorker(text){
    const worker=getWorker();
    if(!worker)return Promise.resolve(base64ToBytes(text).buffer);
    const job=++_jobSeq;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{cleanup();reject(new Error('the sound could not be turned into bytes in time'))},WORKER_TIMEOUT_MS);
      const onMessage=(event)=>{
        const data=event&&event.data;
        if(!data||data.job!==job)return;
        if(data.type==='unbase64ed'){cleanup();resolve(data.bytes);return}
        if(data.type==='failed'){cleanup();reject(new Error(data.error||'the sound could not be turned into bytes'));return}
      };
      const cleanup=()=>{clearTimeout(timer);try{worker.removeEventListener('message',onMessage)}catch(e){}};
      worker.addEventListener('message',onMessage);
      try{
        worker.postMessage({type:'unbase64',job:job,text:text});
      }catch(e){cleanup();reject(e)}
    });
  }

  /**
   * The sound of the song, as the engine's own shape.
   */
  function makeBuffer(samples,sampleRate,length,duration){
    return {
      numberOfChannels:1,
      length:length,
      sampleRate:sampleRate,
      duration:duration,
      getChannelData:function(){return samples}
    };
  }

  /**
   * Measures a song on the worker.
   *
   * <p>The sound is handed over and not copied: the worker gets the very
   * same memory, so handing a song over costs nothing.
   *
   * <p>Memory that is handed over cannot be given back, so this is a one
   * way road.  If the worker cannot do the work after the sound has gone
   * there, the sound is read from the phone again and measured on the
   * screen's own thread instead.
   */
  function analyzeInWorker(buffer){
    const worker=getWorker();
    if(!worker) return Promise.reject(new Error('no worker'));
    const source=buffer.getChannelData(0);
    const job=++_jobSeq;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{cleanup();reject(new Error('the measuring took too long'))},WORKER_TIMEOUT_MS);
      const onMessage=(event)=>{
        const data=event&&event.data;
        if(!data||data.job!==job)return;
        cleanup();
        if(data.type==='done')resolve(data.result);
        else reject(new Error(data.error||'the measuring failed'));
      };
      const cleanup=()=>{clearTimeout(timer);try{worker.removeEventListener('message',onMessage)}catch(e){}};
      worker.addEventListener('message',onMessage);
      try{
        worker.postMessage({type:'analyze',job:job,samples:source,sampleRate:buffer.sampleRate,
                           length:buffer.length,duration:buffer.duration},[source.buffer]);
      }catch(e){cleanup();reject(e)}
    });
  }

  /**
   * Measures a song on the screen's own thread.
   *
   * <p>Used when the worker cannot be made, or when it fails.  The screen
   * is given a turn between the parts of the work, so the app stays usable
   * while a song is being measured.
   */
  async function analyzeOnScreen(buffer){
    if(!window.FileEngine)throw new Error('Audio analysis could not decode this local file; no synthetic BPM/key was assigned.');
    const bg=FileEngine.detectBeatGrid(buffer);
    await yieldToUI();
    const kd=FileEngine.detectKeyDetailedAsync?await FileEngine.detectKeyDetailedAsync(buffer)
                :(FileEngine.detectKeyDetailed?FileEngine.detectKeyDetailed(buffer):null);
    await yieldToUI();
    const energyCurve=FileEngine.detectEnergyCurve?FileEngine.detectEnergyCurve(buffer,2):null;
    await yieldToUI();
    const energy=energyCurve&&FileEngine.energyScoreFromCurve?FileEngine.energyScoreFromCurve(energyCurve):null;
    const sections=FileEngine.detectSections?FileEngine.detectSections(buffer,bg?.bpm,bg,energyCurve):null;
    await yieldToUI();
    const texture=FileEngine.detectVocalDensityCurve?FileEngine.detectVocalDensityCurve(buffer,2):null;
    await yieldToUI();
    return {bpm:bg?.bpm||null,key:kd?.key||null,energy:energy||null,
            beatGrid:bg||null,sections:sections||null,
            vocalRisk:(texture?.summary||{}).vocalRisk,
            introVocalRisk:(texture?.summary||{}).introVocalRisk,
            outroVocalRisk:(texture?.summary||{}).outroVocalRisk,
            vocalCurve:texture?.curve||null};
  }

  /**
   * The sound of a song, read from the phone a second time.
   *
   * <p>Used only when the measuring was handed to the worker and the
   * worker took the sound with it and then could not do the work.  The
   * sound is read again, so the measuring can still be done on the
   * screen's own thread.
   */
  async function reloadSong(track,ctx){
    const again=await readSongBytes(track);
    const buf=await ctx.decodeAudioData(again);
    return makeBuffer(buf.getChannelData(0),buf.sampleRate,buf.length,buf.duration);
  }

  /**
   * Measures a song, and says what came out of it.
   *
   * @param buffer the sound of the song
   * @param reload reads the sound again, when it is needed
   */
  async function measure(buffer,reload){
    let result=null;
    try{
      result=await analyzeInWorker(buffer);
    }catch(e){
      // The worker may have taken the sound with it.  If it did, the
      // sound is read from the phone again; if it did not, the sound is
      // still here and is used as it is.
      let fallback=buffer;
      const samples=buffer.getChannelData(0);
      if(!samples||samples.length===0){
        if(!reload)throw e;
        fallback=await reload();
      }
      try{result=await analyzeOnScreen(fallback)}catch(e2){throw e2}
    }
    const bpmConfidence=Number(result.beatGrid&&result.beatGrid.confidence)||0.2;
    const keyConfidence=Number(result.analysisConfidence&&result.analysisConfidence.key)||0.2;
    const sectionConfidence=Number(result.sections&&result.sections.confidence)||0.2;
    const overallConf=(bpmConfidence+keyConfidence+sectionConfidence)/3;
    return {
      bpm:result.bpm||null,
      key:result.key||null,
      energy:result.energy||null,
      overallConf,
      analysisConfidence:{overall:overallConf,bpm:bpmConfidence,key:keyConfidence,sections:sectionConfidence},
      beatGrid:result.beatGrid||null,
      sections:result.sections||null,
      vocalRisk:result.vocalRisk,
      introVocalRisk:result.introVocalRisk,
      outroVocalRisk:result.outroVocalRisk,
      vocalCurve:result.vocalCurve||null,
      analysisSource:'MixMind local DSP · full file',
      analysisComplete:true
    };
  }

  async function decodeOne(id){
    const store=getStore(); let track=store.getById(id);
    if(!track) return {ok:false, reason:'not found'};
    if(isAnalyzed(track)) return {ok:true, skipped:true};
    // mark analyzing
    track={...track, state:'analyzing', analyzing:true};
    store.upsertTrack(track); emit();
    const t0=Date.now();
    try{
      let bytes=null;
      if(isAndroid()){
        bytes=await readSongBytes(track);
      } else {
        // web/demo: no native decode, heuristic synthesis
        await new Promise(r=>setTimeout(r, 60)); // simulate decode
      }
      // The screen is given a turn between the parts of the work, so the
      // app stays usable while a song is being measured.
      await yieldToUI();
      // Use MixMind's bundled analysis engine only. Never turn a title-based guess
      // into a fake BPM/key or present it as completed analysis.
      if(!bytes||!window.FileEngine)throw new Error('Audio analysis could not decode this local file; no synthetic BPM/key was assigned.');
      const ctx=getAudioCtx();
      const buf=await ctx.decodeAudioData(bytes);
      const measured=await measure(makeBuffer(buf.getChannelData(0),
                                             buf.sampleRate,buf.length,buf.duration),
                                  ()=>reloadSong(track,ctx));
      track={...track,...measured,state:'analyzed',analyzed:true,analyzing:false,
        analyzedAt:Date.now(),analyzedMs:Date.now()-t0};
      store.upsertTrack(track);publishAnalysis(track); emit();
      return {ok:true,id,analysisConfidence:measured.overallConf};
    }catch(e){
      const msg=String(e.message||e).slice(0,200);
      track={...track,state:'discovered',analyzing:false,lastError:msg};
      store.upsertTrack(track);
      noteFailure(track,msg);
      _errors.push({id, reason:msg}); if(_errors.length>20) _errors.shift();
      emit(); return {ok:false, reason:msg};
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
    _attempted.add(String(id));
    await decodeOne(id); _completed++;
    await yieldToUI();
    if(_queue.length) runNext();
    else { const more=buildPriority(); if(more.length){ _queue=more; _total+=more.length; runNext(); } else { _state='idle'; _current=null; emit(); } }
  }
  function start(tracks){
    if(tracks && Array.isArray(tracks)){
      const store=getStore(); tracks.forEach(t=> store.upsertTrack(applyCache(t)));
      _librarySize=tracks.length;
    }
    if(_state==='running') return;
    if(localStorage.getItem(LS_PAUSED)==='1'){ _state='paused'; emit(); return;}
    _scope=scopeIsLibrary()?'library':'queue';
    _queue=buildPriority(); if(!_queue.length){ _state='idle'; emit(); return;}
    _total=_queue.length; _completed=0; _errors=[]; _state='running'; emit(); runNext();
  }
  /**
   * Looks at the queue again.
   *
   * <p>Called when the queue has changed, so that a song the person has just
   * queued is measured without waiting for the rest of the library.
   */
  function refresh(){
    if(_state==='paused'){ emit(); return; }
    if(_state==='running'){
      const next=buildPriority();
      const already=new Set(_queue);
      for(const id of next) if(!already.has(id)) _queue.push(id);
      _total=_completed+_queue.length;
      emit(); return;
    }
    start();
  }
  function pause(){ try{localStorage.setItem(LS_PAUSED,'1')}catch(e){} _state='paused'; emit();}
  function resume(){ try{localStorage.setItem(LS_PAUSED,'0')}catch(e){} if(_state==='paused'){ _state='idle'; emit(); start();}}
  /**
   * Forgets the songs that could not be measured, so that they are tried
   * again.
   *
   * <p>Used when the file behind a song has been replaced, or when the
   * reason it failed has gone.
   */
  function forgetFailures(){
    _failed={};
    _attempted=new Set();
    try{localStorage.removeItem(LS_FAILURES)}catch(e){}
    emit();
  }
  function seedFromTracks(tracks){
    // The store of measurements is read again, because the library may have
    // been read since the last time.
    forgetCacheIndex();
    const s=getStore();
    s.tracks=(tracks||[]).map(applyCache);
    _librarySize=(tracks||[]).length;
    _failed=readFailures();
    emit();
  }
  window.MixMindDecodeQueue={start, pause,resume, refresh, forgetFailures, getStore, seedFromTracks, isAnalyzed, buildPriority,
    getScope, setScope, scopeIsLibrary, applyCache, queueIds, QUEUE_WINDOW, mayRetry,
    fingerprintOf, cachedFor, readSongBytes, measure, forgetCacheIndex,
    getState:()=>({state:_state, pending:_queue.length, total:_total, completed:_completed,
                   errors:_errors.slice(-3), current:_current, scope:_scope, librarySize:_librarySize})};
})();
