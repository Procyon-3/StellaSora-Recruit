"use strict";
const $ = id => document.getElementById(id);
const catalog = RECRUIT;
const rateKey = pool => "recruit.rates." + pool.StorageId;
const legacyRateKey = pool => "recruit.upRate." + pool.StorageId;
const unsavedRates = new Map();
function sanitizeRateConfig(pool, raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const base = Recruitment.defaultRates(pool);
  const resolved = Recruitment.resolveRates(pool, raw);
  if (!resolved.isCustom) return undefined;
  const out = {};
  if (resolved.highRate !== base.highRate) out.highRate = resolved.highRate;
  if (base.upProb !== null && resolved.upProb !== base.upProb) out.upProb = resolved.upProb;
  if (resolved.fourRate !== base.fourRate) out.fourRate = resolved.fourRate;
  if (base.fourUpProb !== null && resolved.fourUpProb !== base.fourUpProb) out.fourUpProb = resolved.fourUpProb;
  if (resolved.highPity !== base.highPity) out.highPity = resolved.highPity;
  if (base.upPity !== null && resolved.upPity !== base.upPity) out.upPity = resolved.upPity;
  if (resolved.pityDisabled) out.pityDisabled = true;
  return Object.keys(out).length ? out : undefined;
}
function customRate(pool) {
  if (unsavedRates.has(pool.StorageId)) return unsavedRates.get(pool.StorageId);
  try {
    const raw = localStorage.getItem(rateKey(pool));
    if (raw != null) return sanitizeRateConfig(pool, JSON.parse(raw));
    if (pool.ATypeUpPkg) {
      const legacy = JSON.parse(localStorage.getItem(legacyRateKey(pool)));
      if (Number.isInteger(legacy) && legacy >= 0 && legacy <= 10000 && legacy !== Recruitment.baseUpRate(pool)) {
        const storage = catalog.storage[pool.StorageId];
        const baseHigh = catalog.curves[storage.ATypeGroup][0];
        const baseUp = storage.ATypeUpProb || 0;
        const scale = (10000 - legacy) / (10000 - baseHigh * baseUp / 10000);
        const high = legacy + baseHigh * (1 - baseUp / 10000) * scale;
        return sanitizeRateConfig(pool, {
          highRate: Math.round(high),
          upProb: high ? Math.round(legacy * 10000 / high) : 0,
          fourRate: Math.round(storage.BTypeProb * scale)
        });
      }
    }
  } catch {}
}
function setRate(pool, config) {
  const value = sanitizeRateConfig(pool, config);
  try {
    if (value === undefined) localStorage.removeItem(rateKey(pool));
    else localStorage.setItem(rateKey(pool), JSON.stringify(value));
    try { localStorage.removeItem(legacyRateKey(pool)); } catch {}
    unsavedRates.delete(pool.StorageId);
    channel?.postMessage("rates");
    return true;
  } catch {
    unsavedRates.set(pool.StorageId, value);
    return false;
  }
}
const byId = new Map(catalog.pools.map(pool => [pool.Id, pool]));
const available =
    Object.fromEntries(Object.entries(RECRUIT_ART).map(([key, names]) => [key, new Set(names)]));
