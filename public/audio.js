// Play the local bank's sound targets and music loops. Pending loads participate in stop actions.
const RecruitAudio = (() => {
  const effects = new Set(), samples = new Map(), songs = new Map();
  let context, bgmEnabled = false, sfxEnabled = false, song = null, track = 0, stateTimer;

  function buffer(url, cache, limit) {
    let pending = cache.get(url);
    if (pending) cache.delete(url);
    else pending = fetch(url).then(async response => {
      if (!response.ok) throw Error(response.status);
      return context.decodeAudioData(await response.arrayBuffer());
    }).catch(error => {
      if (cache.get(url) === pending) cache.delete(url);
      throw error;
    });
    cache.set(url,pending);
    if (cache.size > limit) cache.delete(cache.keys().next().value);
    return pending;
  }

  function release(p) {
    if (!p.live) return;
    p.live = false;
    clearInterval(p.timer);
    if (p.source) {
      p.source.onended = null;
      p.source.stop();
      p.source.disconnect();
      p.gain.disconnect();
    }
    if (p.audio) {
      p.audio.onended = p.audio.onerror = null;
      p.audio.pause();
      p.audio.removeAttribute('src');
      p.audio.load();
    }
    effects.delete(p);
    if (song === p) song = null;
  }

  // Approximate the bank's Exp1 and reciprocal-sine transitions in amplitude.
  function fadeLevel(curve, t) {
    if (curve === 6) return (1-t)**2;
    if (curve === 7) return 1-Math.sin(t*Math.PI/2);
    return 1-t;
  }

  function stop(p, ms=0, curve=4) {
    if (!ms || (!p.source && !p.audio)) return release(p);
    if (p.fading) return;
    p.fading = true;
    if (p.source) {
      const now = context.currentTime, level = p.gain.gain.value;
      const envelope = Float32Array.from({length:33}, (_,i) => level*fadeLevel(curve,i/32));
      p.gain.gain.setValueCurveAtTime(envelope,now,ms/1000);
      p.source.stop(now+ms/1000);
    } else {
      const start = performance.now();
      p.timer = setInterval(() => {
        const t = Math.min(1,(performance.now()-start)/ms);
        p.audio.volume = p.level*fadeLevel(curve,t);
        if (t === 1) release(p);
      },16);
    }
  }

  function stream(p) {
    const audio = p.audio = new Audio(p.url);
    audio.volume = Math.min(1,p.level);
    audio.preservesPitch = false;
    audio.playbackRate = p.rate;
    audio.onerror = () => release(p);
    audio.onended = () => {
      if (!p.loop) return release(p);
      audio.currentTime = p.loop.loopStart;
      audio.play().catch(() => release(p));
    };
    audio.play().catch(() => release(p));
  }

  async function startAll(players) {
    const decoded = await Promise.all(players.map(async p => {
      if (!context) return null;
      try {
        return await buffer(p.url,p.loop ? songs : samples,p.loop ? 4 : 48);
      } catch {
        return null;
      }
    }));
    const when = context?.currentTime || 0;
    for (const [i,p] of players.entries()) {
      if (!p.live) continue;
      if (!decoded[i]) {
        stream(p);
        continue;
      }
      const source = p.source = context.createBufferSource();
      const gain = p.gain = context.createGain();
      gain.gain.value = p.level;
      source.buffer = decoded[i];
      source.playbackRate.value = p.rate;
      if (p.loop) {
        source.loop = true;
        source.loopStart = p.loop.loopStart;
        source.loopEnd = p.loop.loopEnd;
      }
      source.connect(gain).connect(context.destination);
      source.onended = () => release(p);
      source.start(when);
    }
  }

  function syncMusic() {
    const index = track;
    if (!bgmEnabled || song?.index === index) return;
    if (song) release(song);
    const loop = RECRUIT_SFX.music[index];
    song = {index,loop,url:'assets/media/music'+index+'.m4a',level:loop.gain,rate:1,live:true};
    startAll([song]);
  }

  function music(index) {
    clearTimeout(stateTimer);
    track = index;
    syncMusic();
  }

  function random([lo,hi]) {
    return lo === hi ? lo : lo+Math.random()*(hi-lo);
  }

  function post(name) {
    const players = [];
    for (const action of RECRUIT_SFX.events[name] || []) {
      if ('music' in action) {
        clearTimeout(stateTimer);
        if (action.delay) stateTimer = setTimeout(() => music(action.music), action.delay);
        else music(action.music);
      } else if (action.stop) {
        for (const p of effects) {
          if (p.id === action.stop || p.group === action.stop) stop(p, action.fade, action.curve);
        }
      } else if (sfxEnabled && action.play) {
        const data = RECRUIT_SFX.sounds[action.play];
        const p = {id:action.play,group:data.group,url:'assets/sfx/'+data.file+'.m4a',
                   level:10**(random(data.volume)/20),rate:2**(random(data.pitch)/1200),live:true};
        effects.add(p);
        players.push(p);
      }
    }
    if (players.length) startAll(players);
  }

  function clearEffects() {
    for (const p of effects) release(p);
  }

  function activate(value) {
    const nextBgm = typeof value === 'object' && value !== null ? Boolean(value.bgm) : Boolean(value);
    const nextSfx = typeof value === 'object' && value !== null ? Boolean(value.sfx) : Boolean(value);
    bgmEnabled = nextBgm;
    sfxEnabled = nextSfx;
    if (bgmEnabled || sfxEnabled) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!context && AudioCtx) context = new AudioCtx();
      if (context?.state === 'suspended') context.resume().catch(() => {});
    }
    if (bgmEnabled) syncMusic();
    else if (song) release(song);
    if (!sfxEnabled) clearEffects();
  }

  return {activate,post,music,clearEffects};
})();
