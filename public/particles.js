// Project the recruitment prefab's billboard emitters into UI coordinates.
const RecruitParticles = (() => {
  const layers = new Set(), images = new Map();
  let request = 0;

  function sample([lo, hi]) {
    return lo + Math.random() * (hi - lo);
  }

  function project([qx, qy, qz, qw], [x, y, z]) {
    const tx = 2 * (qy*z - qz*y), ty = 2 * (qz*x - qx*z), tz = 2 * (qx*y - qy*x);
    return [x + qw*tx + qy*tz - qz*ty, y + qw*ty + qz*tx - qx*tz];
  }

  function spawn(e, birth) {
    const angle = Math.random()*e.arc, cos = Math.cos(angle), sin = Math.sin(angle);
    let pos, direction;
    if (e.shape === 5) {
      pos = e.bounds.map(n => (Math.random()-.5)*n);
      direction = [0, 0, 1];
    } else {
      const inner = 1-e.thickness;
      const radial = Math.sqrt(inner*inner + Math.random()*(1-inner*inner));
      const depth = e.shape === 8 ? Math.random()*e.length : 0;
      const radius = (e.radius + depth*Math.tan(e.angle))*radial;
      pos = [radius*cos, radius*sin, depth];
      const tilt = e.shape === 10 ? Math.PI/2 : Math.atan(radial*Math.tan(e.angle));
      direction = [cos*Math.sin(tilt), sin*Math.sin(tilt), Math.cos(tilt)];
    }
    const speed = sample(e.speed);
    const [x,y] = project(e.orientation, pos);
    const [vx,vy] = project(e.orientation, direction);
    const [dx,dy] = project(e.orientation, e.velocity.map(sample));
    return {
      birth, life:sample(e.life), x, y, vx, vy, dx, dy, speed, limit:e.limit && sample(e.limit),
      size:sample(e.size), spin:sample(e.spin), angular:e.rotation.map(sample),
      tile:Math.floor(Math.random()*e.grid[0]*e.grid[1])
    };
  }

  function interpolate(values, t) {
    const f = Math.min(1,t)*(values.length-1), i = Math.floor(f);
    return values[i] + ((values[i+1] ?? values[i])-values[i])*(f-i);
  }

  function opacity(keys, t) {
    let [start, alpha] = keys[0];
    for (let i = 1; i < keys.length; i++) {
      const [end, next] = keys[i];
      if (t < end) return alpha + (next-alpha)*(t-start)/(end-start);
      start = end;
      alpha = next;
    }
    return alpha;
  }

  function draw(ctx, image, e, p, age, fade = 1) {
    const t = age / p.life;
    const alpha = e.alpha*opacity(e.opacity,t)*fade;
    if (alpha <= .001) return;
    let distance = age*p.speed;
    if (p.limit !== null && p.speed > p.limit && e.damp > 0) {
      const decay = -60*Math.log(1-e.damp);
      distance = age*p.limit + (p.speed-p.limit)*(-Math.expm1(-decay*age))/decay;
    }
    const x = e.origin[0] + (p.x+p.vx*distance+p.dx*age)*e.scale;
    const y = e.origin[1] + (p.y+p.vy*distance+p.dy*age)*e.scale - .5*e.gravity*age*age;
    const sx = interpolate(e.sizeX,t), sy = e.sizeY ? interpolate(e.sizeY,t) : sx;
    const w = p.size*e.scale*sx*Math.cos(p.angular[1]*age);
    const h = p.size*e.scale*sy*Math.cos(p.angular[0]*age)*(e.stretch || 1);
    const sw = image.naturalWidth/e.grid[0], sh = image.naturalHeight/e.grid[1];
    ctx.save();
    ctx.translate(x,-y);
    ctx.rotate(e.stretch ? Math.atan2(p.vx,p.vy) : p.spin+p.angular[2]*age);
    ctx.scale(w,h);
    const sourceX = (p.tile%e.grid[0])*sw, sourceY = Math.floor(p.tile/e.grid[0])*sh;
    function tile(bitmap, weight) {
      if (weight <= 0 || !bitmap.complete || !bitmap.naturalWidth) return;
      ctx.globalAlpha = Math.min(1,alpha)*weight;
      ctx.drawImage(bitmap, sourceX, sourceY, sw, sh, -.5,-.5,1,1);
    }
    if (e.colors) {
      const next = e.colors.findIndex(([time]) => time > t);
      if (next < 1) {
        tile(images.get(e.colors.at(next)[1]), 1);
      } else {
        const [a, first] = e.colors[next-1], [b, second] = e.colors[next];
        const weight = (t-a)/(b-a);
        tile(images.get(first), 1-weight);
        tile(images.get(second), weight);
      }
    } else {
      tile(image, 1);
    }
    ctx.restore();
  }

  function advance(state, time) {
    const {e, particles} = state;
    function emit(at, count) {
      for (let i=particles.length-1; i>=0; i--) {
        if (particles[i].birth+particles[i].life <= at) particles.splice(i,1);
      }
      for (let i=0; i<count && particles.length<e.cap; i++) particles.push(spawn(e,at));
    }
    for (;;) {
      const burst = e.bursts[state.burst];
      const burstTime = burst ? burst[0]+state.cycle*e.duration : Infinity;
      const next = Math.min(burstTime,state.next);
      if (next > time || (!e.loop && next >= e.duration)) break;
      if (next === burstTime) {
        emit(next,burst[1]);
        state.burst++;
        if (e.loop && state.burst === e.bursts.length) {
          state.burst = 0;
          state.cycle++;
        }
      } else {
        emit(next,1);
        state.next += 1/e.rate;
      }
    }
  }

  function stepState(state, elapsed) {
    const {e} = state;
    const time = elapsed-state.start + (e.warm ? e.duration : 0);
    // A suspended tab can return hours later. Only particles from the last lifetime survive.
    if (e.rate && time-state.next > e.duration+e.life[1]+1 && e.loop) {
      state.next = Math.max(state.next,time-e.life[1]);
    }
    if (e.loop && e.bursts.length) {
      state.cycle = Math.max(state.cycle,Math.floor((time-e.life[1])/e.duration));
    }
    advance(state,time);
    return time;
  }

  function paint(layer, now) {
    const {canvas,ctx,states} = layer;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(2,window.devicePixelRatio || 1,2160/Math.max(w,h));
    const width = Math.round(w*dpr), height = Math.round(h*dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.globalCompositeOperation = layer.additive ? "lighter" : "source-over";
    ctx.setTransform(1,0,0,1,0,0);
    ctx.clearRect(0,0,width,height);
    if (layer.lineup) {
      const box = canvas.getBoundingClientRect();
      for (const state of states) {
        if (!state.card.isConnected) continue;
        const elapsed = (now-state.originTime)/1000;
        if (elapsed < state.start || (state.end !== null && elapsed >= state.end)) continue;
        const cardStyle = getComputedStyle(state.card);
        if (cardStyle.visibility === 'hidden') continue;
        const fade = parseFloat(cardStyle.opacity) * parseFloat(getComputedStyle(state.glow).opacity);
        if (fade <= .001) continue;
        const r = state.card.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const time = stepState(state, elapsed);
        if (!state.image.complete || !state.image.naturalWidth) continue;
        const scale = (r.width * dpr) / state.baseWidth;
        ctx.setTransform(scale,0,0,scale,
            (r.left + r.width/2 - box.left)*dpr,
            (r.top + r.height/2 - box.top)*dpr);
        for (const p of state.particles) {
          const age = time-p.birth;
          if (age >= 0 && age < p.life) draw(ctx,state.image,state.e,p,age,fade);
        }
      }
      return;
    }
    const unit = Math.min(window.innerWidth/2160,window.innerHeight/1080)*dpr;
    const [ax, ay, dx, dy] = layer.anchor;
    ctx.setTransform(unit,0,0,unit,width*ax+dx*unit,height*(1-ay)-dy*unit);
    const elapsed = (now-layer.start)/1000;
    for (const state of states) {
      const {e,start,end,image} = state;
      if (elapsed < start || (end !== null && elapsed >= end)) continue;
      const time = stepState(state, elapsed);
      if (!image.complete || !image.naturalWidth) continue;
      for (const p of state.particles) {
        const age = time-p.birth;
        if (age >= 0 && age < p.life) draw(ctx,image,e,p,age);
      }
    }
  }

  function frame(now) {
    for (const layer of layers) {
      if (layer.canvas.isConnected && (!layer.lineup || layer.lineup.isConnected) && now < layer.stopAt) paint(layer,now);
      else {
        layer.canvas.remove();
        layers.delete(layer);
      }
    }
    request = layers.size ? requestAnimationFrame(frame) : 0;
  }

  function loadImage(name) {
    if (images.has(name)) return;
    const image = new Image();
    image.src = 'assets/particles/'+name;
    images.set(name,image);
  }

  function attach(parent, stage, delay=0) {
    const entries = PARTICLE_SCENES.stages[stage];
    if (!entries) return;
    const start = performance.now()+1000*delay;
    let layer;
    for (const [id,offset,end] of entries) {
      const e = PARTICLE_SCENES.emitters[id];
      if (!layer || layer.additive !== e.additive) {
        const canvas = document.createElement('canvas');
        canvas.className = 'recruit-particles';
        canvas.dataset.stage = stage;
        canvas.setAttribute('aria-hidden','true');
        if (e.additive) canvas.style.mixBlendMode = 'plus-lighter';
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        parent.append(canvas);
        const anchor = PARTICLE_SCENES.anchors[stage] || [.5,.5,0,0];
        layer = {canvas,ctx,start,anchor,stopAt:start,additive:e.additive,states:[]};
        layers.add(layer);
      }
      const lastEmission = e.rate ? e.duration : (e.bursts.at(-1)?.[0] ?? 0);
      const lifetime = e.loop ? Infinity : lastEmission + Math.max(...e.life);
      layer.stopAt = Math.max(layer.stopAt, start + 1000*Math.min(end ?? Infinity, offset+lifetime));
      loadImage(e.texture);
      if (e.colors) for (const [,name] of e.colors) loadImage(name);
      layer.states.push({e,start:offset,end,image:images.get(e.texture),particles:[],
                         next:e.rate ? 0 : Infinity,burst:0,cycle:0});
    }
    if (!request) request = requestAnimationFrame(frame);
  }

  function attachCards(lineup, prefix, baseWidth) {
    const glows = lineup.querySelectorAll('.preview-glow[data-tier],.result-glow[data-tier]');
    const now = performance.now();
    const byMode = new Map();
    const ensureLayer = (additive, stage) => {
      let layer = byMode.get(additive);
      if (layer) return layer;
      const canvas = document.createElement('canvas');
      canvas.className = 'recruit-particles card-particles';
      canvas.dataset.stage = stage;
      canvas.setAttribute('aria-hidden','true');
      if (additive) canvas.style.mixBlendMode = 'plus-lighter';
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      layer = {canvas,ctx,lineup,stopAt:now,additive,states:[]};
      byMode.set(additive, layer);
      return layer;
    };
    for (const glow of glows) {
      const stage = prefix + glow.dataset.tier;
      const entries = PARTICLE_SCENES.stages[stage];
      if (!entries) continue;
      const card = glow.parentElement;
      const originTime = now + 1000 * (parseFloat(glow.dataset.delay) || 0);
      for (const [id, offset, end] of entries) {
        const e = PARTICLE_SCENES.emitters[id];
        const layer = ensureLayer(e.additive, stage);
        if (!layer) return;
        const lastEmission = e.rate ? e.duration : (e.bursts.at(-1)?.[0] ?? 0);
        const lifetime = e.loop ? Infinity : lastEmission + Math.max(...e.life);
        layer.stopAt = Math.max(layer.stopAt, originTime + 1000*Math.min(end ?? Infinity, offset+lifetime));
        loadImage(e.texture);
        if (e.colors) for (const [,name] of e.colors) loadImage(name);
        layer.states.push({e,start:offset,end,originTime,card,glow,baseWidth,
                           image:images.get(e.texture),particles:[],
                           next:e.rate ? 0 : Infinity,burst:0,cycle:0});
      }
    }
    for (const additive of [false, true]) {
      const layer = byMode.get(additive);
      if (!layer) continue;
      lineup.before(layer.canvas);
      layers.add(layer);
    }
    if (byMode.size && !request) request = requestAnimationFrame(frame);
  }

  function jump(lineup) {
    const now = performance.now();
    for (const layer of layers) {
      if (layer.lineup !== lineup) continue;
      for (const state of layer.states) {
        if (state.originTime > now) state.originTime = now;
      }
    }
  }

  function clear() {
    cancelAnimationFrame(request);
    request = 0;
    for (const {canvas} of layers) canvas.remove();
    layers.clear();
  }
  return {attach,attachCards,jump,clear};
})();