const path = (folder, name) => "assets/" + folder + "/" + name + ".webp";
const icon = id => path("icons", catalog.items[id].icon);
const pkg = Recruitment.packageItems;
const rating = ["", "", "#81aff7", "#86b0ff", "#ba92e8", "#efb479"];
function element(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined)
    node.textContent = text;
  if (cls)
    node.className = cls;
  return node;
}
function image(src, alt = "") {
  const img = element("img");
  img.src = src;
  img.alt = alt;
  return img;
}
function shinyGraphic(cls, source, alt = "") {
  const box = element("div", undefined, cls + " shiny-graphic");
  const base = image(path("ui", source), alt);
  const atlas = image(path("ui", cls + "-shine"));
  atlas.className = "shiny-atlas";
  box.append(base, atlas);
  atlas.decode().then(() => box.classList.add("shiny-loaded"), () => {});
  return box;
}
function button(text, callback, cls) {
  const node = element("button", text, cls);
  node.onclick = callback;
  return node;
}
function art(id) {
  const item = catalog.items[id];
  const key = item.character ? id + "01_CG" : item.icon.replace("outfit_", "") + "_B";
  return available.art.has(key) ? path("art", key) : icon(id);
}
function featured(pool) {
  return [...pkg(pool.ATypeUpPkg), ...pkg(pool.BTypeUpPkg), ...pkg(pool.AHistoryUpTypePKg)];
}
function rich(text, values = []) {
  const fragment = document.createDocumentFragment();
  const pieces =
      text.replace(/\{(\d+)\}/g, (_, i) => values[i] ?? "").split(/(<color=#[\da-f]{6}>|<\/color>|<sprite name=item_602_small>)/ig);
  let target = fragment;
  for (const piece of pieces) {
    if (piece.startsWith("<color=")) {
      target = element("span");
      target.style.color = piece.slice(7, -1);
      fragment.append(target);
    } else if (piece === "<sprite name=item_602_small>") {
      const sprite = image(path("ui", "item_602_small"));
      sprite.className = "inline-sprite";
      target.append(sprite);
    } else if (piece === "</color>")
      target = fragment;
    else
      target.append(document.createTextNode(piece));
  }
  return fragment;
}

const hiddenPools = new Set([1001]);
const visiblePools = catalog.pools.filter(p => !hiddenPools.has(p.Id));
const visibleStorageIds = new Set(visiblePools.map(p => String(p.StorageId)));
let pool = byId.get(10161) || visiblePools[0] || catalog.pools[0];
let player = Recruitment.newState();
let mode = "home", batch, index = 0, videoStage = "", requestNumber = 0, busy = false;
const AUDIO_PREFS_KEY = "stella_audio_prefs";
let bgmEnabled = true, sfxEnabled = true, interacted = false, pageToken = 0, historyGroup;
try {
  const saved = JSON.parse(localStorage.getItem(AUDIO_PREFS_KEY) || "null");
  if (saved && typeof saved === "object") {
    if (typeof saved.bgm === "boolean") bgmEnabled = saved.bgm;
    if (typeof saved.sfx === "boolean") sfxEnabled = saved.sfx;
  }
} catch {}
let panelReturn = null;
let voiceAudio;
function stopVoice() {
  if (!voiceAudio) return;
  voiceAudio.pause();
  voiceAudio.removeAttribute("src");
  voiceAudio.load();
  voiceAudio = null;
}
const cue = RecruitAudio.post;
const musicTo = RecruitAudio.music;
const audioMenu = $("audioMenu"), bgmToggle = $("bgmToggle"), sfxToggle = $("sfxToggle");
let audioMenuAnchor = null;
function saveAudioPrefs() {
  try { localStorage.setItem(AUDIO_PREFS_KEY, JSON.stringify({bgm: bgmEnabled, sfx: sfxEnabled})); } catch {}
}
function audioState() {
  const anyAudio = bgmEnabled || sfxEnabled;
  const label = "声音设置（背景音乐：" + (bgmEnabled ? "开" : "关") + " · 音效：" + (sfxEnabled ? "开" : "关") + "）";
  const menuOpen = Boolean(audioMenu && !audioMenu.hidden);
  for (const btn of [$("audioSwitch"), $("recordsAudioSwitch")]) {
    if (!btn) continue;
    btn.setAttribute("aria-pressed", String(anyAudio));
    btn.setAttribute("aria-expanded", String(menuOpen && audioMenuAnchor === btn));
    btn.setAttribute("aria-label", label);
    btn.title = label;
  }
  bgmToggle?.setAttribute("aria-checked", String(bgmEnabled));
  sfxToggle?.setAttribute("aria-checked", String(sfxEnabled));
  $("movie").muted = !sfxEnabled;
}
function placeAudioMenu() {
  if (!audioMenu || audioMenu.hidden || !audioMenuAnchor?.isConnected) return;
  const rect = audioMenuAnchor.getBoundingClientRect();
  const w = audioMenu.offsetWidth || 230;
  const h = audioMenu.offsetHeight || 132;
  const left = Math.max(8, Math.min(rect.left - 6, window.innerWidth - w - 8));
  const top = Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - h - 8));
  audioMenu.style.left = Math.round(left) + "px";
  audioMenu.style.top = Math.round(top) + "px";
}
function closeAudioMenu(restoreFocus = false) {
  if (!audioMenu || audioMenu.hidden) return;
  const prev = audioMenuAnchor;
  audioMenu.hidden = true;
  audioMenuAnchor = null;
  audioState();
  if (restoreFocus && prev?.isConnected) prev.focus({preventScroll: true});
}
function toggleAudioMenu(anchor = $("audioSwitch")) {
  if (!audioMenu || !anchor) return;
  interacted = true;
  RecruitAudio.activate({bgm: bgmEnabled, sfx: sfxEnabled});
  if (!audioMenu.hidden && audioMenuAnchor === anchor) {
    closeAudioMenu(false);
    return;
  }
  audioMenuAnchor = anchor;
  audioMenu.hidden = false;
  audioState();
  placeAudioMenu();
}
const SIMULATOR_NOTICE = {
  title: "非官方同人模拟器声明",
  items: [
    "本站为玩家自制的免费非商业项目，与《星塔旅人》官方及运营方无任何关联。",
    "页面内美术、角色、音视频、文本等素材版权均归原著作权方所有。",
    "概率与保底规则仅为近似模拟，数据存于本地浏览器，不代表游戏实机结果。",
    {
      before: "若版权方认为不妥，请联系 ",
      linkLabel: "Bili 97214684",
      linkUrl: "https://space.bilibili.com/97214684",
      after: " 第一时间下架。"
    }
  ],
  links: [
    {
      id: "bilibili",
      label: "B站主页",
      url: "https://space.bilibili.com/97214684"
    },
    {
      id: "github",
      label: "GitHub 开源项目",
      url: "https://github.com/Procyon-3/StellaSora-Recruit"
    }
  ]
};
function unlockAudio(event) {
  if (interacted) return;
  interacted = true;
  RecruitAudio.activate({bgm: bgmEnabled, sfx: sfxEnabled});
  if (mode === "home" && !event.target.closest(".tab,.pull,#audioSwitch,#recordsAudioSwitch,#audioMenu,#fullscreenSwitch,#changelogSwitch,#recordsBtn,#landscapeHint,#welcomeNotice,#changelogModal")) cue(pool.Voice);
}
document.addEventListener("pointerdown", unlockAudio, {once: true});
document.addEventListener("keydown", unlockAudio, {once: true});
document.addEventListener("pointerdown", event => {
  if (!audioMenu || audioMenu.hidden) return;
  if (event.target.closest("#audioMenu,#audioSwitch,#recordsAudioSwitch")) return;
  closeAudioMenu(false);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && audioMenu && !audioMenu.hidden) {
    event.stopPropagation();
    closeAudioMenu(true);
  }
}, true);
window.addEventListener("resize", placeAudioMenu);
window.addEventListener("orientationchange", placeAudioMenu);
$("audioSwitch").onclick = () => toggleAudioMenu($("audioSwitch"));
if (bgmToggle) bgmToggle.onclick = () => {
  interacted = true;
  bgmEnabled = !bgmEnabled;
  saveAudioPrefs();
  RecruitAudio.activate({bgm: bgmEnabled, sfx: sfxEnabled});
  audioState();
};
if (sfxToggle) sfxToggle.onclick = () => {
  interacted = true;
  sfxEnabled = !sfxEnabled;
  saveAudioPrefs();
  if (!sfxEnabled) stopVoice();
  RecruitAudio.activate({bgm: bgmEnabled, sfx: sfxEnabled});
  audioState();
  if (sfxEnabled) cue("ui_recuit_gacha_click");
};
audioState();
{
  const fsBtn = $("fullscreenSwitch");
  const hint = $("landscapeHint");
  const hintFs = $("landscapeFullscreen");
  const hintClose = $("closeLandscapeHint");
  const root = document.documentElement;
  const fsSupported = Boolean(
      (document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
      (root.requestFullscreen || root.webkitRequestFullscreen));
  const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const syncFullscreen = () => {
    if (!fsBtn || !fsSupported) return;
    const active = Boolean(fsElement());
    const label = active ? "退出全屏" : "全屏显示";
    fsBtn.setAttribute("aria-pressed", String(active));
    fsBtn.setAttribute("aria-label", label);
    fsBtn.title = label;
    if (active) window.scrollTo(0, 0);
  };
  const enterFullscreen = async lockLandscape => {
    try {
      const req = root.requestFullscreen
        ? root.requestFullscreen({navigationUI: "hide"}).catch(() => root.requestFullscreen())
        : root.webkitRequestFullscreen?.();
      if (req && typeof req.then === "function") await req;
      if (lockLandscape) {
        await wait(250);
        if (fsElement()) screen.orientation?.lock?.("landscape")?.catch?.(() => {});
      }
      return true;
    } catch {
      return false;
    }
  };
  const exitFullscreen = async () => {
    try {
      try { screen.orientation?.unlock?.(); } catch {}
      const ex = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen?.();
      if (ex && typeof ex.then === "function") await ex;
    } catch {}
  };
  if (fsBtn && fsSupported) {
    fsBtn.hidden = false;
    fsBtn.onclick = () => {
      if (fsElement()) exitFullscreen();
      else enterFullscreen(matchMedia("(pointer: coarse)").matches && matchMedia("(orientation: portrait)").matches);
    };
    document.addEventListener("fullscreenchange", syncFullscreen);
    document.addEventListener("webkitfullscreenchange", syncFullscreen);
    syncFullscreen();
  }
  if (hint) {
    const HINT_KEY = "stella_landscape_hint_dismissed";
    let dismissed = false;
    try { dismissed = sessionStorage.getItem(HINT_KEY) === "1"; } catch {}
    const dismissHint = () => {
      hint.hidden = true;
      try { sessionStorage.setItem(HINT_KEY, "1"); } catch {}
    };
    if (!dismissed) hint.hidden = false;
    if (hintClose) hintClose.onclick = dismissHint;
    hint.onclick = event => { if (event.target === hint) dismissHint(); };
    if (hintFs && fsSupported) {
      hintFs.hidden = false;
      hintFs.onclick = async () => {
        dismissHint();
        await enterFullscreen(true);
      };
    }
  }
  const welcome = $("welcomeNotice");
  const welcomeClose = $("closeWelcomeNotice");
  const welcomeAccept = $("welcomeNoticeAccept");
  if (welcome) {
    const WELCOME_KEY = "stella_welcome_notice_seen_v1";
    let seen = false;
    try { seen = localStorage.getItem(WELCOME_KEY) === "1"; } catch {}
    const dismissWelcome = (withAudio = false) => {
      if (welcome.hidden) return;
      welcome.hidden = true;
      try { localStorage.setItem(WELCOME_KEY, "1"); } catch {}
      if (withAudio) {
        interacted = true;
        RecruitAudio.activate({bgm: bgmEnabled, sfx: sfxEnabled});
        cue("ui_recuit_gacha_click");
      }
    };
    if (!seen) welcome.hidden = false;
    if (welcomeAccept) welcomeAccept.onclick = () => dismissWelcome(true);
    if (welcomeClose) welcomeClose.onclick = () => dismissWelcome(true);
    welcome.onclick = event => { if (event.target === welcome) dismissWelcome(true); };
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && !welcome.hidden) {
        event.stopPropagation();
        dismissWelcome(true);
      }
    }, true);
  }
  const changelogBtn = $("changelogSwitch");
  const changelogModal = $("changelogModal");
  const changelogBody = $("changelogBody");
  const changelogClose = $("closeChangelogModal");
  const changelogAccept = $("changelogModalAccept");
  if (changelogBtn && changelogModal && changelogBody) {
    const CHANGELOG_SEEN_KEY = "stella_changelog_seen_version";
    const TYPE_LABELS = {feat: "新增", opt: "优化", fix: "修复", pool: "卡池"};
    const entries = (Array.isArray(globalThis.RECRUIT_CHANGENOTE) ? globalThis.RECRUIT_CHANGENOTE : [])
        .map(entry => {
          if (!entry || typeof entry !== "object") return null;
          const version = typeof entry.version === "string" ? entry.version.trim() : "";
          if (!version || !Array.isArray(entry.items)) return null;
          const items = entry.items.map(item => {
            if (typeof item === "string") {
              const text = item.trim();
              return text ? {type: "feat", text} : null;
            }
            if (!item || typeof item !== "object") return null;
            const text = typeof item.text === "string" ? item.text.trim() : "";
            if (!text) return null;
            const type = typeof item.type === "string" && TYPE_LABELS[item.type] ? item.type : "feat";
            return {type, text};
          }).filter(Boolean);
          if (!items.length) return null;
          const date = typeof entry.date === "string" ? entry.date.trim() : "";
          return {version, date, items};
        })
        .filter(Boolean);
    const latestVersion = entries.length ? entries[0].version : "";
    let rendered = false;
    const renderChangelog = () => {
      if (rendered) return;
      changelogBody.textContent = "";
      if (!entries.length) {
        const empty = document.createElement("p");
        empty.className = "changelog-empty";
        empty.textContent = "暂无更新日志";
        changelogBody.append(empty);
        rendered = true;
        return;
      }
      entries.forEach(entry => {
        const card = document.createElement("article");
        card.className = "changelog-entry";
        const head = document.createElement("div");
        head.className = "changelog-entry-head";
        const verWrap = document.createElement("div");
        verWrap.className = "changelog-ver-wrap";
        const ver = document.createElement("span");
        ver.className = "changelog-ver";
        ver.textContent = entry.version;
        verWrap.append(ver);
        head.append(verWrap);
        if (entry.date) {
          const date = document.createElement("span");
          date.className = "changelog-date";
          date.textContent = entry.date;
          head.append(date);
        }
        const ul = document.createElement("ul");
        ul.className = "changelog-items";
        for (const item of entry.items) {
          const li = document.createElement("li");
          const badge = document.createElement("span");
          badge.className = "changelog-badge is-" + item.type;
          badge.textContent = TYPE_LABELS[item.type];
          const text = document.createElement("span");
          text.textContent = item.text;
          li.append(badge, text);
          ul.append(li);
        }
        card.append(head, ul);
        changelogBody.append(card);
      });
      rendered = true;
    };
    const syncChangelogBadge = () => {
      let seenVersion = "";
      try { seenVersion = localStorage.getItem(CHANGELOG_SEEN_KEY) || ""; } catch {}
      const unread = Boolean(latestVersion && seenVersion !== latestVersion);
      changelogBtn.classList.toggle("has-unread", unread);
      const label = unread ? "更新日志（有新内容）" : "更新日志";
      changelogBtn.setAttribute("aria-label", label);
      changelogBtn.title = label;
    };
    const markChangelogSeen = () => {
      if (!latestVersion) return;
      try { localStorage.setItem(CHANGELOG_SEEN_KEY, latestVersion); } catch {}
      syncChangelogBadge();
    };
    const setBackgroundInert = inert => {
      const home = $("home");
      if (home) home.inert = inert;
    };
    const focusables = () => [...changelogModal.querySelectorAll(
        'button:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])')].filter(el => !el.hidden);
    const openChangelog = () => {
      closeAudioMenu(false);
      renderChangelog();
      markChangelogSeen();
      changelogModal.hidden = false;
      setBackgroundInert(true);
      changelogBtn.setAttribute("aria-expanded", "true");
      (changelogAccept || changelogClose)?.focus({preventScroll: true});
      interacted = true;
      RecruitAudio.activate({bgm: bgmEnabled, sfx: sfxEnabled});
      cue("ui_recuit_gacha_click");
    };
    const closeChangelog = (withAudio = false, restoreFocus = false) => {
      if (changelogModal.hidden) return;
      changelogModal.hidden = true;
      setBackgroundInert(false);
      changelogBtn.setAttribute("aria-expanded", "false");
      if (withAudio) cue("ui_recuit_gacha_click");
      if (restoreFocus && changelogBtn.isConnected) changelogBtn.focus({preventScroll: true});
    };
    syncChangelogBadge();
    changelogBtn.onclick = openChangelog;
    if (changelogAccept) changelogAccept.onclick = () => closeChangelog(true, true);
    if (changelogClose) changelogClose.onclick = () => closeChangelog(true, true);
    changelogModal.onclick = event => { if (event.target === changelogModal) closeChangelog(true, true); };
    document.addEventListener("keydown", event => {
      if (changelogModal.hidden) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        closeChangelog(true, true);
        return;
      }
      if (event.key === "Tab") {
        const list = focusables();
        if (!list.length) {
          event.preventDefault();
          return;
        }
        const first = list[0], last = list[list.length - 1];
        if (!changelogModal.contains(document.activeElement)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus({preventScroll: true});
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus({preventScroll: true});
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus({preventScroll: true});
        }
      }
    }, true);
    window.addEventListener("storage", event => {
      if (event.key === CHANGELOG_SEEN_KEY) syncChangelogBadge();
    });
  }
}
let noticeTimer;
function inform(message) {
  $("notice").textContent = message;
  $("notice").hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    $("notice").hidden = true;
  }, 3500);
}
function localError() {
  inform("无法访问本地招募存档，请检查浏览器的存储权限或剩余空间。");
}
const optionalAssets = new Map();
function loadAsset(url) {
  if (url === "disc-scenes.js" && typeof DISC_SCENES !== "undefined") return Promise.resolve();
  const resolved = globalThis.WEB_BUNDLES?.files?.[url] || url;
  if (optionalAssets.has(resolved)) return optionalAssets.get(resolved);
  const ready = new Promise((resolve, reject) => {
    const css = resolved.endsWith(".css");
    const tag = document.createElement(css ? "link" : "script");
    if (css) {
      tag.rel = "stylesheet";
      tag.href = resolved;
    } else {
      tag.async = false;
      tag.src = resolved;
    }
    tag.onload = () => resolve();
    tag.onerror = () => {
      tag.remove();
      optionalAssets.delete(resolved);
      if (css) resolve(); // The base stylesheet can still present the draw without its keyframes.
      else reject(Error(resolved));
    };
    document.head.append(tag);
  });
  optionalAssets.set(resolved, ready);
  return ready;
}
function loadPresentation() {
  const list = globalThis.WEB_BUNDLES?.presentation || [
    "receipt-motion.css", "conversion-motion.css", "result-motion.css", "card-glow.css", "reveal-motion.css",
    "voices.js", "disc-scenes.js", "disc-intro-data.js", "disc-intro.js", "figure-layout.js",
    "travelers.js", "traveler.js", "result-beam-data.js", "result-beams.js", "card-glow-data.js", "card-glow.js"
  ];
  return Promise.all(list.map(loadAsset));
}
// Fetch the optional presentation once the homepage is loaded; early actions can join it.
window.addEventListener("load", () => loadPresentation().catch(() => {}), {once:true});
async function presentationReady() {
  try {
    await loadPresentation();
    return true;
  } catch {
    return false;
  }
}
async function refresh(synced = false) {
  const rev = ++requestNumber;
  try {
    const state = await Save.transact();
    if (rev === requestNumber) {
      player = state;
      updateProgress();
      if (mode === "records" && typeof Records !== "undefined") Records.sync(player, Boolean(synced));
    }
  } catch {
    localError();
  }
}
function updateProgress() {
  const group = player.groups[pool.StorageId] || Recruitment.groupState();
  const progress = player.pools[pool.Id] || Recruitment.poolState();
  const cfg = Recruitment.resolveRates(pool, customRate(pool));
  const disc = Recruitment.discPool(pool);
  if (cfg.pityDisabled) {
    $("pity").replaceChildren("保底已关闭（纯随机招募）");
  } else {
    const cap = pool.ATypeUpPkg ? cfg.upPity : cfg.highPity;
    const since = pool.ATypeUpPkg ? group.sinceTarget : group.sinceHigh;
    const remaining = Math.max(1, cap - since);
    $("pity").replaceChildren(
        "剩余 ", element("em", remaining),
        " 次招募必得" + (pool.ATypeUpPkg ? "当期" : "5星") + (disc ? "秘纹" : "旅人"));
  }
  $("detailBtn").textContent = cfg.isCustom ? "自定义概率" : "卡池详情";
  CoverInfo.updateProgress(pool, progress);
}
function pick(next) {
  if (mode !== "home" || busy)
    return;
  pool = next;
  cue(pool.Voice);
  const featuredIds = featured(pool);
  const group = catalog.storage[pool.StorageId];
  const exact = available.covers.has(String(pool.Id));
  const repeat = !exact && pool.ATypeUpPkg &&
      catalog.pools.find(
          other => other.Name === pool.Name && pkg(other.ATypeUpPkg)[0] === featuredIds[0] &&
              available.covers.has(String(other.Id)));
  const coverId = exact ? pool.Id : repeat?.Id;
  const bg = coverId ? path("covers", coverId) : art(featuredIds[0] || pkg(pool.ATypePkg)[0]);
  const useMotion = Boolean(coverId) && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  $("home").classList.toggle("layered-cover", Boolean(coverId));
  $("scene").style.backgroundImage = useMotion ? "" : "url(\"" + bg + "\")";
  $("scene").animate([{opacity: .45}, {opacity: 1}], {duration: 320});
  $("identity").removeAttribute("style");
  $("logo").removeAttribute("style");
  const hasLogo = available.logos.has(String(coverId));
  const banner = !hasLogo && available.icons.has(pool.BannerRes);
  $("logo").hidden = !hasLogo && !banner;
  if (banner) {
    $("logo").src = path("icons", pool.BannerRes);
    $("logo").alt = pool.Name;
  }
  if (hasLogo && RECRUIT_LAYOUT[coverId]) {
    const [ax, ay, x, y, w, h] = RECRUIT_LAYOUT[coverId];
    Object.assign($("identity").style, {
      left: "calc(" + ax * 100 + "% + " + x + " * var(--unit))",
      top: "calc(" + ay * 100 + "% + " + y + " * var(--unit))",
      right: "auto",
      width: "calc(" + w + " * var(--unit))"
    });
    $("logo").style.height = "calc(" + h + " * var(--unit))";
  }
  if (hasLogo) {
    $("logo").src = path("logos", coverId);
    $("logo").alt = pool.Name;
  }
  $("poolName").hidden = hasLogo || banner;
  $("poolName").textContent = pool.Name;
  $("dates").textContent = pool.StartTime ?
      [pool.StartTime, pool.EndTime].map(t => t.slice(0, 10).replaceAll("-", ".")).join(" — ") :
      catalog.types[pool.GachaType].Name;
  for (const b of $("pools").children)
    b.setAttribute("aria-current", String(Number(b.dataset.id) === pool.Id));
  const currencyIds = [...catalog.types[pool.GachaType].CoinItem];
  if (pool.SpecificTid) currencyIds.push(pool.SpecificTid);
  const balances = currencyIds.map((id, index) => {
    const item = catalog.items[id];
    const slot = button("", e => ItemDetails.open(id, e.currentTarget), index === 0 ? "coin primary-coin" : "coin");
    slot.title = item.name;
    slot.setAttribute("aria-label", item.name + "，无限");
    slot.append(image(path("icons", item.smallIcon)), element("span", "∞"));
    return slot;
  });
  $("balances").replaceChildren(...balances);
  $("featured").replaceChildren();
  const showcase = CoverInfo.select(pool, coverId, featuredIds);
  $("pity").hidden = showcase;
  $("dates").hidden = showcase;
  if (!showcase && featuredIds.length) {
    const portraits = element("div", undefined, "portraits");
    for (const id of featuredIds) {
      const item = catalog.items[id],
            b = button("", e => ItemDetails.open(id, e.currentTarget), "portrait" + (item.star === 4 ? " four" : ""));
      b.title = item.name;
      b.append(image(icon(id), item.name));
      portraits.append(b);
    }
    $("featured")
        .append(
            portraits,
            element(
                "span", "以上" + (Recruitment.discPool(pool) ? "秘纹" : "旅人") + "获得概率提升!!",
                "feature-label"));
  }
  for (const draw of document.querySelectorAll(".pull")) {
    const count = Number(draw.dataset.draw);
    const [preferred] = JSON.parse(count === 1 ? group.OncePreferred : group.TenTimesPreferred);
    const [id, qty] = Object.entries(preferred)[0];
    const item = catalog.items[pool.SpecificTid || id];
    const cost = pool.SpecificTid ? group.DefaultQty * count : qty;
    draw.querySelector("span").replaceChildren(image(path("icons", item.smallIcon), item.name), String(cost));
  }
  updateProgress();
  CoverMotion.select(coverId).then(ok => {
    if (!ok && pool === next && useMotion)
      $("scene").style.backgroundImage = "url(\"" + bg + "\")";
  });
}
const sorted = [...visiblePools].sort(
    (a, b) => a.Sort - b.Sort || (b.StartTime || "").localeCompare(a.StartTime || ""));
