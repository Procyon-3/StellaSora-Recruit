// Keep the presenting screen (including any open reward dialog) mounted underneath the preview.
const ItemDetails = (() => {
  const dialog = document.getElementById("itemDetail");
  const disc = createDiscViewer();
  let trigger, tip, gallery;
  const units = value => "calc(" + value + " * var(--unit))";

  function close() {
    if (gallery) {
      gallery(false);
      return;
    }
    disc.clear();
    dialog.close();
    dialog.replaceChildren();
    tip = null;
    if (trigger?.isConnected) trigger.focus({preventScroll:true});
    trigger = null;
  }

  function placeTip() {
    if (!tip || !dialog.open) return;
    const r = trigger.getBoundingClientRect(), gap = 8;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    const left = r.left >= w + gap ? r.left - w - gap :
        r.right + gap + w <= dialog.clientWidth ? r.right + gap : r.right - w;
    const side = left + w <= r.left || left >= r.right;
    const top = side ? r.top + r.height/2 - h/3 :
        r.bottom + h + gap <= dialog.clientHeight ? r.bottom + gap : r.top - gap - h;
    tip.style.left = Math.max(gap, Math.min(left, dialog.clientWidth - w - gap)) + "px";
    tip.style.top = Math.max(gap, Math.min(top, dialog.clientHeight - h - gap)) + "px";
  }

  function itemTip(id, item) {
    tip = element("article", undefined, "inventory-tip");
    const heading = element("h2", item.name);
    heading.id = "sampleName";
    const quantity = item.smallIcon ? "∞" : (player.gifts[id] || 0) + (player.owned[id] || 0);
    const count = element("div", "库存：" + quantity, "tip-count");
    const copy = element("div", undefined, "tip-copy");
    for (const [text, cls] of [[item.desc, ""], [item.literary, "item-lore"]]) {
      if (!text) continue;
      const line = element("p", undefined, cls);
      line.append(rich(text.replaceAll("\v", "\n")));
      copy.append(line);
    }
    const dismiss = button("", close, "tip-close");
    dismiss.setAttribute("aria-label", "关闭");
    const itemIcon = image(icon(id));
    itemIcon.className = "tip-icon";
    tip.append(heading, dismiss, itemIcon, count, copy);
    dialog.append(tip);
    placeTip();
    dismiss.focus({preventScroll:true});
  }

  function nameplate(item) {
    const identity = element("section", undefined, "sample-identity");
    const name = element("h2", item.name);
    name.id = "sampleName";
    const grade = image(path("ui", "rare_character_text_" + item.star), item.star + "星");
    grade.className = "sample-grade";
    const tags = element("div", undefined, "sample-tags");
    item.sample.tags.forEach((text, i) => {
      const tag = element("span");
      if (!i) tag.append(image(path("ui", "icon_common_property_" + item.element)));
      tag.append(text);
      tags.append(tag);
    });
    identity.append(grade, name, tags);
    return identity;
  }

  function properties(sample) {
    const box = element("section", undefined, "sample-properties");
    box.append(element("h3", "属性"));
    for (const [label, value] of sample.stats) {
      const row = element("div");
      row.append(element("span", label), element("b", value));
      box.append(row);
    }
    return box;
  }

  function level(sample) {
    const line = element("div", undefined, "sample-level");
    line.append("Lv. ", element("b", sample.level), " / " + (sample.maxLevel || sample.level));
    return line;
  }

  function tabs(labels, change) {
    const nav = element("nav", undefined, "sample-tabs");
    function select(index) {
      [...nav.children].forEach((b, i) => b.setAttribute("aria-pressed", String(i === index)));
      change(index);
    }
    labels.forEach((text, i) => nav.append(button(text, () => select(i))));
    select(0);
    return nav;
  }

  function entry([title, description, condition]) {
    const box = element("section", undefined, "sample-entry");
    const copy = element("p");
    copy.append(rich(description));
    box.append(element("h4", title), copy);
    if (condition) box.append(element("small", "激活条件：" + condition));
    return box;
  }

  function traveler(item) {
    const sample = item.sample, [x,y,w] = TRIAL_POSES[sample.skin];
    const figure = image(path("details", sample.skin));
    figure.className = "trial-figure";
    figure.style.left = "calc(50% + " + units(x) + ")";
    figure.style.top = "calc(50% + " + units(y) + ")";
    figure.style.width = units(w);
    const scene = element("div", undefined, "trial-scene");
    const side = element("section", undefined, "sample-side");
    const content = element("div", undefined, "sample-content");
    const sections = [null, sample.skills, sample.potential, sample.talents];
    const nav = tabs(["详情", "能力", "潜能", "天赋"], i => {
      if (!i) {
        content.replaceChildren(properties(sample), element("p", sample.desc, "trial-description"));
      } else {
        content.replaceChildren(...sections[i].map(entry));
      }
      content.scrollTop = 0;
    });
    [...nav.children].forEach((b, i) => b.prepend(image(path("details", "trial-tab-" + (i+1)))));
    side.append(level(sample), content);
    dialog.append(scene, figure, nameplate(item), side, nav);
  }

  function discSample(id, item) {
    const sample = item.sample;
    const identity = nameplate(item);
    identity.append(properties(sample));
    const side = element("section", undefined, "sample-side");
    const content = element("div", undefined, "sample-content");
    const nav = tabs(["主位效果", "辅位效果"], i => {
      if (!i) {
        content.replaceChildren(element("h3", "主旋律技能"), entry(sample.main));
        if (sample.secondary.length)
          content.append(element("h3", "协奏技能"), ...sample.secondary.map(entry));
      } else {
        content.replaceChildren(element("h3", "进入星塔时，获得以下音符"), ...sample.notes.map(entry));
      }
      content.scrollTop = 0;
    });
    side.append(level(sample), nav, content);
    const surface = button("", () => setGallery(!gallery), "disc-inspect");
    const card = disc.create(item, art(id));
    function setGallery(full) {
      gallery = full ? setGallery : null;
      dialog.classList.toggle("full-art", full);
      identity.hidden = side.hidden = full;
      surface.setAttribute("aria-label", full ? "收起卡面" : "放大卡面");
      surface.setAttribute("aria-expanded", String(full));
    }
    setGallery(false);
    surface.append(card);
    surface.onpointermove = e => disc.move(e.clientX, e.clientY);
    surface.onpointerleave = surface.onpointercancel = disc.recenter;
    surface.onpointerup = e => { if (e.pointerType !== "mouse") disc.recenter(); };
    dialog.append(surface, identity, side);
  }

  async function open(id, anchor) {
    trigger = anchor;
    dialog.className = "resource-sample";
    dialog.showModal();
    const loading = element("div", undefined, "sample-top");
    const cancel = button("", close, "sample-back");
    cancel.setAttribute("aria-label", "返回");
    const status = element("span", "正在加载物品详情…");
    status.setAttribute("role", "status");
    loading.append(cancel, status);
    dialog.replaceChildren(loading);
    cancel.focus({preventScroll:true});
    try {
      const layout = catalog.items[id].character ? loadAsset("trial-poses.js") :
          catalog.conversions[id] ? loadAsset("disc-scenes.js") : null;
      await Promise.all([loadAsset("item-details-data.js"), layout]);
    } catch {
      if (loading.isConnected) {
        close();
        inform("物品详情加载失败，请重新打开。");
      }
      return;
    }
    if (!loading.isConnected) return;
    dialog.replaceChildren();
    const item = {...catalog.items[id], ...RECRUIT_ITEM_DETAILS[id]};
    dialog.className = item.character ? "traveler-sample" : item.sample ? "disc-sample" : "resource-sample";
    if (!item.sample) {
      itemTip(id, item);
      return;
    }
    if (item.character) traveler(item);
    else discSample(id, item);
    const bar = element("div", undefined, "sample-top");
    const back = button("", close, "sample-back");
    back.setAttribute("aria-label", "返回");
    bar.append(back, element("span", item.character ? "角色预览" : "秘纹"));
    dialog.append(bar);
    back.focus({preventScroll:true});
  }

  dialog.addEventListener("cancel", e => { e.preventDefault(); close(); });
  dialog.addEventListener("click", e => { if (tip && e.target === dialog) close(); });
  new ResizeObserver(placeTip).observe(dialog);
  document.fonts.ready.then(placeTip);
  return {open};
})();
