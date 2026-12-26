"use strict";
// Global recruitment records view — modeled on StellaSora CN in-game UI.
const Records = (() => {
  const catalog = RECRUIT;
  const pkg = Recruitment.packageItems;
  const poolById = new Map(catalog.pools.map(p => [p.Id, p]));
  const featuredCache = new Map();
  const fiveUpCache = new Map();

  for (const p of catalog.pools) {
    featuredCache.set(p.Id, new Set([...pkg(p.ATypeUpPkg), ...pkg(p.BTypeUpPkg), ...pkg(p.AHistoryUpTypePKg)]));
    fiveUpCache.set(p.Id, new Set(pkg(p.ATypeUpPkg)));
  }

  const allTravelers = Object.entries(catalog.items)
      .filter(([, it]) => it.character)
      .map(([id, it]) => ({id: Number(id), ...it}));
  const allDiscs = Object.entries(catalog.items)
      .filter(([, it]) => !it.character && String(it.icon || "").startsWith("outfit_"))
      .map(([id, it]) => ({id: Number(id), ...it}));

  const PAGE_SIZE = 20;
  const GROUP_ORDER = [1, 2, 3, 4, 6];

  let root = null;
  let host = null;
  let data = null;
  let syncToken = 0;
  let flashTimer = 0;
  let isOpen = false;
  let refs = null;
  let confirmEl = null;
  let clearing = false;

  const ui = {
    tab: "overview",
    five: {group: "all", order: "desc"},
    log: {group: "all", pool: "all", star: "all", kind: "all", onlyUp: false, onlyNew: false, query: "", page: 1},
    pools: {group: "all", onlyPulled: true, sort: "recent"},
    collection: {sub: "traveler", star: "all", owned: "all", sort: "rarity"}
  };

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  }

  function img(src, alt = "", cls = "") {
    const node = document.createElement("img");
    node.src = src;
    node.alt = alt;
    node.loading = "lazy";
    if (cls) node.className = cls;
    return node;
  }

  function btn(text, onClick, cls = "") {
    const node = el("button", text, cls);
    node.type = "button";
    node.onclick = onClick;
    return node;
  }

  function svgIcon(viewBox, pathD, cls = "") {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("aria-hidden", "true");
    if (cls) svg.setAttribute("class", cls);
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", pathD);
    p.setAttribute("fill", "currentColor");
    svg.append(p);
    return svg;
  }

  function iconPath(item) {
    return "assets/icons/" + item.icon + ".webp";
  }

  function portraitPath(item) {
    if (item.character) return "assets/icons/head_" + item.id + "01_GC.webp";
    return iconPath(item);
  }

  function uiPath(name) {
    return "assets/ui/" + name + ".webp";
  }

  function fmtTime(at) {
    if (!at) return "—";
    const d = new Date(at);
    const pad = n => String(n).padStart(2, "0");
    return d.getFullYear() + "/" + pad(d.getMonth() + 1) + "/" + pad(d.getDate()) +
        " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function fmtPct(part, total) {
    if (!total) return "0.00%";
    return (part * 100 / total).toFixed(2) + "%";
  }

  function fmtAvg(total, count) {
    if (!count) return "—";
    return (total / count).toFixed(1) + " 抽";
  }

  function hardCapForGroup(groupId) {
    const storage = catalog.storage[groupId];
    if (!storage) return 160;
    const curve = catalog.curves[storage.ATypeGroup];
    return curve ? Object.keys(curve).length : 160;
  }

  function luckTier(cost, cap) {
    if (cost <= Math.round(cap * 0.35)) return "lucky";
    if (cost > Math.round(cap * 0.75)) return "hard";
    return "normal";
  }

  function playClick() {
    host?.cue?.("ui_recuit_gacha_click");
  }

  function samplePoolForGroup(groupId) {
    const hidden = host?.hiddenPools || new Set([1001]);
    return catalog.pools.find(p => p.StorageId === groupId && p.ATypeUpPkg && !hidden.has(p.Id)) ||
        catalog.pools.find(p => p.StorageId === groupId && !hidden.has(p.Id)) ||
        catalog.pools.find(p => p.StorageId === groupId) || null;
  }

  function applyGroupRates(groupStat) {
    if (!groupStat) return;
    const sample = samplePoolForGroup(groupStat.id);
    const resolved = sample ? Recruitment.resolveRates(sample, host?.customRate?.(sample)) : null;
    groupStat.baseCap = hardCapForGroup(groupStat.id);
    groupStat.cap = resolved ? resolved.highPity : groupStat.baseCap;
    groupStat.upCap = resolved && resolved.upPity ? resolved.upPity : (groupStat.storage?.AUpGuaranteeTimes || null);
    groupStat.pityDisabled = Boolean(resolved?.pityDisabled);
  }

  // Single-pass O(N) analytics over player state + ascending history rows
  function analyze(playerState, rawHistory) {
    const state = playerState || Recruitment.newState();
    const hidden = host?.hiddenPools || new Set([1001]);
    const rows = [...(rawHistory || [])].sort((a, b) => (a.seq || 0) - (b.seq || 0));

    const visibleGroupSet = new Set(
        catalog.pools.filter(p => !hidden.has(p.Id)).map(p => p.StorageId));
    for (const [sid, g] of Object.entries(state.groups || {})) {
      if (g && (g.sinceHigh || g.sinceTarget || g.sinceFour)) visibleGroupSet.add(Number(sid));
    }
    for (const r of rows) {
      if (catalog.storage[r.group]) visibleGroupSet.add(Number(r.group));
    }
    const groupIds = [...visibleGroupSet].sort((a, b) => {
      const ia = GROUP_ORDER.indexOf(a), ib = GROUP_ORDER.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a - b;
    });

    const groups = new Map();
    for (const sid of groupIds) {
      const storage = catalog.storage[sid];
      const live = state.groups?.[sid] || Recruitment.groupState();
      const groupStat = {
        id: sid,
        name: storage ? storage.Name : "分组 " + sid,
        storage,
        baseCap: hardCapForGroup(sid),
        cap: hardCapForGroup(sid),
        upCap: storage?.AUpGuaranteeTimes || null,
        pityDisabled: false,
        live,
        total: 0,
        stars: {3: 0, 4: 0, 5: 0},
        upChecks: 0,
        upHits: 0,
        fiveStars: [],
        lastAt: 0
      };
      applyGroupRates(groupStat);
      groups.set(sid, groupStat);
    }

    const poolsMap = new Map();
    for (const p of catalog.pools) {
      if (hidden.has(p.Id) && !state.pools?.[p.Id]?.total) continue;
      poolsMap.set(p.Id, {
        pool: p,
        groupId: p.StorageId,
        total: 0,
        stars: {3: 0, 4: 0, 5: 0},
        fiveCounts: new Map(),
        lastAt: 0,
        progress: state.pools?.[p.Id] || Recruitment.poolState(),
        milestones: Recruitment.milestones(p)
      });
    }

    const pityRun = new Map();
    const entriesAsc = [];
    const fiveStarsAsc = [];
    const global = {
      total: 0,
      stars: {3: 0, 4: 0, 5: 0},
      travelerCount: 0,
      discCount: 0,
      upChecks: 0,
      upHits: 0,
      lastAt: 0,
      pulledPoolIds: new Set()
    };

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const item = catalog.items[row.item];
      if (!item) continue;
      const pool = poolById.get(row.pool);
      const gid = Number(row.group || pool?.StorageId || 0);
      const groupStat = groups.get(gid);
      const star = item.star || 3;

      if (pool && !poolsMap.has(pool.Id)) {
        poolsMap.set(pool.Id, {
          pool,
          groupId: pool.StorageId,
          total: 0,
          stars: {3: 0, 4: 0, 5: 0},
          fiveCounts: new Map(),
          lastAt: 0,
          progress: state.pools?.[pool.Id] || Recruitment.poolState(),
          milestones: Recruitment.milestones(pool)
        });
      }
      const poolStat = pool ? poolsMap.get(pool.Id) : null;

      const since = (pityRun.get(gid) || 0) + 1;
      const isUp = pool ? featuredCache.get(pool.Id)?.has(row.item) : false;
      const hasFiveUp = Boolean(pool?.ATypeUpPkg);
      const isFiveUp = star === 5 && hasFiveUp && (fiveUpCache.get(pool.Id)?.has(row.item) || false);
      const isOffBanner = star === 5 && hasFiveUp && !isFiveUp;
      const isStandardFive = star === 5 && !hasFiveUp;
      const cap = groupStat ? groupStat.baseCap : 160;

      let pityCost = null;
      if (star === 5) {
        pityCost = since;
        pityRun.set(gid, 0);
      } else {
        pityRun.set(gid, since);
      }

      const entry = {
        seq: row.seq || i + 1,
        index: i + 1,
        poolId: row.pool,
        poolName: pool ? pool.Name : "未知卡池 #" + row.pool,
        groupId: gid,
        groupName: groupStat ? groupStat.name : "其他",
        itemId: row.item,
        item,
        star,
        isCharacter: Boolean(item.character),
        isUp: Boolean(isUp),
        isFiveUp,
        isOffBanner,
        isStandardFive,
        isNew: row.copiesBefore === 0,
        pityCost,
        cap,
        tier: pityCost !== null ? luckTier(pityCost, cap) : null,
        at: row.at || 0
      };

      entriesAsc.push(entry);
      global.total++;
      global.stars[star] = (global.stars[star] || 0) + 1;
      if (entry.isCharacter) global.travelerCount++;
      else global.discCount++;
      if (entry.at > global.lastAt) global.lastAt = entry.at;
      if (pool) global.pulledPoolIds.add(pool.Id);

      if (groupStat) {
        groupStat.total++;
        groupStat.stars[star] = (groupStat.stars[star] || 0) + 1;
        if (entry.at > groupStat.lastAt) groupStat.lastAt = entry.at;
      }

      if (poolStat) {
        poolStat.total++;
        poolStat.stars[star] = (poolStat.stars[star] || 0) + 1;
        if (entry.at > poolStat.lastAt) poolStat.lastAt = entry.at;
      }

      if (star === 5) {
        fiveStarsAsc.push(entry);
        if (groupStat) groupStat.fiveStars.push(entry);
        if (poolStat) {
          poolStat.fiveCounts.set(row.item, (poolStat.fiveCounts.get(row.item) || 0) + 1);
        }
        if (hasFiveUp) {
          global.upChecks++;
          if (isFiveUp) global.upHits++;
          if (groupStat) {
            groupStat.upChecks++;
            if (isFiveUp) groupStat.upHits++;
          }
        }
      }
    }

    const entriesDesc = entriesAsc.slice().reverse();
    const fiveStarsDesc = fiveStarsAsc.slice().reverse();

    const ownedMap = state.owned || {};
    const giftsList = Object.entries(state.gifts || {})
        .filter(([, qty]) => qty > 0)
        .map(([id, qty]) => ({id: Number(id), qty, item: catalog.items[id]}))
        .filter(g => g.item)
        .sort((a, b) => (b.item.star || 0) - (a.item.star || 0) || b.qty - a.qty || a.id - b.id);

    const travelersOwned = allTravelers.filter(t => (ownedMap[t.id] || 0) > 0).length;
    const discsOwned = allDiscs.filter(d => (ownedMap[d.id] || 0) > 0).length;

    return {
      state,
      global,
      groupIds,
      groups,
      poolsMap,
      entriesDesc,
      fiveStarsDesc,
      fiveStarsAsc,
      ownedMap,
      travelersOwned,
      discsOwned,
      giftsList
    };
  }

  // In-game shell: top circular return + navy slanted title flag + left pill/flag nav + framed white canvas
  function mountShell() {
    root.replaceChildren();

    // Top bar (div[role=banner] avoids homepage global <header>/<h1> rules in style.css)
    const header = el("div", undefined, "rec-header");
    header.setAttribute("role", "banner");
    const headerInner = el("div", undefined, "rec-header-inner");

    const navCluster = el("div", undefined, "rec-nav-cluster");

    // Signature circular white-with-navy-border back button
    const backBtn = btn("", () => host?.close?.(), "rec-back-btn");
    backBtn.setAttribute("aria-label", "返回招募主页");
    backBtn.title = "返回招募主页 (Esc)";
    backBtn.append(svgIcon(
        "0 0 24 24",
        "M9.4 5.2L3.6 10l5.8 4.8v-2.9h4.1c2.1 0 3.7 1.3 3.7 3.1 0 1.7-1.5 3-3.6 3H8.5a1.6 1.6 0 0 0 0 3.2h5.2c4 0 7-2.6 7-6.2 0-3.7-3-6.4-7.1-6.4H9.4V5.2z",
        "rec-back-svg"));

    // Signature slanted deep-navy title flag with location-pin style emblem
    const titleFlag = el("div", undefined, "rec-title-flag");
    titleFlag.append(
        svgIcon(
            "0 0 24 24",
            "M12 2.4c-3.9 0-7 3.1-7 6.9 0 4.9 5.9 11.4 6.5 12 .3.3.8.3 1.1 0 .6-.6 6.4-7.1 6.4-12 0-3.8-3.1-6.9-7-6.9zm0 9.6a2.7 2.7 0 1 1 0-5.4 2.7 2.7 0 0 1 0 5.4z",
            "rec-pin-svg"),
        el("h2", "招募记录总览", "rec-page-title"));

    // Companion slanted navy auxiliary block (audio switch, echoes the top-bar home block)
    const audioBtn = btn("", () => host?.toggleAudio?.(audioBtn), "rec-audio-btn");
    audioBtn.id = "recordsAudioSwitch";
    audioBtn.setAttribute("aria-haspopup", "true");
    audioBtn.setAttribute("aria-expanded", "false");
    audioBtn.setAttribute("aria-controls", "audioMenu");
    audioBtn.innerHTML = `<svg class="rec-audio-svg" viewBox="0 0 24 24" aria-hidden="true"><g class="audio-glyph"><path d="M9.6 16.7V6.6l9.6-2.1v10.2" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.6 6.5l11.6-2.5v3.1L8.6 9.6z" fill="currentColor"/><ellipse cx="7.1" cy="17.3" rx="3" ry="2.3" transform="rotate(-18 7.1 17.3)" fill="currentColor"/><ellipse cx="16.7" cy="15.2" rx="3" ry="2.3" transform="rotate(-18 16.7 15.2)" fill="currentColor"/></g><path class="audio-star" d="M4.6 4.4l.75 2.05L7.4 7.2l-2.05.75L4.6 10l-.75-2.05L1.8 7.2l2.05-.75z"/><path class="audio-slash-bg" d="M4.2 4.2l15.6 15.6"/><path class="audio-slash" d="M4.2 4.2l15.6 15.6"/></svg>`;

    navCluster.append(backBtn, titleFlag, audioBtn);

    // Right header cluster: slanted sync status + clear history icon button
    const headerRight = el("div", undefined, "rec-header-right");

    const syncPill = el("div", undefined, "rec-sync-pill");
    const syncDot = el("span", undefined, "rec-sync-dot");
    syncDot.setAttribute("aria-hidden", "true");
    const syncText = el("span", "实时同步 · 共 0 抽");
    syncPill.append(syncDot, syncText);

    const clearBtn = btn("", () => openClearConfirm(), "rec-clear-btn");
    clearBtn.id = "recordsClearBtn";
    clearBtn.setAttribute("aria-label", "清空抽卡历史");
    clearBtn.title = "清空抽卡历史";
    clearBtn.append(svgIcon(
        "0 0 24 24",
        "M9 3.5h6l1 1.5h4a1 1 0 1 1 0 2h-1.1l-.9 12.2A2.5 2.5 0 0 1 15.5 21.5h-7A2.5 2.5 0 0 1 6 19.2L5.1 7H4a1 1 0 1 1 0-2h4l1-1.5zm-.9 3.5.8 12a.6.6 0 0 0 .6.5h5a.6.6 0 0 0 .6-.5l.8-12H8.1zm2.1 2.5a1 1 0 0 1 1 1v6a1 1 0 1 1-2 0v-6a1 1 0 0 1 1-1zm3.6 0a1 1 0 0 1 1 1v6a1 1 0 1 1-2 0v-6a1 1 0 0 1 1-1z",
        "rec-trash-svg"));

    headerRight.append(syncPill, clearBtn);

    headerInner.append(navCluster, headerRight);
    header.append(headerInner);

    // Two-column workspace (left pill/flag sidebar on desktop, top pill strip on mobile + framed white board)
    const workspace = el("div", undefined, "rec-workspace");

    const sideNav = el("nav", undefined, "rec-side-nav");
    sideNav.setAttribute("role", "tablist");
    sideNav.setAttribute("aria-label", "抽卡记录分区");

    const tabDefs = [
      {id: "overview", label: "总览与保底"},
      {id: "five", label: "五星分析", badge: true},
      {id: "log", label: "抽卡流水", badge: true},
      {id: "pools", label: "卡池汇总", badge: true},
      {id: "collection", label: "获得与图鉴"},
      {id: "rates", label: "概率调节"}
    ];
    const tabBtns = new Map();
    const tabBadges = new Map();

    for (const def of tabDefs) {
      const b = btn("", () => {
        if (ui.tab === def.id) return;
        playClick();
        ui.tab = def.id;
        updateTabSelection();
        renderActiveTab(true);
      }, "rec-tab");
      b.setAttribute("role", "tab");
      b.dataset.tab = def.id;
      b.append(el("span", def.label, "rec-tab-label"));
      if (def.badge) {
        const badge = el("span", "0", "rec-tab-badge");
        b.append(badge);
        tabBadges.set(def.id, badge);
      }
      sideNav.append(b);
      tabBtns.set(def.id, b);
    }

    // Framed white board (echoes Traveler/Disc list white board with thick navy top cap & cyan scrollbar)
    const board = el("div", undefined, "rec-board");
    const scroll = el("div", undefined, "rec-scroll");
    const main = el("div", undefined, "rec-main");
    main.setAttribute("role", "tabpanel");
    scroll.append(main);
    board.append(scroll);

    workspace.append(sideNav, board);
    root.append(header, workspace);

    refs = {
      syncPill, syncText, clearBtn, backBtn, tabBtns, tabBadges, scroll, main,
      logResultsHost: null, logGroupSelect: null, logPoolSelect: null
    };
    host?.syncAudio?.();
    updateTabSelection();
  }

  function updateTabSelection() {
    if (!refs) return;
    for (const [id, b] of refs.tabBtns) {
      b.setAttribute("aria-selected", String(ui.tab === id));
    }
  }

  function hasAnyLocalData() {
    if (!data) return false;
    return data.global.total > 0 ||
        Object.values(data.ownedMap || {}).some(v => v > 0) ||
        data.giftsList.length > 0;
  }

  function updateHeaderAndBadges(flashed = false) {
    if (!refs || !data) return;
    refs.tabBadges.get("five").textContent = String(data.global.stars[5] || 0);
    refs.tabBadges.get("log").textContent = String(data.global.total);
    refs.tabBadges.get("pools").textContent = String(data.global.pulledPoolIds.size);
    const hasData = hasAnyLocalData();
    refs.clearBtn.disabled = !hasData;
    refs.clearBtn.title = hasData ? "清空抽卡历史" : "暂无可清空的记录";

    refs.syncText.textContent = flashed
        ? "已从其他标签页同步 · 共 " + data.global.total + " 抽"
        : "实时同步 · 共 " + data.global.total + " 抽";

    if (flashed) {
      refs.syncPill.classList.add("is-flashing");
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => {
        if (!refs || !data) return;
        refs.syncPill.classList.remove("is-flashing");
        refs.syncText.textContent = "实时同步 · 共 " + data.global.total + " 抽";
      }, 2600);
    }
  }

  function closeClearConfirm(restoreFocus = true) {
    if (!confirmEl) return;
    confirmEl.remove();
    confirmEl = null;
    if (restoreFocus && isOpen && root && !root.hidden) {
      (refs?.clearBtn?.disabled ? refs?.backBtn : refs?.clearBtn)?.focus({preventScroll: true});
    }
  }

  function openClearConfirm() {
    if (!isOpen || !root || confirmEl || clearing || !hasAnyLocalData()) return;
    playClick();

    const backdrop = el("div", undefined, "rec-confirm-backdrop");
    backdrop.onclick = e => {
      if (e.target === backdrop && !clearing) {
        playClick();
        closeClearConfirm(true);
      }
    };

    const dialog = el("div", undefined, "rec-confirm-dialog");
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "recConfirmTitle");

    // Official cyan halftone header strip (modeled on Announcement modal)
    const head = el("div", undefined, "rec-confirm-head");
    const headTitle = el("div", undefined, "rec-confirm-title-wrap");
    headTitle.append(
        svgIcon(
            "0 0 24 24",
            "M12 2.5 1.8 20.2a1.3 1.3 0 0 0 1.1 2h18.2a1.3 1.3 0 0 0 1.1-2L12 2.5zm0 5.7c.7 0 1.2.5 1.2 1.2v4.8a1.2 1.2 0 1 1-2.4 0V9.4c0-.7.5-1.2 1.2-1.2zm0 9.6a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8z",
            "rec-warn-svg"),
        el("h3", "清空抽卡历史", "rec-confirm-title"));
    headTitle.lastChild.id = "recConfirmTitle";

    const closeX = btn("", () => {
      if (clearing) return;
      playClick();
      closeClearConfirm(true);
    }, "rec-confirm-x");
    closeX.setAttribute("aria-label", "关闭确认弹窗");
    closeX.append(svgIcon(
        "0 0 24 24",
        "M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4 6.4 5z",
        "rec-x-svg"));

    head.append(headTitle, closeX);

    const body = el("div", undefined, "rec-confirm-body");
    body.append(
        el("p", "确定要清空本地全部抽卡记录吗？", "rec-confirm-lead"),
        el("p",
            "将同时清空当前共 " + data.global.total + " 条招募流水，以及所有保底计数、卡池进度、图鉴持有数与转化返还记录。此操作不可恢复。",
            "rec-confirm-desc"));

    const foot = el("div", undefined, "rec-confirm-foot");
    const cancelBtn = btn("取消", () => {
      if (clearing) return;
      playClick();
      closeClearConfirm(true);
    }, "rec-pill rec-confirm-cancel");

    const okBtn = btn("确认清空", async () => {
      if (clearing) return;
      clearing = true;
      cancelBtn.disabled = okBtn.disabled = closeX.disabled = true;
      okBtn.textContent = "清空中…";
      playClick();
      try {
        const fresh = await host.clearHistory();
        Object.assign(ui.five, {group: "all"});
        Object.assign(ui.log, {
          group: "all", pool: "all", star: "all", kind: "all",
          onlyUp: false, onlyNew: false, query: "", page: 1
        });
        Object.assign(ui.pools, {group: "all"});
        closeClearConfirm(false);
        await loadAndRender(fresh, false, true);
        refs?.backBtn?.focus({preventScroll: true});
      } catch {
        host?.localError?.();
        closeClearConfirm(true);
      } finally {
        clearing = false;
      }
    }, "rec-btn-danger");

    foot.append(cancelBtn, okBtn);
    dialog.append(head, body, foot);
    backdrop.append(dialog);
    root.append(backdrop);
    confirmEl = backdrop;
    cancelBtn.focus({preventScroll: true});
  }

  function emptyState(message) {
    const box = el("div", undefined, "rec-empty");
    box.append(img(uiPath("zs_common_empty"), ""), el("p", message));
    return box;
  }

  function avatarNode(item) {
    const wrap = el("div", undefined, "rec-avatar star-" + item.star);
    wrap.append(img(iconPath(item), item.name, "rec-avatar-img"));
    if (item.character && item.element) {
      wrap.append(img(uiPath("icon_common_property_" + item.element), "", "rec-avatar-elem"));
    }
    return wrap;
  }

  const NOTICE_SOCIAL_PATHS = {
    bilibili: "M17.813 4.653h.854c1.51.054 2.769.578 3.773 1.574 1.004.995 1.524 2.249 1.56 3.76v7.36c-.036 1.51-.556 2.769-1.56 3.773s-2.262 1.524-3.773 1.56H5.333c-1.51-.036-2.769-.556-3.773-1.56S.036 18.858 0 17.347v-7.36c.036-1.511.556-2.765 1.56-3.76 1.004-.996 2.262-1.52 3.773-1.574h.774l-1.174-1.12a1.234 1.234 0 0 1-.373-.906c0-.356.124-.658.373-.907l.027-.027c.267-.249.573-.373.92-.373.347 0 .653.124.92.373L9.653 4.44c.071.071.134.142.187.213h4.267a.836.836 0 0 1 .16-.213l2.853-2.747c.267-.249.573-.373.92-.373.347 0 .662.151.929.4.267.249.391.551.391.907 0 .355-.124.657-.373.906zM5.333 7.24c-.746.018-1.373.276-1.88.773-.506.498-.769 1.13-.786 1.894v7.52c.017.764.28 1.395.786 1.893.507.498 1.134.756 1.88.773h13.334c.746-.017 1.373-.275 1.88-.773.506-.498.769-1.129.786-1.893v-7.52c-.017-.765-.28-1.396-.786-1.894-.507-.497-1.134-.755-1.88-.773zM8 11.107c.373 0 .684.124.933.373.25.249.383.569.4.96v1.173c-.017.391-.15.711-.4.96-.249.25-.56.374-.933.374s-.684-.125-.933-.374c-.25-.249-.383-.569-.4-.96V12.44c0-.373.129-.689.386-.947.258-.257.574-.386.947-.386zm8 0c.373 0 .684.124.933.373.25.249.383.569.4.96v1.173c-.017.391-.15.711-.4.96-.249.25-.56.374-.933.374s-.684-.125-.933-.374c-.25-.249-.383-.569-.4-.96V12.44c.017-.391.15-.711.4-.96.249-.249.56-.373.933-.373Z",
    github: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
  };

  const DEFAULT_NOTICE = {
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

  function renderNoticeBanner() {
    const info = host?.notice || DEFAULT_NOTICE;
    const panel = el("section", undefined, "rec-panel rec-notice-panel");
    panel.setAttribute("aria-label", info.title);

    const bar = el("div", undefined, "rec-cyan-bar is-navy rec-notice-bar");
    const titleWrap = el("div", undefined, "rec-notice-title-wrap");
    titleWrap.append(
        svgIcon(
            "0 0 24 24",
            "M12 2.2a9.8 9.8 0 1 0 0 19.6 9.8 9.8 0 0 0 0-19.6zm0 4.2a1.3 1.3 0 1 1 0 2.6 1.3 1.3 0 0 1 0-2.6zm1.4 11h-2.8a1 1 0 1 1 0-2h.4v-3.8h-.4a1 1 0 1 1 0-2h1.4a1 1 0 0 1 1 1v4.8h.4a1 1 0 1 1 0 2z",
            "rec-notice-svg"),
        el("h3", info.title, "rec-bar-title"));

    bar.append(titleWrap);

    const body = el("div", undefined, "rec-panel-body rec-notice-body");
    const list = el("ol", undefined, "rec-notice-list");
    for (const item of info.items) {
      const li = document.createElement("li");
      if (typeof item === "string") {
        li.textContent = item;
      } else {
        if (item.before) li.append(document.createTextNode(item.before));
        const a = document.createElement("a");
        a.className = "rec-notice-link";
        a.href = item.linkUrl;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = item.linkLabel;
        li.append(a);
        if (item.after) li.append(document.createTextNode(item.after));
      }
      list.append(li);
    }
    body.append(list);

    const links = Array.isArray(info.links) ? info.links : DEFAULT_NOTICE.links;
    if (links.length) {
      const socials = el("div", undefined, "rec-notice-socials");
      socials.setAttribute("aria-label", "相关链接");
      for (const link of links) {
        const pathD = NOTICE_SOCIAL_PATHS[link.id];
        if (!pathD || !link.url) continue;
        const a = document.createElement("a");
        a.className = "rec-notice-social-btn is-" + link.id;
        a.href = link.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.setAttribute("aria-label", link.label);
        a.title = link.label;
        a.append(svgIcon("0 0 24 24", pathD, "rec-notice-social-svg"));
        socials.append(a);
      }
      if (socials.childElementCount) body.append(socials);
    }

    panel.append(bar, body);
    return panel;
  }

  // ==================== Tab 1: Overview ====================
  function renderOverview(container) {
    const {global, groupIds, groups} = data;

    // 0. Simulator Disclaimer Info Bar
    container.append(renderNoticeBanner());

    // 1. KPI Grid (Shop-card style with slanted dark-blue top-left corner tags)
    const kpiGrid = el("div", undefined, "rec-kpi-grid");
    const kpis = [
      {
        cls: "",
        tag: "全局总招募次数",
        val: String(global.total),
        sub: global.total
            ? "涉及 " + global.pulledPoolIds.size + " 个卡池 · 最近 " + fmtTime(global.lastAt)
            : "尚未进行招募"
      },
      {
        cls: "kpi-gold",
        tag: "五星总计 / 实际出率",
        val: global.stars[5] + " (" + fmtPct(global.stars[5], global.total) + ")",
        sub: "基础 2.00% · 平均 " + fmtAvg(global.total, global.stars[5])
      },
      {
        cls: "kpi-purple",
        tag: "四星总计 / 实际出率",
        val: global.stars[4] + " (" + fmtPct(global.stars[4], global.total) + ")",
        sub: "基础 8.00% · 平均 " + fmtAvg(global.total, global.stars[4])
      },
      {
        cls: "kpi-teal",
        tag: "限时 5★ UP 命中率",
        val: global.upChecks ? fmtPct(global.upHits, global.upChecks) : "—",
        sub: global.upChecks
            ? "命中 " + global.upHits + " / " + global.upChecks + " 次限时出金"
            : "暂无限时池 5★ 记录"
      }
    ];
    for (const k of kpis) {
      const card = el("div", undefined, "rec-kpi" + (k.cls ? " " + k.cls : ""));
      card.append(
          el("div", k.tag, "rec-corner-tag"),
          el("div", k.val, "rec-kpi-val"),
          el("div", k.sub, "rec-kpi-sub"));
      kpiGrid.append(card);
    }
    container.append(kpiGrid);

    // 2. Pity Status Cards by Storage Group
    const pitySection = el("section", undefined, "rec-panel");
    const pBar = el("div", undefined, "rec-cyan-bar");
    pBar.append(
        el("h3", "各保底组当前水位", "rec-bar-title"),
        el("span", "同组卡池共享保底计数；限时池歪常驻不重置 UP 必得计数", "rec-bar-note"));
    pitySection.append(pBar);

    const pBody = el("div", undefined, "rec-panel-body");
    const pityGrid = el("div", undefined, "rec-pity-grid");
    for (const sid of groupIds) {
      const g = groups.get(sid);
      const card = el("div", undefined, "rec-pity-card");

      const top = el("div", undefined, "rec-pity-top");
      top.append(
          el("div", g.name, "rec-corner-tag"),
          el("span", g.total + " 抽 · " + g.stars[5] + " 金", "rec-pity-meta"));
      card.append(top);

      const meters = el("div", undefined, "rec-pity-meters");

      // 5★ hard pity bar
      const sinceHigh = g.live.sinceHigh || 0;
      const leftHigh = Math.max(1, g.cap - sinceHigh);
      const pctHigh = g.pityDisabled ? 0 : Math.min(100, (sinceHigh / g.cap) * 100);
      const m1 = el("div", undefined, "rec-meter");
      const r1 = el("div", undefined, "rec-meter-row");
      const v1 = el("span", undefined, "rec-meter-val");
      if (g.pityDisabled) {
        v1.append("已垫 ", el("em", sinceHigh), " 抽（保底已关闭）");
      } else {
        v1.append("已垫 ", el("em", sinceHigh), " / " + g.cap + "（距必得还差 " + leftHigh + " 抽）");
      }
      r1.append(el("span", "5★ 通用保底", "rec-meter-label"), v1);
      const t1 = el("div", undefined, "rec-bar-track");
      const f1 = el("div", undefined, "rec-bar-fill" + (pctHigh >= 75 ? " is-warm" : ""));
      f1.style.width = pctHigh.toFixed(1) + "%";
      t1.append(f1);
      m1.append(r1, t1);
      meters.append(m1);

      // UP guarantee bar (limited groups only)
      if (g.upCap) {
        const sinceTarget = g.live.sinceTarget || 0;
        const leftTarget = Math.max(1, g.upCap - sinceTarget);
        const pctTarget = g.pityDisabled ? 0 : Math.min(100, (sinceTarget / g.upCap) * 100);
        const m2 = el("div", undefined, "rec-meter");
        const r2 = el("div", undefined, "rec-meter-row");
        const v2 = el("span", undefined, "rec-meter-val");
        if (g.pityDisabled) {
          v2.append("已累计 ", el("em", sinceTarget), " 抽（保底已关闭）");
        } else {
          v2.append("已累计 ", el("em", sinceTarget), " / " + g.upCap + "（距 UP 必得还差 " + leftTarget + " 抽）");
        }
        r2.append(el("span", "当期 5★ UP 必得", "rec-meter-label"), v2);
        const t2 = el("div", undefined, "rec-bar-track");
        const f2 = el("div", undefined, "rec-bar-fill is-up");
        f2.style.width = pctTarget.toFixed(1) + "%";
        t2.append(f2);
        m2.append(r2, t2);
        meters.append(m2);
      }
      card.append(meters);

      const foot = el("div", undefined, "rec-pity-foot");
      foot.append(
          el("span", "平均出金：" + fmtAvg(g.total, g.stars[5])),
          el("span", g.pityDisabled ? "4★ 十抽保底：已关闭" : "4★ 十抽保底：" + (g.live.sinceFour || 0) + " / 10"));
      if (g.upCap) {
        foot.append(el("span", "UP 命中：" + (g.upChecks ? g.upHits + "/" + g.upChecks : "—")));
      }
      card.append(foot);
      pityGrid.append(card);
    }
    pBody.append(pityGrid);
    pitySection.append(pBody);
    container.append(pitySection);

    // 3. Distribution Breakdown
    const distPanel = el("section", undefined, "rec-panel");
    const dBar = el("div", undefined, "rec-cyan-bar is-navy");
    dBar.append(el("h3", "星级与类型分布", "rec-bar-title"));
    distPanel.append(dBar);

    const dBody = el("div", undefined, "rec-panel-body");
    if (!global.total) {
      dBody.append(emptyState("暂无招募记录，返回主页抽卡后这里会自动汇总统计。"));
    } else {
      const distGrid = el("div", undefined, "rec-dist-grid");

      const b1 = el("div", undefined, "rec-dist-block");
      b1.append(el("div", "星级分布", "rec-dist-title"));
      const bar1 = el("div", undefined, "rec-stack-bar");
      for (const [star, cls] of [[5, "s5"], [4, "s4"], [3, "s3"]]) {
        const seg = el("div", undefined, "rec-stack-seg " + cls);
        seg.style.width = (global.stars[star] * 100 / global.total).toFixed(2) + "%";
        bar1.append(seg);
      }
      const leg1 = el("div", undefined, "rec-legend");
      for (const [star, cls] of [[5, "s5"], [4, "s4"], [3, "s3"]]) {
        const item = el("span", undefined, "rec-legend-item");
        item.append(
            el("i", undefined, "rec-dot " + cls),
            star + "★ " + global.stars[star] + " (" + fmtPct(global.stars[star], global.total) + ")");
        leg1.append(item);
      }
      b1.append(bar1, leg1);

      const b2 = el("div", undefined, "rec-dist-block");
      b2.append(el("div", "物品类型分布", "rec-dist-title"));
      const bar2 = el("div", undefined, "rec-stack-bar");
      const segT = el("div", undefined, "rec-stack-seg traveler");
      segT.style.width = (global.travelerCount * 100 / global.total).toFixed(2) + "%";
      const segD = el("div", undefined, "rec-stack-seg disc");
      segD.style.width = (global.discCount * 100 / global.total).toFixed(2) + "%";
      bar2.append(segT, segD);

      const leg2 = el("div", undefined, "rec-legend");
      const lt = el("span", undefined, "rec-legend-item");
      lt.append(el("i", undefined, "rec-dot traveler"),
          "旅人 " + global.travelerCount + " (" + fmtPct(global.travelerCount, global.total) + ")");
      const ld = el("span", undefined, "rec-legend-item");
      ld.append(el("i", undefined, "rec-dot disc"),
          "秘纹 " + global.discCount + " (" + fmtPct(global.discCount, global.total) + ")");
      leg2.append(lt, ld);
      b2.append(bar2, leg2);

      distGrid.append(b1, b2);
      dBody.append(distGrid);
    }
    distPanel.append(dBody);
    container.append(distPanel);
  }

  // ==================== Tab 2: Five-Star Analysis ====================
  function renderFiveStar(container) {
    const {groupIds, groups, global} = data;

    // Top tactile pill toolbar
    const toolbar = el("div", undefined, "rec-toolbar rec-top-controls");
    const pills = el("div", undefined, "rec-pills");

    const addPill = (val, label, count) => {
      const p = btn("", () => {
        if (ui.five.group === val) return;
        playClick();
        ui.five.group = val;
        renderActiveTab(false);
      }, "rec-pill");
      p.setAttribute("aria-pressed", String(ui.five.group === val));
      p.append(el("span", label), el("span", "(" + count + ")", "rec-pill-count"));
      pills.append(p);
    };

    addPill("all", "全部保底组", global.stars[5]);
    for (const sid of groupIds) {
      const g = groups.get(sid);
      addPill(String(sid), g.name, g.stars[5]);
    }

    const orderSelect = el("select", undefined, "rec-select");
    orderSelect.setAttribute("aria-label", "出金排序方式");
    orderSelect.append(
        new Option("时间：最新在前", "desc"),
        new Option("时间：最早在前", "asc"));
    orderSelect.value = ui.five.order;
    orderSelect.onchange = () => {
      ui.five.order = orderSelect.value;
      renderActiveTab(false);
    };

    toolbar.append(pills, orderSelect);
    container.append(toolbar);

    const selectedGroup = ui.five.group === "all" ? null : groups.get(Number(ui.five.group));
    const listAsc = selectedGroup ? selectedGroup.fiveStars : data.fiveStarsAsc;
    const list = ui.five.order === "desc" ? listAsc.slice().reverse() : listAsc;
    const totalDraws = selectedGroup ? selectedGroup.total : global.total;
    const costs = listAsc.map(x => x.pityCost);
    const minCost = costs.length ? Math.min(...costs) : null;
    const maxCost = costs.length ? Math.max(...costs) : null;
    const avgCost = costs.length ? (costs.reduce((a, b) => a + b, 0) / costs.length) : null;
    const upChecks = selectedGroup ? selectedGroup.upChecks : global.upChecks;
    const upHits = selectedGroup ? selectedGroup.upHits : global.upHits;

    // Summary strip
    const strip = el("div", undefined, "rec-summary-strip");
    const stats = [
      ["统计抽数", String(totalDraws)],
      ["5★ 总数", String(listAsc.length)],
      ["平均出金", avgCost !== null ? avgCost.toFixed(1) + " 抽" : "—"],
      ["最欧出金", minCost !== null ? minCost + " 抽" : "—"],
      ["最非出金", maxCost !== null ? maxCost + " 抽" : "—"],
      ["限时 UP 率", upChecks ? fmtPct(upHits, upChecks) : "—"]
    ];
    for (const [k, v] of stats) {
      const box = el("div", undefined, "rec-mini-stat");
      box.append(el("span", k), el("strong", v));
      strip.append(box);
    }
    container.append(strip);

    // Current un-pulled pity banner
    const pityBanner = el("div", undefined, "rec-current-pity-banner");
    if (selectedGroup) {
      const since = selectedGroup.live.sinceHigh || 0;
      const pct = selectedGroup.pityDisabled ? 0 : Math.min(100, (since / selectedGroup.cap) * 100);
      const row = el("div", undefined, "rec-meter-row");
      const right = el("span", undefined, "rec-meter-val");
      if (selectedGroup.pityDisabled) {
        right.append("已垫 ", el("em", since), " 抽（保底已关闭）");
      } else {
        right.append("已垫 ", el("em", since), " / " + selectedGroup.cap + " 抽" +
            (selectedGroup.upCap ? " · UP 必得 " + (selectedGroup.live.sinceTarget || 0) + " / " + selectedGroup.upCap : ""));
      }
      row.append(el("span", selectedGroup.name + " · 当前已垫进度", "rec-meter-label"), right);
      const track = el("div", undefined, "rec-bar-track");
      const fill = el("div", undefined, "rec-bar-fill" + (pct >= 75 ? " is-warm" : ""));
      fill.style.width = pct.toFixed(1) + "%";
      track.append(fill);
      pityBanner.append(row, track);
    } else {
      pityBanner.append(el("div", "各保底组当前已垫抽数（未出金）", "rec-meter-label"));
      const chips = el("div", undefined, "rec-current-pity-pills");
      for (const sid of groupIds) {
        const g = groups.get(sid);
        const chip = el("span", undefined, "rec-pity-chip");
        chip.append(g.name + " ", el("em", g.pityDisabled ? (g.live.sinceHigh || 0) + "（无保底）" : (g.live.sinceHigh || 0) + "/" + g.cap));
        chips.append(chip);
      }
      pityBanner.append(chips);
    }
    container.append(pityBanner);

    // Five-star pull bars panel
    const panel = el("section", undefined, "rec-panel");
    const bar = el("div", undefined, "rec-cyan-bar");
    bar.append(
        el("h3", "五星出货履历", "rec-bar-title"),
        el("span", "抽数条按同保底组相邻两次 5★ 间隔计算（青=欧 / 蓝=稳 / 橙=非）", "rec-bar-note"));
    panel.append(bar);

    const body = el("div", undefined, "rec-panel-body");
    if (!list.length) {
      body.append(emptyState("当前筛选条件下暂无 5★ 出货记录"));
    } else {
      const rowsWrap = el("div", undefined, "rec-five-list");
      for (const entry of list) {
        const row = el("div", undefined, "rec-five-row");
        row.append(avatarNode(entry.item));

        const idCol = el("div", undefined, "rec-five-identity");
        const nameLine = el("div", undefined, "rec-five-name-line");
        nameLine.append(el("strong", entry.item.name, "rec-five-name"));
        if (entry.isFiveUp) nameLine.append(el("span", "UP", "rec-badge rec-badge-up"));
        else if (entry.isOffBanner) nameLine.append(el("span", "歪", "rec-badge rec-badge-off"));
        else nameLine.append(el("span", "常驻", "rec-badge rec-badge-std"));
        if (entry.isNew) nameLine.append(el("span", "初获", "rec-badge rec-badge-new"));
        idCol.append(nameLine, el("div", (entry.isCharacter ? "旅人" : "秘纹") + " · " + entry.groupName, "rec-five-sub"));
        row.append(idCol);

        const barCol = el("div", undefined, "rec-five-bar-wrap");
        const track = el("div", undefined, "rec-five-track");
        const fill = el("div", undefined, "rec-five-fill tier-" + entry.tier);
        fill.style.width = Math.max(4, Math.min(100, (entry.pityCost / entry.cap) * 100)).toFixed(1) + "%";
        track.append(fill);
        barCol.append(track, el("strong", entry.pityCost + " 抽", "rec-five-cost tier-" + entry.tier));
        row.append(barCol);

        const srcCol = el("div", undefined, "rec-five-source");
        srcCol.append(el("span", entry.poolName, "rec-five-pool"), el("span", fmtTime(entry.at), "rec-five-time"));
        row.append(srcCol);

        rowsWrap.append(row);
      }
      body.append(rowsWrap);
    }
    panel.append(body);
    container.append(panel);
  }

  // ==================== Tab 3: Full Log ====================
  function populateLogGroupSelect(selectEl) {
    selectEl.replaceChildren(new Option("全部保底组", "all"));
    let hasCurrent = ui.log.group === "all";
    for (const sid of data.groupIds) {
      const g = data.groups.get(sid);
      const val = String(sid);
      if (val === ui.log.group) hasCurrent = true;
      selectEl.append(new Option(g.name + " (" + g.total + ")", val));
    }
    if (!hasCurrent) ui.log.group = "all";
    selectEl.value = ui.log.group;
  }

  function populateLogPoolSelect(selectEl) {
    const selectedGroup = ui.log.group === "all" ? null : Number(ui.log.group);
    const pulledPools = [...data.poolsMap.values()]
        .filter(ps => ps.total > 0 && (!selectedGroup || ps.groupId === selectedGroup))
        .sort((a, b) => b.lastAt - a.lastAt || b.total - a.total);

    selectEl.replaceChildren(new Option("全部已抽卡池 (" + pulledPools.length + ")", "all"));
    let hasCurrent = ui.log.pool === "all";
    for (const ps of pulledPools) {
      const val = String(ps.pool.Id);
      if (val === ui.log.pool) hasCurrent = true;
      selectEl.append(new Option(ps.pool.Name + " (" + ps.total + "抽)", val));
    }
    if (!hasCurrent) ui.log.pool = "all";
    selectEl.value = ui.log.pool;
  }

  function renderLog(container) {
    const f = ui.log;

    const filterBox = el("div", undefined, "rec-top-controls rec-filters");

    const groupSel = el("select", undefined, "rec-select");
    groupSel.setAttribute("aria-label", "按保底组筛选");
    populateLogGroupSelect(groupSel);

    const poolSel = el("select", undefined, "rec-select");
    poolSel.setAttribute("aria-label", "按具体卡池筛选");
    populateLogPoolSelect(poolSel);

    const starSel = el("select", undefined, "rec-select");
    starSel.setAttribute("aria-label", "按星级筛选");
    starSel.append(
        new Option("全部星级", "all"),
        new Option("仅 5★", "5"),
        new Option("仅 4★", "4"),
        new Option("仅 3★", "3"));
    starSel.value = f.star;

    const kindSel = el("select", undefined, "rec-select");
    kindSel.setAttribute("aria-label", "按物品类型筛选");
    kindSel.append(
        new Option("全部类型", "all"),
        new Option("旅人", "traveler"),
        new Option("秘纹", "disc"));
    kindSel.value = f.kind;

    const search = el("input", undefined, "rec-input");
    search.type = "search";
    search.placeholder = "搜索名称或卡池…";
    search.setAttribute("aria-label", "搜索物品或卡池名称");
    search.value = f.query;

    const upLabel = el("label", undefined, "rec-check");
    const upCb = document.createElement("input");
    upCb.type = "checkbox";
    upCb.checked = f.onlyUp;
    upLabel.append(upCb, "仅看 UP");

    const newLabel = el("label", undefined, "rec-check");
    const newCb = document.createElement("input");
    newCb.type = "checkbox";
    newCb.checked = f.onlyNew;
    newLabel.append(newCb, "仅看初获");

    const resetBtn = btn("重置筛选", () => {
      playClick();
      Object.assign(ui.log, {
        group: "all", pool: "all", star: "all", kind: "all",
        onlyUp: false, onlyNew: false, query: "", page: 1
      });
      renderActiveTab(false);
    }, "rec-btn-ghost");

    const applyFilter = () => {
      f.page = 1;
      renderLogResults();
    };

    groupSel.onchange = () => {
      f.group = groupSel.value;
      populateLogPoolSelect(poolSel);
      applyFilter();
    };
    poolSel.onchange = () => { f.pool = poolSel.value; applyFilter(); };
    starSel.onchange = () => { f.star = starSel.value; applyFilter(); };
    kindSel.onchange = () => { f.kind = kindSel.value; applyFilter(); };
    upCb.onchange = () => { f.onlyUp = upCb.checked; applyFilter(); };
    newCb.onchange = () => { f.onlyNew = newCb.checked; applyFilter(); };
    search.oninput = () => { f.query = search.value; applyFilter(); };

    filterBox.append(groupSel, poolSel, starSel, kindSel, search, upLabel, newLabel, resetBtn);
    container.append(filterBox);

    const resultsHost = el("div", undefined, "rec-log-results");
    refs.logResultsHost = resultsHost;
    refs.logGroupSelect = groupSel;
    refs.logPoolSelect = poolSel;
    container.append(resultsHost);

    renderLogResults();
  }

  function renderLogResults() {
    if (!refs?.logResultsHost || !data) return;
    const hostEl = refs.logResultsHost;
    hostEl.replaceChildren();

    const f = ui.log;
    const q = f.query.trim().toLowerCase();
    const filtered = data.entriesDesc.filter(entry => {
      if (f.group !== "all" && String(entry.groupId) !== f.group) return false;
      if (f.pool !== "all" && String(entry.poolId) !== f.pool) return false;
      if (f.star !== "all" && String(entry.star) !== f.star) return false;
      if (f.kind === "traveler" && !entry.isCharacter) return false;
      if (f.kind === "disc" && entry.isCharacter) return false;
      if (f.onlyUp && !entry.isUp) return false;
      if (f.onlyNew && !entry.isNew) return false;
      if (q && !entry.item.name.toLowerCase().includes(q) && !entry.poolName.toLowerCase().includes(q)) return false;
      return true;
    });

    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    f.page = Math.max(1, Math.min(f.page, totalPages));

    const meta = el("div", undefined, "rec-filter-meta");
    meta.append(
        el("span", "共 " + filtered.length + " 条记录（全局共 " + data.global.total + " 抽）"),
        el("span", "每页 " + PAGE_SIZE + " 条 · 按招募时间倒序"));
    hostEl.append(meta);

    if (!filtered.length) {
      hostEl.append(emptyState(data.global.total ? "没有符合当前筛选条件的抽卡记录" : "暂无招募记录"));
      return;
    }

    const start = (f.page - 1) * PAGE_SIZE;
    const pageRows = filtered.slice(start, start + PAGE_SIZE);

    const wrap = el("div", undefined, "rec-table-wrap");
    const table = el("table", undefined, "rec-table");
    const thead = table.createTHead();
    const hrow = thead.insertRow();
    for (const h of ["序号", "类型", "品级", "名称", "卡池名称", "出金抽数", "时间"]) {
      hrow.append(el("th", h));
    }

    const tbody = table.createTBody();
    for (const entry of pageRows) {
      const tr = tbody.insertRow();
      if (entry.star === 5) tr.className = "is-star5";
      else if (entry.star === 4) tr.className = "is-star4";

      const tdSeq = tr.insertCell();
      tdSeq.className = "rec-cell-seq";
      tdSeq.dataset.col = "seq";
      tdSeq.textContent = "#" + entry.index;

      const tdType = tr.insertCell();
      tdType.className = "rec-cell-type";
      tdType.dataset.col = "type";
      const typeChip = el("span", undefined, "rec-type-chip");
      typeChip.append(
          img(uiPath(entry.isCharacter ? "table-traveler" : "table-disc"), ""),
          entry.isCharacter ? "旅人" : "秘纹");
      tdType.append(typeChip);

      const tdGrade = tr.insertCell();
      tdGrade.dataset.col = "grade";
      tdGrade.append(img(uiPath("rare_character_text_" + entry.star), entry.star + "星", "rec-grade-img"));

      const tdItem = tr.insertCell();
      tdItem.dataset.col = "item";
      const itemCell = el("div", undefined, "rec-item-cell");
      itemCell.append(
          img(iconPath(entry.item), entry.item.name, "rec-item-mini-icon star-" + entry.star),
          el("span", entry.item.name, "rec-item-name"));
      if (entry.isUp) itemCell.append(el("span", "UP", "rec-badge rec-badge-up"));
      else if (entry.isOffBanner) itemCell.append(el("span", "歪", "rec-badge rec-badge-off"));
      if (entry.isNew) itemCell.append(el("span", "初获", "rec-badge rec-badge-new"));
      tdItem.append(itemCell);

      const tdPool = tr.insertCell();
      tdPool.dataset.col = "pool";
      tdPool.textContent = entry.poolName;

      const tdPity = tr.insertCell();
      tdPity.dataset.col = "pity";
      if (entry.pityCost !== null) {
        tdPity.classList.add("has-pity");
        tdPity.append(el("span", entry.pityCost + " 抽", "rec-pity-tag"));
      } else {
        tdPity.textContent = "—";
      }

      const tdTime = tr.insertCell();
      tdTime.className = "rec-cell-time";
      tdTime.dataset.col = "time";
      tdTime.textContent = fmtTime(entry.at);
    }

    wrap.append(table);
    hostEl.append(wrap);

    if (totalPages > 1) {
      const pager = el("div", undefined, "rec-pager");
      const go = next => {
        playClick();
        f.page = Math.max(1, Math.min(next, totalPages));
        renderLogResults();
        refs.scroll.scrollTop = 0;
      };

      const firstBtn = btn("首页", () => go(1), "rec-page-btn");
      firstBtn.disabled = f.page <= 1;

      const prevBtn = btn("", () => go(f.page - 1), "rec-page-btn rec-page-arrow prev");
      prevBtn.setAttribute("aria-label", "上一页");
      prevBtn.disabled = f.page <= 1;

      const indicator = el("span", f.page + " / " + totalPages, "rec-page-indicator");

      const nextBtn = btn("", () => go(f.page + 1), "rec-page-btn rec-page-arrow next");
      nextBtn.setAttribute("aria-label", "下一页");
      nextBtn.disabled = f.page >= totalPages;

      const lastBtn = btn("末页", () => go(totalPages), "rec-page-btn");
      lastBtn.disabled = f.page >= totalPages;

      pager.append(firstBtn, prevBtn, indicator, nextBtn, lastBtn);
      hostEl.append(pager);
    }
  }

  // ==================== Tab 4: Pool Summary ====================
  function renderPools(container) {
    const f = ui.pools;

    const toolbar = el("div", undefined, "rec-toolbar rec-top-controls");
    const left = el("div", undefined, "rec-filters");
    const groupSel = el("select", undefined, "rec-select");
    groupSel.setAttribute("aria-label", "按保底组筛选卡池");
    groupSel.append(new Option("全部保底组", "all"));
    for (const sid of data.groupIds) {
      groupSel.append(new Option(data.groups.get(sid).name, String(sid)));
    }
    groupSel.value = f.group;
    groupSel.onchange = () => { f.group = groupSel.value; renderActiveTab(false); };

    const pulledLabel = el("label", undefined, "rec-check");
    const pulledCb = document.createElement("input");
    pulledCb.type = "checkbox";
    pulledCb.checked = f.onlyPulled;
    pulledCb.onchange = () => { f.onlyPulled = pulledCb.checked; renderActiveTab(false); };
    pulledLabel.append(pulledCb, "仅看已抽过");
    left.append(groupSel, pulledLabel);

    const sortSel = el("select", undefined, "rec-select");
    sortSel.setAttribute("aria-label", "卡池排序方式");
    sortSel.append(
        new Option("排序：最近抽取", "recent"),
        new Option("排序：投入抽数", "total"),
        new Option("排序：5★ 出金数", "fives"));
    sortSel.value = f.sort;
    sortSel.onchange = () => { f.sort = sortSel.value; renderActiveTab(false); };

    toolbar.append(left, sortSel);
    container.append(toolbar);

    let list = [...data.poolsMap.values()].filter(ps => {
      if (f.group !== "all" && String(ps.groupId) !== f.group) return false;
      if (f.onlyPulled && ps.total === 0) return false;
      return true;
    });

    list.sort((a, b) => {
      if (f.sort === "total") return b.total - a.total || b.lastAt - a.lastAt;
      if (f.sort === "fives") return b.stars[5] - a.stars[5] || b.total - a.total;
      return b.lastAt - a.lastAt || b.total - a.total || a.pool.Sort - b.pool.Sort;
    });

    if (!list.length) {
      container.append(emptyState(f.onlyPulled ? "当前筛选下暂无已抽卡池，可取消「仅看已抽过」浏览全部卡池" : "暂无卡池数据"));
      return;
    }

    const grid = el("div", undefined, "rec-pool-grid");
    for (const ps of list) {
      const p = ps.pool;
      const card = el("article", undefined, "rec-pool-card");

      const topStrip = el("div", undefined, "rec-pool-top");
      const groupName = data.groups.get(ps.groupId)?.name || "";
      const period = p.StartTime
          ? [p.StartTime, p.EndTime].map(t => t.slice(0, 10).replaceAll("-", ".")).join(" — ")
          : "常驻开放";
      topStrip.append(
          el("div", groupName, "rec-corner-tag"),
          el("span", period, "rec-pool-dates"));
      card.append(topStrip);

      const head = el("div", undefined, "rec-pool-head");
      head.append(el("h3", p.Name, "rec-pool-title"));

      const upIds = [...pkg(p.ATypeUpPkg), ...pkg(p.BTypeUpPkg), ...pkg(p.AHistoryUpTypePKg)];
      if (upIds.length) {
        const upIcons = el("div", undefined, "rec-pool-up-icons");
        for (const id of upIds.slice(0, 3)) {
          const item = catalog.items[id];
          if (!item) continue;
          const ic = img(iconPath(item), item.name, item.star === 4 ? "four" : "");
          ic.title = item.name;
          upIcons.append(ic);
        }
        head.append(upIcons);
      }
      card.append(head);

      const stats = el("div", undefined, "rec-pool-stats");
      const addStat = (k, v, cls = "") => {
        const box = el("div", undefined, "rec-pool-stat");
        box.append(el("span", k), el("strong", v, cls));
        stats.append(box);
      };
      addStat("总抽数", String(ps.total));
      addStat("5★ 出货", String(ps.stars[5]), "gold");
      addStat("4★ 出货", String(ps.stars[4]), "purple");
      addStat("最近抽取", ps.lastAt ? fmtTime(ps.lastAt).slice(5) : "—");
      card.append(stats);

      if (ps.fiveCounts.size) {
        const fives = el("div", undefined, "rec-pool-fives");
        const upSet = fiveUpCache.get(p.Id);
        for (const [itemId, count] of ps.fiveCounts) {
          const item = catalog.items[itemId];
          if (!item) continue;
          const chip = el("span", undefined, "rec-five-chip");
          chip.append(img(iconPath(item), item.name), item.name + (count > 1 ? " ×" + count : ""));
          if (upSet?.has(itemId)) chip.append(el("span", "UP", "rec-badge rec-badge-up"));
          fives.append(chip);
        }
        card.append(fives);
      }

      if (ps.milestones.length) {
        const msBox = el("div", undefined, "rec-milestones");
        const poolTotal = ps.progress?.total || ps.total;
        for (const r of ps.milestones) {
          const choice = ps.progress?.claimed?.[r.Num];
          if (typeof choice === "number" && choice !== r.Tid) continue;
          const rewardItem = catalog.items[r.Tid];
          if (!rewardItem) continue;
          const claimed = Boolean(ps.progress?.claimed?.[r.Num]);
          const ready = !claimed && poolTotal >= r.Num;
          const row = el("div", undefined, "rec-milestone-row");
          const leftInfo = el("span", undefined, "rec-milestone-left");
          leftInfo.append(
              img(iconPath(rewardItem), rewardItem.name),
              "累计奖励：" + rewardItem.name + " ×" + r.Qty + "（" + Math.min(poolTotal, r.Num) + "/" + r.Num + "）");
          const statusBadge = claimed
              ? el("span", "已领取", "rec-badge rec-badge-done")
              : ready
                  ? el("span", "可领取", "rec-badge rec-badge-ready")
                  : el("span", "未达成", "rec-badge rec-badge-pending");
          row.append(leftInfo, statusBadge);
          msBox.append(row);
        }
        card.append(msBox);
      }

      grid.append(card);
    }

    container.append(grid);
  }

  // ==================== Tab 5: Collection & Gifts ====================
  function renderCollection(container) {
    const f = ui.collection;

    // Slanted segmented switcher modeled on announcement screen's split capsule bar
    const segBar = el("div", undefined, "rec-seg-bar");
    const addSub = (val, label) => {
      const b = btn(label, () => {
        if (f.sub === val) return;
        playClick();
        f.sub = val;
        if (val === "traveler" && f.star === "3") f.star = "all";
        renderActiveTab(false);
      }, "rec-pill rec-seg-btn");
      b.setAttribute("aria-pressed", String(f.sub === val));
      segBar.append(b);
    };

    addSub("traveler", "旅人 (" + data.travelersOwned + "/" + allTravelers.length + ")");
    addSub("disc", "秘纹 (" + data.discsOwned + "/" + allDiscs.length + ")");
    addSub("gifts", "转化与返还道具 (" + data.giftsList.length + ")");
    container.append(segBar);

    if (f.sub === "gifts") {
      const panel = el("section", undefined, "rec-panel");
      const bar = el("div", undefined, "rec-cyan-bar");
      bar.append(
          el("h3", "累计转化与返还道具", "rec-bar-title"),
          el("span", "包含重复旅人/秘纹转化碎片、凭证及单抽/十连返还道具", "rec-bar-note"));
      panel.append(bar);

      const body = el("div", undefined, "rec-panel-body");
      if (!data.giftsList.length) {
        body.append(emptyState("暂无转化与返还道具记录"));
      } else {
        const grid = el("div", undefined, "rec-gifts-grid");
        for (const g of data.giftsList) {
          const card = el("div", undefined, "rec-gift-card");
          card.append(img(iconPath(g.item), g.item.name));
          const info = el("div", undefined, "rec-gift-info");
          info.append(
              el("span", g.item.name, "rec-gift-name"),
              el("strong", "× " + g.qty.toLocaleString("zh-CN"), "rec-gift-qty"));
          card.append(info);
          grid.append(card);
        }
        body.append(grid);
      }
      panel.append(body);
      container.append(panel);
      return;
    }

    const sourceList = f.sub === "traveler" ? allTravelers : allDiscs;
    const ownedCount = f.sub === "traveler" ? data.travelersOwned : data.discsOwned;

    // Collection progress + tactile filter controls (modeled on Traveler/Disc list top bar)
    const headBar = el("div", undefined, "rec-toolbar rec-top-controls");
    const progWrap = el("div", undefined, "rec-coll-progress");
    const track = el("div", undefined, "rec-bar-track");
    const fill = el("div", undefined, "rec-bar-fill");
    fill.style.width = (sourceList.length ? (ownedCount * 100 / sourceList.length) : 0).toFixed(1) + "%";
    track.append(fill);
    progWrap.append(
        el("span", "已收录 " + ownedCount + " / " + sourceList.length + "（" + fmtPct(ownedCount, sourceList.length) + "）", "rec-coll-stat"),
        track);

    const right = el("div", undefined, "rec-filters");
    const starSel = el("select", undefined, "rec-select");
    starSel.setAttribute("aria-label", "按星级筛选图鉴");
    starSel.append(new Option("全部星级", "all"), new Option("5★", "5"), new Option("4★", "4"));
    if (f.sub === "disc") starSel.append(new Option("3★", "3"));
    starSel.value = f.star;
    starSel.onchange = () => { f.star = starSel.value; renderActiveTab(false); };

    const ownedSel = el("select", undefined, "rec-select");
    ownedSel.setAttribute("aria-label", "按拥有状态筛选");
    ownedSel.append(
        new Option("全部状态", "all"),
        new Option("仅已拥有", "owned"),
        new Option("仅未拥有", "unowned"));
    ownedSel.value = f.owned;
    ownedSel.onchange = () => { f.owned = ownedSel.value; renderActiveTab(false); };

    const sortSel = el("select", undefined, "rec-select");
    sortSel.setAttribute("aria-label", "图鉴排序方式");
    sortSel.append(
        new Option("排序：稀有度", "rarity"),
        new Option("排序：持有数", "count"));
    sortSel.value = f.sort;
    sortSel.onchange = () => { f.sort = sortSel.value; renderActiveTab(false); };

    right.append(starSel, ownedSel, sortSel);
    headBar.append(progWrap, right);
    container.append(headBar);

    const noteLine = el("div", "持有数来自本地存档（含抽卡获得及累计招募奖励领取）", "rec-coll-note");
    container.append(noteLine);

    const items = sourceList
        .map(it => ({...it, count: data.ownedMap[it.id] || 0}))
        .filter(it => {
          if (f.star !== "all" && String(it.star) !== f.star) return false;
          if (f.owned === "owned" && it.count === 0) return false;
          if (f.owned === "unowned" && it.count > 0) return false;
          return true;
        })
        .sort((a, b) => {
          if (f.sort === "count") {
            return b.count - a.count || b.star - a.star || a.id - b.id;
          }
          return Number(b.count > 0) - Number(a.count > 0) || b.star - a.star || b.count - a.count || a.id - b.id;
        });

    if (!items.length) {
      container.append(emptyState("当前筛选条件下没有匹配的图鉴条目"));
      return;
    }

    // Traveler list cards (modeled on Screenshot_20261203_205701.png)
    if (f.sub === "traveler") {
      const grid = el("div", undefined, "rec-traveler-grid");
      for (const it of items) {
        const card = el("div", undefined, "rec-coll-card rec-traveler-card star-" + it.star + (it.count === 0 ? " is-unowned" : ""));

        const stage = el("div", undefined, "rec-traveler-stage");
        stage.append(img(portraitPath(it), it.name, "rec-traveler-art"));

        if (it.element) {
          card.append(img(uiPath("icon_common_property_" + it.element), "", "rec-card-elem"));
        }

        const ribbon = el("span", it.star + "★", "rec-traveler-ribbon star-" + it.star);
        card.append(stage, ribbon);

        const overlay = el("div", undefined, "rec-traveler-footer");
        overlay.append(
            el("span", it.count > 0 ? "×" + it.count : "未获得", "rec-stroke-count" + (it.count === 0 ? " is-none" : "")),
            el("span", it.name, "rec-traveler-name"));
        card.append(overlay);

        grid.append(card);
      }
      container.append(grid);
      return;
    }

    // Disc list cards (modeled on Screenshot_20261203_205723.png)
    const grid = el("div", undefined, "rec-disc-grid");
    for (const it of items) {
      const wrap = el("div", undefined, "rec-coll-card rec-disc-card star-" + it.star + (it.count === 0 ? " is-unowned" : ""));
      const frame = el("div", undefined, "rec-disc-frame");
      frame.append(img(iconPath(it), it.name, "rec-disc-art"));
      if (it.element) {
        wrap.append(img(uiPath("icon_common_property_" + it.element), "", "rec-card-elem"));
      }
      const overlay = el("div", undefined, "rec-disc-overlay");
      overlay.append(
          img(uiPath("rare_character_text_" + it.star), it.star + "星", "rec-disc-stars"),
          el("span", it.count > 0 ? "×" + it.count : "未获得", "rec-stroke-count" + (it.count === 0 ? " is-none" : "")));
      frame.append(overlay);
      wrap.append(frame, el("div", it.name, "rec-disc-name"));
      grid.append(wrap);
    }
    container.append(grid);
  }

  // ==================== Tab 6: Rate & pity tuning ====================
  function renderRates(container) {
    const RATE_GROUPS = [1, 3, 2, 4];
    const PITY_MAX = Recruitment.MAX_PITY || 500;
    const fmtRate = value => String(Number((value / 100).toFixed(2)));
    const groupControllers = [];

    const headToolbar = el("div", null, "rec-toolbar rec-top-controls rec-rates-toolbar");
    const status = el("div", "调整后自动保存到本机，从下一抽开始生效。", "rec-rates-status");
    status.setAttribute("role", "status");
    const resetAllBtn = btn("全部恢复默认", () => {
      playClick();
      let savedAll = true;
      for (const ctrl of groupControllers) {
        if (!ctrl.reset(true)) savedAll = false;
      }
      updateResetAll();
      status.textContent = "已恢复全部保底组为默认概率与保底规则" +
          (savedAll ? "，已保存到本机。" : "，浏览器无法保存，仅本页生效。");
    }, "rec-btn-ghost");
    headToolbar.append(status, resetAllBtn);
    container.append(headToolbar);

    function updateResetAll() {
      resetAllBtn.disabled = groupControllers.every(ctrl => !ctrl.isCustom());
    }

    for (const group of RATE_GROUPS) {
      const pool = samplePoolForGroup(group);
      if (!pool || host.hiddenPools.has(pool.Id)) continue;
      const storage = catalog.storage[group];
      const base = Recruitment.defaultRates(pool);
      const limited = Boolean(pool.ATypeUpPkg);
      const groupName = storage ? storage.Name : (Recruitment.discPool(pool) ? "秘纹招募" : "旅人招募");

      const panel = el("section", null, "rec-panel rec-rate-card");
      panel.dataset.group = String(group);
      const bar = el("div", null, "rec-cyan-bar" + (limited ? " is-navy" : ""));
      const headLeft = el("div", null, "rec-rate-head-left");
      const summary = el("span", "", "rec-bar-note rec-rate-summary");
      headLeft.append(el("h3", groupName, "rec-bar-title"), summary);

      const groupReset = btn("恢复默认", () => {
        playClick();
        const saved = resetGroup(false);
        status.textContent = groupName + "已恢复默认设置" +
            (saved ? "，已保存到本机。" : "，浏览器无法保存，仅本页生效。");
      }, "rec-btn-ghost rec-rate-reset");
      bar.append(headLeft, groupReset);

      const body = el("div", null, "rec-panel-body rec-rates");
      const updaters = [];

      function currentConfig() {
        const resolved = Recruitment.resolveRates(pool, host.customRate(pool));
        return {
          highRate: resolved.highRate,
          upProb: resolved.upProb,
          fourRate: resolved.fourRate,
          fourUpProb: resolved.fourUpProb,
          highPity: resolved.highPity,
          upPity: resolved.upPity,
          pityDisabled: resolved.pityDisabled,
          isCustom: resolved.isCustom
        };
      }

      function syncCard() {
        const cfg = currentConfig();
        for (const fn of updaters) fn(cfg);
        const threeRate = Math.max(0, 10000 - cfg.highRate - cfg.fourRate);
        const parts = [];
        if (limited) {
          const effUp = (cfg.highRate * cfg.upProb / 1000000).toFixed(2);
          parts.push("等效 UP 5★ " + effUp + "%");
        } else {
          parts.push("5★ " + fmtRate(cfg.highRate) + "%");
        }
        parts.push("3★ " + fmtRate(threeRate) + "%");
        parts.push(cfg.pityDisabled ? "保底已关闭" :
            "保底 " + cfg.highPity + (limited ? "/" + cfg.upPity : "") + " 抽");
        summary.textContent = parts.join(" · ");
        groupReset.disabled = !cfg.isCustom;
        updateResetAll();
      }

      function commit(nextCfg, message) {
        const saved = host.setRate(pool, nextCfg);
        applyGroupRates(data.groups.get(group));
        syncCard();
        if (message) {
          status.textContent = message + (saved ? "，已保存到本机。" : "，浏览器无法保存，仅本页生效。");
        }
        return saved;
      }

      function resetGroup(silent) {
        const saved = host.setRate(pool, undefined);
        applyGroupRates(data.groups.get(group));
        syncCard();
        if (!silent) updateResetAll();
        return saved;
      }

      function addPercentRow({id, labelText, defaultVal, key}) {
        const row = el("div", null, "rec-rate-row");
        const label = el("label", labelText);
        label.append(el("small", "默认 " + fmtRate(defaultVal) + "%"));
        const slider = el("input");
        const input = el("input", null, "rec-input");
        input.id = label.htmlFor = id;
        slider.type = "range";
        slider.setAttribute("aria-label", groupName + " " + labelText + "（%）");
        input.type = "number";
        input.inputMode = "decimal";
        for (const control of [slider, input]) {
          control.min = "0";
          control.max = "100";
          control.step = "0.01";
        }

        function applyValue(val) {
          const next = currentConfig();
          let effective = val;
          let extra = "";
          if (key === "highRate") {
            next.highRate = val;
            if (next.highRate + next.fourRate > 10000) {
              next.fourRate = 10000 - next.highRate;
              extra = "（4★ 基础概率自动调整为 " + fmtRate(next.fourRate) + "%）";
            }
          } else if (key === "fourRate") {
            const maxFour = 10000 - next.highRate;
            if (val > maxFour) {
              effective = maxFour;
              extra = "（受 5★ 基础概率限制，已自动调整为 " + fmtRate(maxFour) + "%）";
            }
            next.fourRate = effective;
          } else {
            next[key] = val;
          }
          commit(next, groupName + " · " + labelText + "已设为 " + fmtRate(effective) + "%" + extra);
        }

        slider.oninput = () => {
          input.value = slider.value;
          applyValue(Math.round(slider.valueAsNumber * 100));
        };
        let editing = false;
        const valid = () => input.validity.valid && Number.isFinite(input.valueAsNumber);
        input.oninput = () => {
          editing = true;
          status.textContent = valid() ? "按回车或点按其他位置保存。" :
              "请输入 0 到 100 之间的数值，最多保留两位小数。";
        };
        input.onkeydown = event => {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            input.blur();
          }
        };
        input.onblur = () => {
          if (!editing) return;
          editing = false;
          if (valid()) applyValue(Math.round(input.valueAsNumber * 100));
          else {
            status.textContent = "输入无效，保留当前设置。";
            syncCard();
          }
        };
        updaters.push(cfg => {
          slider.value = input.value = fmtRate(cfg[key]);
        });
        const unit = el("span", null, "rec-rate-unit");
        unit.append(input, " %");
        row.append(label, slider, unit);
        body.append(row);
      }

      addPercentRow({
        id: "rateHigh" + group,
        labelText: "5★ 基础概率",
        defaultVal: base.highRate,
        key: "highRate"
      });
      if (limited) {
        addPercentRow({
          id: "rateUp" + group,
          labelText: "5★ 出金 UP 占比",
          defaultVal: base.upProb,
          key: "upProb"
        });
      }
      addPercentRow({
        id: "rateFour" + group,
        labelText: "4★ 基础概率",
        defaultVal: base.fourRate,
        key: "fourRate"
      });
      if (pool.BTypeUpPkg) {
        addPercentRow({
          id: "rateFourUp" + group,
          labelText: "4★ 出紫 UP 占比",
          defaultVal: base.fourUpProb,
          key: "fourUpProb"
        });
      }

      const pityBox = el("div", null, "rec-rate-pity-box");
      const toggleRow = el("div", null, "rec-rate-toggle-row");
      const toggleLabel = el("label", null, "rec-check rec-rate-toggle");
      const noPityCb = document.createElement("input");
      noPityCb.type = "checkbox";
      noPityCb.id = "rateNoPity" + group;
      toggleLabel.append(noPityCb, el("span", "关闭保底"));
      const toggleHint = el("span", "开启后将同时关闭 5★ 硬保底、当期 UP 必得与 10 抽 4★ 保底", "rec-rate-toggle-hint");
      toggleRow.append(toggleLabel, toggleHint);
      pityBox.append(toggleRow);

      noPityCb.onchange = () => {
        playClick();
        const next = currentConfig();
        next.pityDisabled = noPityCb.checked;
        commit(next, groupName + (noPityCb.checked ? "已关闭保底" : "已恢复启用保底"));
      };
      updaters.push(cfg => {
        noPityCb.checked = cfg.pityDisabled;
      });

      function addPityRow({id, labelText, defaultVal, key}) {
        const row = el("div", null, "rec-rate-row rec-rate-pity-row");
        const label = el("label", labelText);
        label.append(el("small", "默认 " + defaultVal + " 抽"));
        const slider = el("input");
        const input = el("input", null, "rec-input");
        input.id = label.htmlFor = id;
        slider.type = "range";
        slider.setAttribute("aria-label", groupName + " " + labelText + "（抽）");
        input.type = "number";
        input.inputMode = "numeric";
        for (const control of [slider, input]) {
          control.min = "1";
          control.max = String(PITY_MAX);
          control.step = "1";
        }

        function applyValue(val) {
          const next = currentConfig();
          next[key] = val;
          commit(next, groupName + " · " + labelText + "已设为 " + val + " 抽");
        }

        slider.oninput = () => {
          input.value = slider.value;
          applyValue(Math.round(slider.valueAsNumber));
        };
        let editing = false;
        const valid = () => input.validity.valid && Number.isInteger(input.valueAsNumber) &&
            input.valueAsNumber >= 1 && input.valueAsNumber <= PITY_MAX;
        input.oninput = () => {
          editing = true;
          status.textContent = valid() ? "按回车或点按其他位置保存。" :
              "请输入 1 到 " + PITY_MAX + " 之间的整数。";
        };
        input.onkeydown = event => {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            input.blur();
          }
        };
        input.onblur = () => {
          if (!editing) return;
          editing = false;
          if (valid()) applyValue(Math.round(input.valueAsNumber));
          else {
            status.textContent = "输入无效，保留当前设置。";
            syncCard();
          }
        };
        updaters.push(cfg => {
          slider.value = input.value = String(cfg[key]);
          slider.disabled = input.disabled = cfg.pityDisabled;
          row.classList.toggle("is-disabled", cfg.pityDisabled);
        });
        const unit = el("span", null, "rec-rate-unit");
        unit.append(input, " 抽");
        row.append(label, slider, unit);
        pityBox.append(row);
      }

      addPityRow({
        id: "rateHighPity" + group,
        labelText: "5★ 硬保底抽数",
        defaultVal: base.highPity,
        key: "highPity"
      });
      if (limited) {
        addPityRow({
          id: "rateUpPity" + group,
          labelText: "当期 UP 必得保底",
          defaultVal: base.upPity,
          key: "upPity"
        });
      }

      body.append(pityBox);
      panel.append(bar, body);
      container.append(panel);

      groupControllers.push({
        isCustom: () => currentConfig().isCustom,
        reset: resetGroup
      });
      syncCard();
    }

    container.append(el("div",
        "说明：同类保底组共用设置；5★ 与 4★ 基础概率之和不超过 100%，其余概率自动分配给 3★；累计招募奖励不受保底开关影响。",
        "rec-rates-footnote"));
    updateResetAll();
  }

  function renderActiveTab(resetScroll = false) {
    if (!refs || !data) return;
    const prevScroll = refs.scroll.scrollTop;
    refs.logResultsHost = null;
    refs.logGroupSelect = null;
    refs.logPoolSelect = null;
    refs.main.replaceChildren();

    if (ui.tab === "overview") renderOverview(refs.main);
    else if (ui.tab === "five") renderFiveStar(refs.main);
    else if (ui.tab === "log") renderLog(refs.main);
    else if (ui.tab === "pools") renderPools(refs.main);
    else if (ui.tab === "collection") renderCollection(refs.main);
    else if (ui.tab === "rates") renderRates(refs.main);

    refs.scroll.scrollTop = resetScroll ? 0 : prevScroll;
  }

  async function loadAndRender(playerState, fromExternal = false, resetScroll = false) {
    const token = ++syncToken;
    try {
      const [latestState, historyRows] = await Promise.all([
        playerState ? Promise.resolve(playerState) : Save.transact(),
        Save.allHistory()
      ]);
      if (token !== syncToken || !isOpen || !root || root.hidden) return;

      const prevTotal = data?.global?.total ?? -1;
      data = analyze(latestState, historyRows);
      const changed = fromExternal && prevTotal !== -1 && prevTotal !== data.global.total;
      updateHeaderAndBadges(changed);

      if (!resetScroll && ui.tab === "log" && refs?.logResultsHost && refs?.logPoolSelect) {
        if (refs.logGroupSelect) populateLogGroupSelect(refs.logGroupSelect);
        populateLogPoolSelect(refs.logPoolSelect);
        renderLogResults();
      } else {
        renderActiveTab(resetScroll);
      }
    } catch {
      if (token === syncToken && isOpen) host?.localError?.();
    }
  }

  async function open(container, context) {
    root = container;
    host = context;
    isOpen = true;
    mountShell();
    await loadAndRender(context.player, false, true);
    if (isOpen && root && !root.hidden) refs?.backBtn?.focus({preventScroll: true});
  }

  function close() {
    closeClearConfirm(false);
    isOpen = false;
    ++syncToken;
    clearTimeout(flashTimer);
  }

  function handleEscape() {
    if (!confirmEl) return false;
    if (!clearing) {
      playClick();
      closeClearConfirm(true);
    }
    return true;
  }

  function sync(playerState, fromExternal = false) {
    if (!isOpen || !root || root.hidden) return;
    loadAndRender(playerState, fromExternal, false);
  }

  return {open, close, sync, handleEscape};
})();