for (const p of sorted) {
  const b = button("", () => {
    cue("ui_recuit_cover_all_stop");
    if (p.Id !== pool.Id) pick(p);
  }, "tab");
  b.title = p.Name;
  b.dataset.id = p.Id;
  b.setAttribute("aria-label", p.Name + " · " + catalog.types[p.GachaType].Name);
  const img = element("img");
  img.loading = "lazy";
  img.alt = "";
  img.src = path("icons", p.Icon);
  b.append(img);
  $("pools").append(b);
}
pick(pool);
function homeParticles() {
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    RecruitParticles.attach($("homeParticles"), "home");
}
homeParticles();
const selectedTab = $("pools").querySelector('[aria-current="true"]');
$("pools").scrollTop = Math.max(0, selectedTab.offsetTop + selectedTab.offsetHeight - $("pools").clientHeight);
refresh();
window.addEventListener("focus", () => refresh(false));
const channel =
    typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("stella-recruit-changes") : null;
if (channel)
  channel.onmessage = () => refresh(true);

function panel(title, view = "", switchTo, switchLabel) {
  closeAudioMenu(false);
  ++pageToken;
  $("panel").dataset.view = view;
  $("panelTitle").textContent = title;
  $("panelSwitch").replaceChildren();
  if (switchTo)
    $("panelSwitch").append(button(switchLabel, switchTo));
  $("panelBody").replaceChildren();
  $("panelBody").scrollTop = 0;
  $("panelFoot").replaceChildren();
  if (!$("panel").open)
    $("panel").showModal();
  panelReturn = null;
}
function closePanel() {
  if ($("panel").dataset.view === "conversion" && $("panelBody").querySelector(".conversion-dismiss:disabled")) return;
  if (panelReturn) {
    const back = panelReturn;
    panelReturn = null;
    back();
  } else {
    ++pageToken;
    $("panel").close();
  }
}
$("closePanel").onclick = closePanel;
$("panel").addEventListener("cancel", e => {
  e.preventDefault();
  closePanel();
});
$("panel").onclick = e => {
  if (e.target === $("panel") || (["receipt","conversion"].includes($("panel").dataset.view) && e.target === $("panelBody")))
    closePanel();
};
function itemGrid(ids) {
  const grid = element("div", undefined, "item-grid");
  for (const id of [...new Set(ids)]) {
    const item = catalog.items[id], b = button("", e => ItemDetails.open(id, e.currentTarget), "mini");
    b.style.setProperty("--rarity", rating[item.star]);
    b.append(image(icon(id)), item.name);
    grid.append(b);
  }
  return grid;
}
function bannerType(pool) {
  const type = catalog.types[pool.GachaType];
  return type.legacy && !pool.AHistoryUpTypePKg ? {...type, ...type.legacy} : type;
}
function detail() {
  const type = bannerType(pool);
  const values = [pool.Name, ...featured(pool).map(id => catalog.items[id].name)];
  if (pool.ExtraGiveItemID) values.push(catalog.items[pool.ExtraGiveItemID].name);
  const body = $("panelBody");
  panel("卡池详情", "detail", () => probability(1), "概率详情");
  const cfg = Recruitment.resolveRates(pool, customRate(pool));
  if (cfg.isCustom) {
    const parts = ["5★ " + cfg.highRate / 100 + "%"];
    if (pool.ATypeUpPkg) parts.push("5★ UP 占比 " + cfg.upProb / 100 + "%");
    parts.push("4★ " + cfg.fourRate / 100 + "%");
    if (pool.BTypeUpPkg) parts.push("4★ UP 占比 " + cfg.fourUpProb / 100 + "%");
    parts.push(cfg.pityDisabled ? "保底已关闭" :
        "5★ 保底 " + cfg.highPity + " 抽" + (pool.ATypeUpPkg ? " / UP 保底 " + cfg.upPity + " 抽" : ""));
    body.append(element("h3", "当前自定义设置（" + parts.join(" · ") + "）· 以下为原始卡池说明"));
  }
  if (featured(pool).length) {
    body.append(element("h3", type.Title4));
    for (const [heading, pack] of [[type.Desc4, pool.ATypeUpPkg], ["往期限定（占五星概率的 10%）", pool.AHistoryUpTypePKg], [type.Desc5, pool.BTypeUpPkg]]) {
      if (pack) body.append(element("h4", heading), itemGrid(pkg(pack)));
    }
  }
  body.append(element("h3", type.Title5));
  const groups = [
    [type.Desc6, [...pkg(pool.ATypeUpPkg), ...pkg(pool.AHistoryUpTypePKg), ...pkg(pool.ATypePkg)]],
    [type.Desc7, [...pkg(pool.BTypeUpPkg), ...pkg(pool.BGuaranteePkg), ...pkg(pool.BTypePkg)]],
    [type.Desc8, pkg(pool.CTypePkg)]
  ];
  for (const [heading, ids] of groups)
    body.append(element("h4", heading), itemGrid(ids));
  for (const n of [1, 2, 3]) {
    const p = element("p");
    p.append(rich(type["Desc" + n], values));
    body.append(element("h3", type["Title" + n]), p);
  }
}

