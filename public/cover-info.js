// DOM projection keeps each displayed card reachable by keyboard and touch.
const CoverInfo = (() => {
  const byIcon = new Map(Object.entries(RECRUIT.items).map(([id, item]) => [item.icon, Number(id)]));
  const units = value => "calc(" + value + " * var(--unit))";
  const anchored = (fraction, offset) => "calc(" + fraction*100 + "% + " + offset + " * var(--unit))";
  let frame;
  let clockTimer;
  let rewardNodes;

  function rect(node, spec) {
    const [w,h] = spec.size, [px,py] = spec.pivot;
    Object.assign(node.style, {
      left: anchored(spec.lo[0], spec.pos[0] - px*w),
      bottom: anchored(spec.lo[1], spec.pos[1] - py*h),
      width: anchored(spec.hi[0] - spec.lo[0], w),
      height: anchored(spec.hi[1] - spec.lo[1], h),
      transformOrigin: px*100 + "% " + (1-py)*100 + "%",
      rotate: spec.angle + "deg", scale: spec.scale.join(" ")
    });
  }

  function addSprite(container, src, spec) {
    if (!spec.border) {
      const img = image(src);
      container.append(img);
      return img;
    }
    const tile = element("span", undefined, "sliced");
    const [left,bottom,right,top] = spec.border;
    const sides = [top,right,bottom,left];
    tile.style.borderImageSource = 'url("' + src + '")';
    tile.style.borderImageSlice = sides.join(" ") + " fill";
    tile.style.borderImageWidth = sides.map(n => units(n / spec.ppu)).join(" ");
    container.append(tile);
    return tile;
  }

  function intro(scene, entries) {
    const [,channels] = scene.intro;
    if (!channels.length) return;
    const end = Math.max(...channels.map(([, , keys]) => keys.at(-1)[0]));
    const start = performance.now();
    function draw(now) {
      const time = matchMedia("(prefers-reduced-motion: reduce)").matches ? end : (now-start)/1000;
      for (const [i,prop,keys] of channels) {
        const {node, graphic, spec} = entries[i];
        const v = CoverMotion.valueAt(keys, time);
        switch (prop) {
          case "x": node.style.setProperty("--dx", units(v-spec.pos[0])); break;
          case "y": node.style.setProperty("--dy", units(spec.pos[1]-v)); break;
          case "sx": node.style.setProperty("--sx", v); break;
          case "sy": node.style.setProperty("--sy", v); break;
          case "alpha": if (graphic) graphic.style.opacity = v; break;
          case "opacity": case "textAlpha": node.style.opacity = v; break;
        }
      }
      if (time < end) frame = requestAnimationFrame(draw);
    }
    draw(start);
  }

  function layout(node, spec, parent) {
    rect(node, spec);
    if (spec.fitWidth && (spec.padding || spec.nativeWidth || spec.text)) {
      // ContentSizeFitter resizes about the pivot; the anchor stays at the same point.
      const px = spec.pivot[0];
      node.style.left = anchored(spec.lo[0], spec.pos[0]);
      node.style.setProperty("--fit-shift", -100*px + "%");
      node.style.width = spec.padding || spec.text ? "max-content" : units(spec.nativeWidth);
      node.style.minWidth = units(Math.max(0,spec.minWidth || 0));
    }
    if (spec.padding) {
      const [left,right,top,bottom] = spec.padding;
      Object.assign(node.style, {
        display:"flex", padding:[top,right,bottom,left].map(n => units(Math.max(n,0))).join(" "),
        alignItems:["flex-start","center","flex-end"][Math.floor(spec.alignment / 3)],
        gap:units(Math.max(0,spec.spacing))
      });
    }
    if (!parent?.spec.padding || spec.ignoreLayout) return;
    const width = spec.size[0] || spec.nativeWidth || 0;
    const height = Math.max(spec.size[1], spec.minHeight || 0);
    Object.assign(node.style, {
      position:"relative", inset:"auto", flex:"none", width:spec.text ? "max-content" : units(width),
      minWidth:units(Math.max(0,spec.minWidth || 0)), height:height ? units(height) : "100%"
    });
    if (!node.hidden && parent.spec.spacing < 0 && parent.layoutChildren)
      node.style.marginLeft = units(parent.spec.spacing);
    if (!node.hidden) parent.layoutChildren = (parent.layoutChildren || 0) + 1;
  }

  function updateProgress(pool, progress) {
    if (!rewardNodes) return;
    const group = rewardNodes;
    if (group.imgActProgress) {
      const rewards = Recruitment.milestones(pool);
      const max = rewards.at(-1).Num, current = Math.min(max, progress.total);
      group.txtActValue.textContent = current + "/" + max;
      // SetCover maps each interval to its authored marker along the vertical track.
      const marks = [.18,.66,1], index = rewards.findIndex(r => current <= r.Num);
      const fill = current / rewards[index].Num * marks[index];
      group.imgActProgress.style.clipPath = "inset(" + (1-fill)*100 + "% 0 0)";
      rewards.forEach((r, i) => {
        const n = i + 1, claimed = Boolean(progress.claimed[r.Num]);
        const ready = !claimed && progress.total >= r.Num;
        group["goComplete"+n].hidden = !claimed;
        group["redDot"+n].hidden = !ready;
        group["txtNum"+n].textContent = r.Num;
        const status = claimed ? "已领取" : ready ? "点击领取" : "查看奖励";
        group["btnBubble"+n].setAttribute("aria-label", r.Num + "抽 · " + catalog.items[r.Tid].name + " · " + status);
      });
      return;
    }
    const gift = JSON.parse(catalog.storage[pool.StorageId].GiveItems)["602"];
    const first = !progress.tenBonus;
    const format = first ? catalog.coverText.GachaCover_FirstTenTip : catalog.coverText.GachaCover_OneRewardTip;
    group.TMPFirstTenTip.replaceChildren(rich(format, [first ? gift*10*pool.FirstTenShow : gift, pool.FirstTenShow]));
  }

  function showPeriod(node, pool) {
    const labels = catalog.coverText, start = Date.parse(pool.StartTime), end = Date.parse(pool.EndTime);
    const dates = [pool.StartTime, pool.EndTime].map(t => t.slice(0,10).replaceAll("-",".")).join(" — ");
    node.title = dates;
    function tick() {
      const now = Date.now();
      const remaining = Math.floor((end - now)/1000);
      if (now < start || now >= end) {
        node.textContent = dates;
        if (now < start) clockTimer = setTimeout(tick, Math.min(start-now, 2147483647));
        return;
      }
      let time = labels.Energy_LeftTime_LessThenHour;
      if (remaining >= 3600) {
        const days = remaining >= 86400, unit = days ? 86400 : 3600;
        let major = Math.floor(remaining / unit);
        let minor = Math.floor((remaining % unit) / (days ? 3600 : 60));
        if (!minor) {
          major--;
          minor = days ? 24 : 60;
        }
        time = (days ? labels.Energy_LeftTime_Day : labels.Energy_LeftTime_Hour)
                   .replace("{0}", major).replace("{1}", minor);
      }
      node.replaceChildren(rich(labels.GachaCover_TimeCountDown, [time]));
      clockTimer = setTimeout(tick, Math.min(end-now, (end-now)%60000 + 1));
    }
    tick();
  }

  function select(pool, coverId, featuredIds) {
    cancelAnimationFrame(frame);
    clearTimeout(clockTimer);
    rewardNodes = null;
    const root = $("coverInfo");
    root.replaceChildren();
    const disc = Recruitment.discPool(pool);
    const template = disc ? (pool.GachaType === 9 ? 20162 : 20161) : (pool.GachaType === 8 ? 10162 : 10161);
    const scene = RECRUIT_COVERS[coverId] || (pool.ATypeUpPkg && RECRUIT_COVERS[template]);
    if (!scene) return false;
    const [main, firstSub, secondSub, returning] = featuredIds;
    const slots = disc ? (returning ? [main, returning, firstSub, secondSub] : [firstSub, main, secondSub])
                       : (returning ? [returning, firstSub, secondSub] : [firstSub, secondSub]);
    const entries = [];
    const rewards = Recruitment.milestones(pool);
    if (rewards.length) rewardNodes = {};
    const labels = catalog.coverText;
    const text = {TMPNpcName:catalog.items[main]?.name, TMPFes:labels.Gacha_FesGacha,
                  TMPRateUp:disc ? labels.Gacha_Cover_DiscUpTitle : labels.Gacha_Cover_CharUpTitle,
                  TMPFirstTenTip:"", TMPCountDown:""};
    for (const spec of scene.nodes) {
      const {name} = spec;
      const parent = entries[spec.parent];
      const slot = /^(?:imgOutfit|btnCharIcon)(\d)$/.exec(name);
      const milestone = /^btnBubble(\d)$/.exec(name);
      const card = slot ? (spec.icon ? byIcon.get(spec.icon) : slots[Number(slot[1])-1]) :
                   ["btnUpDiscDetail","btnUpCharDetail"].includes(name) ? main : null;
      let node;
      if (card) {
        node = button("", e => ItemDetails.open(card, e.currentTarget));
        node.setAttribute("aria-label", catalog.items[card].name);
      } else if (milestone) {
        const reward = rewards[Number(milestone[1])-1];
        node = button("", () => {
          const progress = player.pools[pool.Id] || Recruitment.poolState();
          if (progress.total >= reward.Num && !progress.claimed[reward.Num])
            claimCoverReward(pool, reward.Num, node);
          else
            ItemDetails.open(reward.Tid, node);
        });
      } else {
        node = element("div");
      }
      const itemId = card || parent?.itemId || main;
      const item = catalog.items[itemId];
      node.className = "cover-node";
      node.dataset.node = name;
      node.hidden = (name === "imgFes" && ![8,9].includes(pool.GachaType)) ||
                    (name.startsWith("btnStar") && Number(name.slice(7)) > item.star);
      layout(node, spec, parent);
      if (spec.opacity !== undefined) node.style.opacity = spec.opacity;
      let src = spec.sprite && path("cover-sprites", spec.sprite);
      if (slot && disc) src = path("icons", item.icon + "_b");
      if (name === "imgRare") src = path("ui", "rare_character_text_" + item.star);
      if (name === "imgCharRare") src = path("ui", "rare_item_a_" + item.star);
      if (name === "imgBasicCharIcon") src = icon(itemId);
      if (/^icon\d$/.test(name)) src = icon(rewards[Number(name.slice(4))-1].Tid);
      if (["imgElement","imgProperty","iconProprety"].includes(name)) src = path("ui", "icon_common_property_" + item.element);
      const graphic = src && addSprite(node, src, spec);
      if (spec.text) {
        node.classList.add("cover-text");
        node.textContent = text[name] ?? spec.text.value;
        node.style.fontSize = units(spec.text.size);
        node.style.color = spec.text.color;
        node.style.justifyContent = ({1:"start", 2:"center", 4:"end"})[spec.text.align];
        if (name === "TMPCountDown") showPeriod(node, pool);
      }
      (parent?.node || root).append(node);
      entries.push({node, itemId, graphic, spec});
      if (rewardNodes) rewardNodes[name] = node;
    }
    intro(scene, entries);
    return true;
  }
  return {select, updateProgress};
})();