function pageButtons(page, pages, change) {
  const prev = button("", () => change(page - 1), "prev");
  const next = button("", () => change(page + 1), "next");
  prev.setAttribute("aria-label", "上一页");
  next.setAttribute("aria-label", "下一页");
  prev.disabled = page <= 1;
  next.disabled = page >= pages;
  $("panelFoot").append(prev, element("span", page + " / " + pages), next);
}

function itemTable(className, headings) {
  const table = element("table", undefined, className);
  const header = table.createTHead().insertRow();
  for (const label of headings) header.append(element("th", label));
  table.createTBody();
  return table;
}

function appendItemRow(table, id, up) {
  const item = catalog.items[id], tr = table.tBodies[0].insertRow();
  const type = tr.insertCell();
  type.append(image(path("ui", item.character ? "table-traveler" : "table-disc")),
              item.character ? "旅人" : "秘纹");
  const rarity = image(path("ui", "rare_character_text_" + item.star), item.star + "星");
  rarity.className = "grade grade-" + item.star;
  tr.insertCell().append(rarity);
  tr.insertCell().textContent = item.name;
  tr.classList.toggle("up", up);
  tr.classList.toggle("gold", item.star === 5);
  if (up) type.append(element("b", "UP", "up-mark"));
  return tr;
}

function probability(page) {
  panel("概率详情", "probability", () => detail(), "卡池详情");
  const up = new Set(featured(pool));
  const entries = [...Recruitment.probabilities(pool, customRate(pool))].sort(([a], [b]) =>
      Number(up.has(b)) - Number(up.has(a)) || catalog.items[b].star - catalog.items[a].star ||
      Number(catalog.items[b].character) - Number(catalog.items[a].character) || a - b);
  const table = itemTable("probabilities", ["类型", "品级", "名字", "概率"]);
  for (const [id, rate] of entries.slice((page - 1) * 6, page * 6))
    appendItemRow(table, id, up.has(id)).insertCell().textContent = rate.toFixed(5) + "%";
  const caption = element("div", undefined, "pool-period");
  caption.append(element("span", pool.Name));
  if (pool.StartTime && pool.EndTime) {
    const period = [pool.StartTime, pool.EndTime].map(t => t.slice(0, 19).replace("T", " "));
    caption.append(element("span", "卡池时间：" + period.join(" ~ ")));
  }
  $("panelBody").append(table, caption);
  pageButtons(page, Math.ceil(entries.length / 6), probability);
}

function guarantee() {
  historyGroup = pool.StorageId;
  panel("保底详情", "guarantee", () => history(1), "招募记录");
  const type = catalog.types[pool.GachaType];
  const p = element("p"), intro = element("h3"), remaining = element("h4");
  const group = player.groups[pool.StorageId] || Recruitment.groupState();
  const base = Recruitment.defaultRates(pool);
  const cfg = Recruitment.resolveRates(pool, customRate(pool));
  const customPity = cfg.highPity !== base.highPity || (base.upPity !== null && cfg.upPity !== base.upPity);
  intro.append(rich(type.Desc9, [pool.Name]));
  const bodyNodes = [intro, remaining, itemGrid(pkg(pool.ATypeUpPkg || pool.ATypePkg))];
  if (cfg.pityDisabled) {
    remaining.textContent = "当前保底已关闭（纯随机模式，不触发五星、当期 UP 与十抽四星保底）";
    p.textContent = "当前保底已关闭，不会触发 5★ 硬保底、当期 UP 必得或十抽 4★ 保底，累计招募奖励不受影响。";
    bodyNodes.push(p);
  } else {
    const cap = pool.ATypeUpPkg ? cfg.upPity : cfg.highPity;
    const since = pool.ATypeUpPkg ? group.sinceTarget : group.sinceHigh;
    const left = Math.max(1, cap - since);
    remaining.append(rich(type.Desc10, [left]));
    if (customPity) {
      const note = element("p");
      note.textContent = pool.ATypeUpPkg
          ? "当前已启用自定义保底：5★ 硬保底 " + cfg.highPity + " 抽 / 当期 UP 保底 " + cfg.upPity + " 抽。以下为原始规则说明："
          : "当前已启用自定义保底：5★ 硬保底 " + cfg.highPity + " 抽。以下为原始规则说明：";
      bodyNodes.push(note);
    }
    p.append(rich(bannerType(pool).Desc11, [pool.Name, ...featured(pool).map(id => catalog.items[id].name)]));
    bodyNodes.push(p);
  }
  $("panelBody").append(...bodyNodes);
  if (pool.GuaranteeTimes)
    $("panelBody").append(button("累计招募奖励", rewards, "light-button"));
}

function historyTime(at) {
  const date = new Date(at);
  const pad = n => String(n).padStart(2, "0");
  return date.getFullYear() + "/" + pad(date.getMonth() + 1) + "/" + pad(date.getDate()) +
      " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

async function history(page) {
  panel("招募记录", "history", guarantee, "保底详情");
  const rev = pageToken;
  const select = element("select");
  select.setAttribute("aria-label", "招募记录类型");
  for (const [id, s] of Object.entries(catalog.storage)) {
    if (!visibleStorageIds.has(id)) continue;
    const opt = element("option", s.Name);
    opt.value = id;
    select.append(opt);
  }
  select.value = String(historyGroup);
  select.onchange = () => {
    historyGroup = Number(select.value);
    history(1);
  };
  const body = $("panelBody");
  body.append(select, element("div", "*可在本页面查询本地招募记录。", "history-note"));
  try {
    const result = await Save.history(historyGroup, page);
    if (pageToken !== rev || !$("panel").open) return;
    if (!result.rows.length) {
      const empty = element("div", undefined, "history-empty");
      empty.append(image(path("ui", "zs_common_empty")), "暂无招募记录");
      body.append(empty);
      return;
    }
    const table = itemTable("history", ["类型", "品级", "名字", "卡池名称", "时间"]);
    for (const row of result.rows) {
      const source = byId.get(row.pool), tr = appendItemRow(table, row.item, featured(source).includes(row.item));
      tr.insertCell().textContent = source.Name;
      tr.insertCell().textContent = historyTime(row.at);
    }
    body.append(table);
    pageButtons(result.page, result.pages, history);
  } catch {
    if (rev === pageToken) localError();
  }
}
async function claimCoverReward(selectedPool, threshold, node, choice) {
  if (node.disabled || busy || mode !== "home") return;
  const rev = pageToken;
  busy = true;
  node.disabled = true;
  try {
    if (!await presentationReady()) {
      inform("奖励演出加载失败，请重新领取。");
      return;
    }
    const {reward} = await Save.transact(state => ({
      reward: Recruitment.claim(state, selectedPool, threshold, choice)
    }));
    await refresh();
    channel?.postMessage("claim");
    if (rev !== pageToken) {
      inform("已领取 " + catalog.items[reward.Tid].name + " × " + reward.Qty);
      return;
    }
    if ($("panel").open) {
      panelReturn = null;
      closePanel();
    }
    if (catalog.items[reward.Tid].character) {
      batch = {cards:[{item:reward.Tid, copiesBefore:reward.copiesBefore, extras:reward.extras}], reward};
      index = 0;
      CoverMotion.suspend();
      $("home").inert = true;
      $("theater").hidden = $("screenAction").hidden = $("skip").hidden = false;
      $("summary").hidden = true;
      revealCard(false);
    } else receivedItem(reward);
  } catch {
    await refresh();
    inform("请查看当前奖励领取状态。");
  } finally {
    busy = false;
    node.disabled = false;
  }
}
function receivedItem(reward) {
  panel("获得道具", "receipt");
  if (reward.extras.length) panelReturn = () => showConversion(reward);
  const body = $("panelBody");
  const dismiss = button("点击空白处继续", closePanel, "receipt-dismiss");
  body.append(dismiss);
  for (const layer of ["shade","sheet","line2","line1","glow","light","title"]) {
    const art = element("div", undefined, "receipt-layer receipt-" + layer);
    art.setAttribute("aria-hidden", "true");
    body.append(art);
  }
  const grid = rewardItem(reward.Tid, reward.Qty, "receipt-item");
  body.append(grid);
  cue("ui_roguelike_gacha_reward");
  dismiss.focus({preventScroll:true});
}
function rewardItem(id, quantity, cls) {
  const item = catalog.items[id], label = item.name + " × " + quantity;
  const b = button("", e => ItemDetails.open(id, e.currentTarget), cls);
  b.setAttribute("aria-label", label);
  b.title = label;
  b.append(image(icon(id), ""));
  if (item.character) {
    const property = image(path("ui", "icon_common_property_" + item.element));
    property.className = "reward-element";
    const stars = image(path("conversion", "stars"), item.star + "星");
    stars.className = "reward-stars";
    b.append(property, stars);
  }
  if (quantity > 1) b.append(element("b", "×" + quantity));
  return b;
}
function showConversion(reward) {
  panel("部分获得物品已发生转化", "conversion");
  const body = $("panelBody");
  const dismiss = button("", closePanel, "conversion-dismiss");
  dismiss.setAttribute("aria-label", "关闭道具转化");
  const frame = element("div", undefined, "conversion-frame");
  const title = element("div", undefined, "conversion-title");
  title.append(element("div", undefined, "conversion-echo"));
  const sheet = element("div", undefined, "conversion-sheet");
  const grid = (id, qty) => rewardItem(id, qty, "conversion-item");
  const src = element("div", undefined, "conversion-step conversion-src");
  src.append(grid(reward.Tid, reward.Qty));
  const arrow = element("div", undefined, "conversion-step conversion-arrow");
  const dst = element("div", undefined, "conversion-step conversion-dst");
  dst.style.backgroundImage = "url(" + path("conversion", "items-" + reward.extras.length) + ")";
  dst.append(element("h3", "转化后的道具"));
  for (const [id, qty] of reward.extras) dst.append(grid(id, qty));
  sheet.append(src, arrow, dst);
  frame.append(element("div", undefined, "conversion-bar"), title, sheet);
  body.append(dismiss, frame);
  frame.inert = dismiss.disabled = true;
  setTimeout(() => {
    frame.inert = dismiss.disabled = false;
    if (dismiss.isConnected) dismiss.focus({preventScroll:true});
  }, 800);
}
function rewards() {
  panel("累计招募奖励");
  panelReturn = guarantee;
  const progress = player.pools[pool.Id] || Recruitment.poolState();
  const list = element("div", undefined, "rewards");
  if (pool.GuaranteePreferred) list.append(element("p", "以下旅人任选一名，仅可领取一次。"));
  for (const r of Recruitment.milestones(pool)) {
    if (pool.GuaranteePreferred && progress.claimed[r.Num] && progress.claimed[r.Num] !== r.Tid) continue;
    const row = element("div", undefined, "milestone");
    const claimed = progress.claimed[r.Num];
    const b = button(
        claimed                     ? "已领取" :
            progress.total >= r.Num ? "点击领取" :
                                      "未达成",
        () => claimCoverReward(pool, r.Num, b, r.Tid),
        "light-button");
    b.disabled = Boolean(claimed) || progress.total < r.Num;
    row.append(
        image(icon(r.Tid)), element("span", catalog.items[r.Tid].name + " × " + r.Qty),
        element("span", progress.total + " / " + r.Num), b);
    list.append(row);
  }
  $("panelBody").append(list);
}
async function openRecords() {
  if (busy || mode !== "home" || $("panel").open) return;
  closeAudioMenu(false);
  busy = true;
  try {
    await Promise.all([loadAsset("records.css"), loadAsset("records.js")]);
    if (mode !== "home" || $("panel").open) return;
    cue("ui_recuit_gacha_click");
    mode = "records";
    CoverMotion.suspend();
    RecruitParticles.clear();
    $("home").inert = true;
    $("records").hidden = false;
    await Records.open($("records"), {
      player,
      hiddenPools,
      customRate, setRate,
      close: closeRecords,
      clearHistory: async () => {
        const fresh = await Save.clearAll();
        player = fresh;
        updateProgress();
        channel?.postMessage("clear");
        inform("已清空全部本地招募记录。");
        return fresh;
      },
      toggleAudio: btn => toggleAudioMenu(btn || $("audioSwitch")),
      isAudioEnabled: () => bgmEnabled || sfxEnabled,
      syncAudio: audioState,
      cue,
      localError,
      notice: SIMULATOR_NOTICE
    });
  } catch {
    if (mode === "records") closeRecords();
    else inform("抽卡记录页面加载失败，请重试。");
  } finally {
    busy = false;
  }
}
function closeRecords() {
  if (mode !== "records") return;
  closeAudioMenu(false);
  cue("ui_recuit_gacha_click");
  if (typeof Records !== "undefined") Records.close();
  mode = "home";
  $("records").hidden = true;
  $("home").inert = false;
  CoverMotion.resume();
  homeParticles();
  refresh(false);
  $("recordsBtn").focus({preventScroll: true});
}
$("pity").onclick = guarantee;
$("historyBtn").onclick = guarantee;
$("detailBtn").onclick = () => detail();
$("recordsBtn").onclick = openRecords;

let clipEpoch = 0, resumeMovie = false, previewTimer, revealingBatch = null;
function stopVideo() {
  ++clipEpoch;
  const v = $("movie");
  v.onended = null;
  v.onerror = null;
  v.pause();
  v.removeAttribute("src");
  v.load();
  v.hidden = true;
  resumeMovie = false;
  $("gesture").hidden = true;
}
function clip(name, stage, done, loop = false) {
  stopVideo();
  const rev = clipEpoch, v = $("movie");
  videoStage = stage;
  v.hidden = false;
  v.loop = loop;
  v.muted = !sfxEnabled;
  v.src = "assets/media/" + name + ".mp4";
  const current = () => rev === clipEpoch && mode === "movie";
  v.onended = () => {
    if (current())
      done();
  };
  v.onerror = () => {
    if (current())
      startReveal();
  };
  $("gesture").classList.toggle("door-arrows", loop);
  if (loop) {
    $("gesture").textContent = "滑动开启";
    $("gesture").hidden = false;
  }
  v.play().catch(() => {
    if (!current())
      return;
    resumeMovie = true;
    $("gesture").textContent = "点击播放";
    $("gesture").hidden = false;
  });
}
function highest() {
  return Math.max(...batch.cards.map(c => catalog.items[c.item].star));
}
function doorEnd() {
  cue("ui_recuit_gacha_tra2");
  cue("music_recruit_rarity_3s");
  const star = highest(), roll = Math.floor(Math.random() * 101);
  let film = "Gacha_003";
  if (star === 5)
    film = roll <= 5 ? "Gacha_003_r_1" : "Gacha_003_r";
  else if (star === 4)
    film = "Gacha_003_g";
  clip(film, "open", startReveal);
}
function startMovie() {
  const playing = batch;
  revealingBatch = null;
  loadPresentation().then(() => {
    if (batch !== playing || mode !== "movie") return;
    if (batch.cards.some(c => !c.copiesBefore && !catalog.items[c.item].character && catalog.items[c.item].star === 5))
      DiscIntro.preload();
    const hasTraveler = batch.cards.some(c => catalog.items[c.item].character);
    if (hasTraveler) Traveler.prepare();
    if (batch.cards.length > 1) {
      ResultBeams.preload();
      CardGlow.preload(hasTraveler);
    }
  }).catch(() => {}); // A reveal retries any assets that failed to load during the film.
  blockReveal(0);
  CoverMotion.suspend();
  RecruitParticles.clear();
  cue("ui_recuit_gacha_click");
  mode = "movie";
  index = 0;
  $("home").inert = true;
  $("theater").hidden = false;
  $("screenAction").hidden = false;
  $("skip").hidden = false;
  $("reveal").hidden = true;
  $("summary").hidden = true;
  if (globalThis.WEB_CONFIG?.disableCutscene) {
    startReveal();
    return;
  }
  musicTo(1);
  if (Recruitment.discPool(pool)) {
    const star = highest(), ten = batch.cards.length === 10;
    let film = "gacha_disc";
    if (ten && star === 5)
      film += "_10_r" + (Math.random() < 1 / 3 ? "_1" : "");
    else if (ten && star === 4)
      film += "_10_g";
    else if (star === 5)
      film += "_r";
    else if (star === 4)
      film += "_g";
    clip(film, "disc", startReveal);
  } else {
    const arrive = () => clip("Gacha_001", "entry", () => clip("Gacha_002_loop", "door", doorEnd, true));
    clip("Gacha_car_001" + (highest() === 5 ? "_r" : ""), "car", arrive);
  }
}
function revealTip(label, id, count, cls) {
  const tip = element("div", undefined, "reveal-tip " + cls);
  tip.title = catalog.items[id].name + " × " + count;
  tip.append(element("span", label), image(icon(id), catalog.items[id].name), element("b", "×" + count));
  return tip;
}
function cardGlow(star, stage, delay = 0) {
  const glow = element("span", undefined, stage + "-glow");
  glow.dataset.tier = star;
  glow.dataset.delay = delay;
  glow.setAttribute("aria-hidden", "true");
  glow.append(element("span", undefined, "glow-base"));
  if (star > 3) {
    glow.append(element("span", undefined, "glow-edge glow-edge-1"),
                element("span", undefined, "glow-edge glow-edge-2"));
  }
  return glow;
}
async function startReveal() {
  const playing = batch;
  if (!playing || revealingBatch === playing) return;
  revealingBatch = playing;
  const ready = await presentationReady();
  if (batch !== playing || mode !== "movie") return;
  if (!ready) {
    finishBatch();
    inform("演出加载失败，本次招募已保存，可在招募记录中查看。");
    return;
  }
  stopVideo();
  index = 0;
  musicTo(Recruitment.discPool(pool) ? 3 : 2);
  $("reveal").hidden = false;
  if (batch.cards.length === 1)
    return revealCard();
  mode = "preview";
  cue("ui_recuit_gacha_result_show");
  const box = $("reveal");
  box.replaceChildren();
  box.style.backgroundImage = "url(\"" + path("ui", "bg_gacha_result") + "\")";
  const lineup = element("div", undefined, "cards preview-cards");
  RecruitParticles.attach(box, "preview");
  for (const c of batch.cards) {
    const star = catalog.items[c.item].star;
    const node = image(path("ui", "db_gacha_back_" + star), star + "星");
    const back = element("div", undefined, "preview-back");
    back.append(cardGlow(star, "preview"));
    if (!lineup.childElementCount) {
      const face = element("div", undefined, "preview-face");
      const second = image(node.src);
      node.className = "preview-half-a";
      second.className = "preview-half-b";
      face.append(node, second);
      back.append(face);
    } else back.append(node);
    lineup.append(back);
  }
  box.append(lineup, element("div", undefined, "preview-white"));
  RecruitParticles.attachCards(lineup, "back", 196);
  CardGlow.play(lineup);
  const firstTraveler = nextTravelerId(0);
  if (firstTraveler) {
    Traveler.prepare();
    Traveler.preload(firstTraveler);
  }
  previewTimer = setTimeout(() => {
    if (mode === "preview")
      revealCard();
  }, 1000);
}
let unlockTimer, newTimer, showInfo, flashTexture;
function blockReveal(ms) {
  clearTimeout(unlockTimer);
  const canSkipToSummary = Boolean(batch && !batch.reward && batch.cards.length > 1);
  function setLocked(locked) {
    $("screenAction").setAttribute("aria-disabled", String(locked));
    $("skip").setAttribute("aria-disabled", String(locked && !canSkipToSummary));
  }
  setLocked(ms > 0);
  if (ms) unlockTimer = setTimeout(() => setLocked(false), ms);
}

function nextTravelerId(fromIndex) {
  if (!batch || batch.reward) return null;
  for (let i = fromIndex; i < batch.cards.length; i++) {
    const c = batch.cards[i], item = catalog.items[c.item];
    if (item.character) return c.item;
  }
  return null;
}

function nextReveal() {
  if (batch.reward) {
    const reward = batch.reward;
    finishBatch();
    receivedItem(reward);
    return;
  }
  if (++index < batch.cards.length) {
    revealCard();
    return;
  }
  if (batch.cards.length > 1) showSummary();
  else finishBatch();
}
function playRecruitVoice(card) {
  stopVoice();
  const voice = "vo_" + card.item + "_ui_" + (card.copiesBefore ? "gacha" : "gachaNew") + "_001_cn";
  if (sfxEnabled && RECRUIT_VOICES.includes(voice)) {
    voiceAudio = new Audio("assets/voices/" + voice + ".m4a");
    voiceAudio.play().catch(() => {});
  }
}
function fitTravelerLine(node) {
  node.classList.remove("compact");
  const lineHeight = parseFloat(getComputedStyle(node).lineHeight);
  // The text span has its natural layout height even when the nameplate is rotated.
  node.classList.toggle("compact", Math.round(node.firstElementChild.offsetHeight / lineHeight) > 3);
}

function appendTravelerLine(parent, text, cls) {
  const line = element("p", undefined, cls);
  line.append(element("span", text));
  parent.append(line);
  fitTravelerLine(line);
}

function refitTravelerLines() {
  $("reveal").querySelectorAll(".dialogue,.quote-text").forEach(fitTravelerLine);
}
window.addEventListener("resize", refitTravelerLines);
document.fonts.addEventListener("loadingdone", refitTravelerLines);

function revealCard(withIntro = true) {
  CardGlow.clear();
  DiscIntro.clear();
  RecruitParticles.clear();
  DiscCard.clear();
  Traveler.clear();
  clearTimeout(newTimer);
  clearTimeout(previewTimer);
  mode = "entrance";
  // Begin decoding the short title flash while the character or disc enters.
  if (!flashTexture) {
    flashTexture = image(path("ui", "reveal-flash"));
    flashTexture.decode().catch(() => {});
  }
  const card = batch.cards[index], item = catalog.items[card.item];
  if (withIntro) {
    musicTo(2);
    playRecruitVoice(card);
  }
  const line = (card.copiesBefore ? item.repeatLine : item.newLine)
                   ?.replaceAll("==RT==", "\n")
                   .replaceAll("==PLAYER_NAME==", "魔王");
  if (withIntro && item.star === 5 && (item.character || !card.copiesBefore)) {
    const box = $("reveal");
    box.hidden = false;
    box.replaceChildren();
    mode = "rare";
    box.style.backgroundImage = "url(" + path("ui", "bg_gacha_character_" + (item.character ? 1 : 5)) + ")";
    const effect = element("div", undefined, "rare-intro");
    const bg = image(path("ui", "bg_gacha_character_" + (item.character ? 1 : 5)));
    bg.className = item.character ? "quote-bg" : "disc-intro-bg";
    effect.append(bg);
    box.append(effect);
    if (item.character) {
      Traveler.prepare();
      Traveler.preload(card.item);
      RecruitParticles.attach(effect, "quoteBack");
      const circle = image(path("ui", "fx_ui_gacha_circle_2"));
      circle.className = "quote-circle";
      const strip = element("div", undefined, "quote-strip");
      effect.append(circle, strip);
      appendTravelerLine(strip, line, "quote-text");
      RecruitParticles.attach(effect, "quoteFront");
      const shutters = element("div", undefined, "quote-shutters");
      for (let i = 0; i < 8; i++) shutters.append(element("span"));
      effect.append(shutters);
    } else {
      RecruitParticles.attach(effect, "discIntro");
      const emblem = shinyGraphic("disc-emblem", "db_gacha_Outfit_common");
      const white = image(path("ui", "db_gacha_Outfit_common"));
      white.className = "disc-emblem-white";
      const unveil = element("div", undefined, "disc-unveil");
      const artwork = image(art(card.item), item.name);
      artwork.className = "disc-masked";
      const flashMask = element("span", undefined, "disc-masked");
      flashMask.append(element("span", undefined, "disc-mask-white"));
      unveil.append(artwork, flashMask);
      effect.append(emblem, white, unveil, element("div", undefined, "disc-flash"),
                    element("div", undefined, "disc-sweep"));
      DiscIntro.start(unveil, artwork);
    }
    cue(item.character ? "ui_recuit_gacha_SSR_glass" : "ui_recuit_gacha_disk_SSR_glass");
    blockReveal(500);
    previewTimer = setTimeout(() => {
      if (mode === "rare")
        revealCard(false);
    }, item.character ? 1700 : 2700);
    return;
  }
  const kind = item.character ? (item.star === 5 ? "SSR_show" : "SR_long") :
                                (item.star === 5     ? "disk_SSR_show" :
                                     item.star === 4 ? "disk_SR_show" :
                                                       "N");
  cue("ui_recuit_gacha_" + kind);
  const box = $("reveal");
  box.hidden = false;
  box.replaceChildren();
  box.style.backgroundImage = "url(\"" + path("ui", "bg_gacha_character_" + item.star) + "\")";
  if (item.character) {
    const backdrop = image(path("backdrops", item.revealBackdrop));
    backdrop.className = "traveler-backdrop";
    const backdropWidth = globalThis.WEB_CONFIG?.backdropWidths?.[item.revealBackdrop];
    if (backdropWidth) {
      backdrop.style.width = "calc(" + backdropWidth * 1.5 + " * var(--unit))";
    } else {
      const sizeBackdrop = () => backdrop.style.width = "calc(" + backdrop.naturalWidth * 1.5 + " * var(--unit))";
      backdrop.onload = sizeBackdrop;
      if (backdrop.naturalWidth) sizeBackdrop();
    }
    box.append(backdrop);
    const tier = batch.reward ? 4 : item.star;
    const actor = element("div", undefined, "traveler-actor star-" + tier);
    const standing = available.figures.has(String(card.item));
    const figureSrc = standing ? path("figures", card.item) : art(card.item);
    const lazyFigure = Boolean(globalThis.WEB_CONFIG?.lazyFigure) &&
        typeof RECRUIT_TRAVELERS !== "undefined" &&
        RECRUIT_TRAVELERS.includes(card.item) &&
        !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const artwork = lazyFigure ? element("img") : image(figureSrc, item.name);
    if (lazyFigure) {
      artwork.alt = item.name;
      artwork.decoding = "async";
      artwork.hidden = true;
    }
    artwork.className = standing ? "card-art standing" : "card-art";
    if (standing) {
      const [x, y, width, height, pivotX, pivotY] = FIGURE_LAYOUT[card.item];
      actor.style.transformOrigin = "calc(50% + " + pivotX + " * var(--unit)) calc(50% + " + pivotY + " * var(--unit))";
      artwork.style.left = "calc(50% + " + x + " * var(--unit))";
      artwork.style.top = "calc(50% + " + y + " * var(--unit))";
      artwork.style.width = "calc(" + width + " * var(--unit))";
      artwork.style.height = "calc(" + height + " * var(--unit))";
    }
    RecruitParticles.attach(box, "traveler" + tier);
    actor.append(artwork);
    box.append(actor);
    box.append(element("div", undefined, "traveler-ring star-" + tier));
    if (tier === 4)
      box.append(element("div", undefined, "traveler-entry-white"));
    const playing = batch, currentIndex = index;
    Traveler.start(card.item, artwork).then(ok => {
      if (batch !== playing || index !== currentIndex || (mode !== "entrance" && mode !== "card")) return;
      if (!ok) {
        if (lazyFigure) {
          artwork.hidden = false;
          if (!artwork.getAttribute("src")) artwork.src = figureSrc;
        }
        return;
      }
      const upcoming = nextTravelerId(currentIndex + 1);
      if (upcoming) Traveler.preload(upcoming);
    });
  } else {
    const backdrop = image(art(card.item));
    backdrop.className = "disc-backdrop";
    box.append(backdrop);
    RecruitParticles.attach(box, "disc" + item.star);
    box.append(DiscCard.create(item, art(card.item)));
    const upcoming = nextTravelerId(index + 1);
    if (upcoming) Traveler.preload(upcoming);
  }
  blockReveal(item.character ? 1200 : 500);
  showInfo = () => {
    clearTimeout(previewTimer);
    mode = "card";
    if (batch.reward) playRecruitVoice(card);
    blockReveal(1000);
    showRevealInfo(box, item, card, line);
    if (!card.copiesBefore) newTimer = setTimeout(() => cue("ui_recuit_gacha_new"), 400);
  };
  previewTimer = setTimeout(showInfo, item.character && (item.star === 4 || batch.reward) ? 1200 : 600);
}
function showRevealInfo(box, item, card, line) {
  const info = element("div", undefined, "reveal-info");
  const plate = item.character ? "zs_gacha_name" : "zs_gacha_name_outfit";
  const bg = image(path("ui", plate)), accent = image(path("ui", plate + "_" + item.star));
  bg.className = "reveal-plate";
  accent.className = "reveal-accent";
  const title = element("div", undefined, "reveal-title");
  const heading = element("h2", item.name);
  heading.style.setProperty("--name-size", Math.min(130, 840 / [...item.name].length));
  const stars = image(path("ui", "rare_character_gacha_" + item.star), item.star + "星");
  stars.className = "reveal-stars";
  title.append(stars, heading);
  if (!card.copiesBefore) {
    const badge = shinyGraphic("reveal-new", "reveal-new", "首次获得");
    title.append(badge);
  }
  const flash = element("div", undefined, "reveal-flash");
  info.append(bg, accent, flash, title);
  RecruitParticles.attach(info, "title");
  box.append(info);
  if (line) appendTravelerLine(info, line, "dialogue");
  if (batch.reward) return;
  if (card.extras.length) box.append(revealTip("获得道具", ...card.extras[0], "reward-tip"));
  const give = Object.entries(JSON.parse(catalog.storage[pool.StorageId].GiveItems || "{}"))[0];
  if (give) box.append(revealTip("卡池赠送", ...give, "gift-tip"));
}
let summaryTimer, summaryReadyAt;
function settleSummary() {
  clearTimeout(summaryTimer);
  summaryReadyAt = performance.now() + 500;
  $("summary").classList.add("settled");
  const close = $("summary").querySelector(".summary-close");
  close.disabled = true;
  summaryTimer = setTimeout(() => { close.disabled = false; }, 500);
  if ($("summary").querySelector(".converted"))
    cue("ui_recuit_gacha_result_crystal");
}

function advanceSummary() {
  if (summaryReadyAt === null) {
    ResultBeams.clear();
    $("summary").classList.add("jumped");
    const lineup = $("summary").querySelector(".cards");
    if (lineup) RecruitParticles.jump(lineup);
    settleSummary();
  }
  else if (performance.now() >= summaryReadyAt)
    finishBatch();
}

function showSummary() {
  CardGlow.clear();
  DiscIntro.clear();
  RecruitParticles.clear();
  clearTimeout(newTimer);
  blockReveal(0);
  DiscCard.clear();
  Traveler.clear();
  Traveler.clearPreload();
  clearTimeout(previewTimer);
  stopVideo();
  stopVoice();
  RecruitAudio.clearEffects();
  cue("ui_recuit_gacha_result");
  mode = "summary";
  $("reveal").hidden = true;
  $("reveal").replaceChildren();
  $("skip").hidden = true;
  const box = $("summary");
  box.hidden = false;
  box.replaceChildren();
  box.style.backgroundImage = "url(\"" + path("ui", "bg_gacha_result") + "\")";
  box.classList.remove("settled", "jumped");
  summaryReadyAt = null;
  let delay = 0;
  const lineup = element("div", undefined, "cards");
  RecruitParticles.attach(box, "summary");
  const vouchers = new Map();
  for (const card of batch.cards) {
    const item = catalog.items[card.item];
    const b = button("", e => ItemDetails.open(card.item, e.currentTarget), "result-card");
    b.classList.toggle("traveler", item.character);
    b.dataset.clip = (item.character ? "rtChar" : "outfit") + item.star;
    b.setAttribute("aria-label", item.name + " · " + item.star + "星");
    b.title = item.name;
    b.style.setProperty("--delay", delay + "s");
    const frameName = "db_gacha_" + (item.character ? "character" : "Outfit") + "_" + item.star;
    const frame = element("span", undefined, "result-frame");
    frame.style.backgroundImage = "url(" + path("ui", frameName) + ")";
    const strip = item.character ? item.icon.replace(/_XXL$/, "_GC") : item.icon + "_gacha";
    frame.append(image(available.icons.has(strip) ? path("icons", strip) : icon(card.item)));
    const ornament = image(path("ui", item.character ? "zs_gacha_character_" + item.star : "zs_gacha_Outfit"));
    ornament.className = "ornament";
    const stars = image(path("ui", "rare_character_gacha_" + item.star), item.star + "星");
    stars.className = "stars";
    b.append(cardGlow(item.star, "result", delay));
    delay += item.star === 5 ? .35 : .1;
    const white = element("span", undefined, "result-white");
    b.append(frame, ornament, white);
    if (!card.copiesBefore) {
      const badge = image(path("ui", "result-new"), "首次获得");
      badge.className = "new";
      b.append(badge);
    }
    const [fragment] = catalog.conversions[card.item];
    for (const [id, qty] of card.extras) {
      if (id === fragment) {
        const converted = element("span", undefined, "converted");
        converted.dataset.tier = catalog.items[id].star;
        converted.append(image(icon(id), catalog.items[id].name));
        if (item.character) converted.append(element("small", "×" + qty));
        b.append(element("span", undefined, "conversion-point"), converted);
      } else {
        vouchers.set(id, (vouchers.get(id) || 0) + qty);
      }
    }
    b.append(stars);
    if (item.star > 3)
      b.addEventListener("animationstart", e => {
        if (e.target === b && mode === "summary")
          cue("ui_recuit_gacha_result_" + (item.star === 5 ? "SSR" : "SR"));
      });
    lineup.append(b);
  }
  box.append(lineup);
  RecruitParticles.attachCards(lineup, "result", 204);
  CardGlow.play(lineup);
  ResultBeams.play(lineup);
  const loot = element("div", undefined, "gifts");
  if (vouchers.size || batch.gifts.length) loot.append(element("b", "获得道具"));
  for (const [id, qty] of [...vouchers, ...batch.gifts]) {
    const entry = element("span");
    entry.title = catalog.items[id].name;
    entry.append(image(icon(id), entry.title), element("small", "×" + qty));
    loot.append(entry);
  }
  const topClose = button("", advanceSummary, "summary-top");
  topClose.setAttribute("aria-label", "继续");
  const bottomClose = button("", advanceSummary, "summary-close");
  bottomClose.setAttribute("aria-label", "点击继续");
  box.append(loot, topClose, bottomClose);
  summaryTimer = setTimeout(settleSummary, delay * 1000);
  $("screenAction").hidden = true;
}
function finishBatch() {
  if (mode !== "movie") {
    CardGlow.clear();
    DiscIntro.clear();
    ResultBeams.clear();
    Traveler.clear();
    Traveler.clearPreload();
  }
  RecruitParticles.clear();
  clearTimeout(newTimer);
  blockReveal(0);
  DiscCard.clear();
  clearTimeout(summaryTimer);
  stopVoice();
  clearTimeout(previewTimer);
  stopVideo();
  mode = "home";
  revealingBatch = null;
  RecruitAudio.clearEffects();
  batch = null;
  $("home").inert = false;
  $("theater").hidden = true;
  $("reveal").replaceChildren();
  $("summary").replaceChildren();
  CoverMotion.resume();
  homeParticles();
  musicTo(0);
  refresh();
}
function advance() {
  if (mode === "movie") {
    if (resumeMovie) {
      resumeMovie = false;
      $("movie")
          .play()
          .then(() => {
            $("gesture").hidden = videoStage !== "door";
            $("gesture").textContent = "滑动开启";
          })
          .catch(() => {
            resumeMovie = true;
          });
      return;
    }
    if (videoStage === "door")
      doorEnd();
  } else if (mode === "rare" || mode === "entrance" || mode === "card") {
    if ($("screenAction").getAttribute("aria-disabled") === "true") return;
    if (mode === "rare") revealCard(false);
    else if (mode === "entrance") showInfo();
    else nextReveal();
  }
}
$("screenAction").onclick = e => {
  if (e.detail && (draggedDisc || e.pointerType === "touch" ||
      (!e.pointerType && performance.now() - lastTouchUp < 600))) return;
  if (mode === "movie" && videoStage === "door" && !resumeMovie && e.detail)
    return;
  advance();
};
let down = null, draggedDisc = false, lastTouchUp = -Infinity;
// A touch release can replace the theater with a dialog before the browser sends
// its click. Consume that same gesture even when the new dialog is its target.
let consumedTouch = false;
document.addEventListener("pointerdown", () => { consumedTouch = false; }, true);
document.addEventListener("click", e => {
  if (consumedTouch && e.detail && performance.now() - lastTouchUp < 600) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  consumedTouch = false;
}, true);
$("screenAction").onpointerdown = e => {
  draggedDisc = false;
  down = [e.clientX, e.clientY];
};
$("screenAction").onpointermove = e => {
  if (mode !== "card" && mode !== "entrance") return;
  DiscCard.move(e.clientX, e.clientY);
  if (down && DiscCard.contains(...down) && Math.hypot(e.clientX-down[0], e.clientY-down[1]) > 6)
    draggedDisc = true;
};
$("screenAction").onpointerleave = DiscCard.recenter;
$("screenAction").onpointercancel = () => {
  down = null;
  DiscCard.recenter();
};
$("screenAction").onpointerup = e => {
  if (e.pointerType !== "mouse") DiscCard.recenter();
  if (!down || !e.isPrimary) return;
  const swipe = Math.abs(e.clientX - down[0]) >= 100 * Math.min(innerWidth / 1920, innerHeight / 1080);
  down = null;
  if (e.pointerType === "touch") {
    lastTouchUp = performance.now();
    consumedTouch = true;
  }
  if (mode === "movie" && videoStage === "door" && !resumeMovie) {
    if (swipe) doorEnd();
  } else if (e.pointerType === "touch" && !draggedDisc) {
    advance();
  }
};
$("skip").onclick = () => {
  if ($("skip").getAttribute("aria-disabled") === "true") return;
  if (mode === "movie") {
    startReveal();
    return;
  }
  if (batch && !batch.reward && batch.cards.length > 1 &&
      (mode === "preview" || mode === "rare" || mode === "entrance" || mode === "card")) {
    showSummary();
    return;
  }
  advance();
};
document.addEventListener("keydown", e => {
  if ($("itemDetail").open || $("panel").open) return;
  if (mode === "records") {
    if (e.key === "Escape" && !e.repeat) {
      e.preventDefault();
      if (typeof Records === "undefined" || !Records.handleEscape()) closeRecords();
    }
    return;
  }
  if (mode === "home" || e.repeat || (e.key !== "Escape" && e.key !== " "))
    return;
  e.preventDefault();
  if (mode === "summary")
    advanceSummary();
  else if (e.key === "Escape")
    $("skip").click();
  else
    advance();
});
async function begin(count) {
  if (busy || mode !== "home" || $("panel").open || ($("changelogModal") && !$("changelogModal").hidden))
    return;
  if ($("welcomeNotice") && !$("welcomeNotice").hidden) $("welcomeNotice").hidden = true;
  busy = true;
  try {
    const rate = customRate(pool);
    batch = await Save.transact(state => Recruitment.draw(state, pool, count, Math.random, Date.now(), rate));
    channel?.postMessage("draw");
    startMovie();
  } catch {
    localError();
  } finally {
    busy = false;
  }
}
for (const b of document.querySelectorAll(".pull")) b.onclick = () => begin(Number(b.dataset.draw));
