// ==UserScript==
// @name           workspaces
// @description    Zen-style workspaces: sets of tabs, each bound to its own container
// @include        main
// ==/UserScript==

// A workspace's name and colour are its container's, so cookies, logins and
// cache are separate per workspace. Deleting the container deletes the workspace.
//
// Prefs:
//   uc.workspaces.list        JSON, written by the script: [{ id, icon, container }]
//   uc.workspaces.lastActive  id of the last active workspace, used for new windows
//
// Shortcuts: Ctrl+Alt+1..9 switch to the nth workspace.
// Browser Console: UCWorkspaces.{list, active, switchTo, create, moveTabs, ...}

(() => {
  if (window.browsingContext?.usePrivateBrowsing || !window.toolbar?.visible) return;

  const XHTML = "http://www.w3.org/1999/xhtml";
  const PREF_LIST = "uc.workspaces.list";
  const PREF_LAST = "uc.workspaces.lastActive";
  const TAB_KEY = "uc-ws-id";
  const HIDDEN_BY = "uc-workspaces";
  const TAB_DRAG_TYPE = "application/x-moz-tabbrowser-tab";

  const COLORS = {
    blue: "#37adff",
    turquoise: "#00c79a",
    green: "#51cd00",
    yellow: "#ffcb00",
    orange: "#ff9f00",
    red: "#ff613d",
    pink: "#ff4bda",
    purple: "#af51f5",
  };

  const newId = () => Services.uuid.generateUUID().toString().slice(1, 9);
  const containers = () => ContextualIdentityService.getPublicIdentities();
  const identity = (id) => (id ? ContextualIdentityService.getPublicIdentityFromId(id) : null);
  const labelOf = (id) => ContextualIdentityService.getUserContextLabel(id);
  const nameOf = (ws) => (ws ? labelOf(ws.container) : "");
  const colorOf = (ws) => COLORS[identity(ws?.container)?.color] ?? COLORS.blue;
  const toColor = (c) => (c in COLORS ? c : "blue");

  function containerFor(name, color, taken) {
    const free = containers().find((c) => labelOf(c.userContextId) === name && !taken.has(c.userContextId));
    return free?.userContextId ?? ContextualIdentityService.create(name, "fingerprint", toColor(color)).userContextId;
  }

  // Drops workspaces whose container is gone and gives entries without one
  // (older formats) a container, so every workspace has exactly one.
  function readList() {
    let raw;
    try {
      raw = JSON.parse(Services.prefs.getStringPref(PREF_LIST, ""));
    } catch {}
    if (!Array.isArray(raw)) raw = [];

    const taken = new Set();
    const list = [];
    for (const ws of raw) {
      let container = ws.container;
      if (!container && ws.name) container = containerFor(ws.name, ws.color, taken);
      if (!identity(container) || taken.has(container)) continue;
      taken.add(container);
      list.push({ id: ws.id || newId(), icon: ws.icon ?? "", container });
    }

    if (!list.length) {
      const seed = containers().map((c) => c.userContextId);
      if (!seed.length) seed.push(containerFor("Home", "blue", taken));
      for (const container of seed) list.push({ id: newId(), icon: "", container });
    }

    if (JSON.stringify(list) !== JSON.stringify(raw)) saveList(list);
    return list;
  }

  function saveList(next) {
    Services.prefs.setStringPref(PREF_LIST, JSON.stringify(next));
  }

  function init() {
    const SS = window.SessionStore;
    const root = document.documentElement;

    let list = readList();
    const byId = (id) => list.find((w) => w.id === id);

    let active = Services.prefs.getStringPref(PREF_LAST, "");
    if (!byId(active)) active = list[0].id;

    const liveTabs = () => Array.from(gBrowser.tabs).filter((t) => !t.closing);

    function wsOf(tab) {
      let id = SS.getCustomTabValue(tab, TAB_KEY);
      if (!byId(id)) {
        id = active;
        SS.setCustomTabValue(tab, TAB_KEY, id);
      }
      return id;
    }

    function setWs(tab, id) {
      SS.setCustomTabValue(tab, TAB_KEY, id);
    }

    const tabsOf = (id) => liveTabs().filter((t) => wsOf(t) === id);

    function mostRecent(tabs) {
      return tabs.reduce((best, t) => (!best || t.lastAccessed > best.lastAccessed ? t : best), null);
    }

    // ---------- visibility ----------

    const hiddenByUs = (tab) => {
      const by = SS.getCustomTabValue(tab, "hiddenBy");
      return !by || by === HIDDEN_BY;
    };

    // gBrowser.hideTab refuses pinned tabs, but they must leave Firefox's
    // visible set too, or closing a tab would select another workspace's pin.
    function hide(tab) {
      if (!tab.pinned) {
        gBrowser.hideTab(tab, HIDDEN_BY);
        return;
      }
      gBrowser.replaceInSuccession(tab, gBrowser.getSuccessor(tab));
      gBrowser.setSuccessor(tab, null);
      tab.setAttribute("hidden", "true");
      gBrowser.tabContainer._invalidateCachedVisibleTabs();
      SS.setCustomTabValue(tab, "hiddenBy", HIDDEN_BY);
    }

    function apply() {
      if (window.closed) return;
      const selected = gBrowser.selectedTab;
      if (selected && !selected.closing) {
        const ws = wsOf(selected);
        if (ws !== active) setActive(ws);
      }

      for (const tab of liveTabs()) {
        tab.toggleAttribute("uc-ws-foreign", tab.userContextId !== byId(wsOf(tab))?.container);
        if (wsOf(tab) === active) {
          if (tab.hidden && hiddenByUs(tab)) gBrowser.showTab(tab);
        } else if (!tab.hidden && !tab.selected) {
          hide(tab);
        }
      }

      for (const group of gBrowser.tabGroups ?? []) {
        const mine = group.tabs.some((t) => !t.closing && wsOf(t) === active);
        group.toggleAttribute("uc-ws-other", !mine);
      }

      render();
    }

    let pending = 0;
    function scheduleApply() {
      if (pending) return;
      pending = window.setTimeout(() => {
        pending = 0;
        apply();
      }, 0);
    }

    function setActive(id) {
      active = id;
      Services.prefs.setStringPref(PREF_LAST, id);
    }

    // ---------- switching and moving ----------

    function openTabHere() {
      const tab = gBrowser.addTrustedTab(window.BROWSER_NEW_TAB_URL, { skipAnimation: true });
      gBrowser.selectedTab = tab;
      return tab;
    }

    function switchTo(id) {
      if (!byId(id) || id === active) return;
      setActive(id);
      const tabs = tabsOf(id);
      for (const t of tabs) if (t.hidden && hiddenByUs(t)) gBrowser.showTab(t);
      const target = mostRecent(tabs.filter((t) => !t.hidden));
      if (target) gBrowser.selectedTab = target;
      else openTabHere();
      apply();
    }

    function moveTabs(tabs, id) {
      if (!byId(id)) return;
      for (const t of tabs) setWs(t, id);
      if (id !== active && tabs.includes(gBrowser.selectedTab)) {
        const rest = tabsOf(active).filter((t) => !t.hidden && !tabs.includes(t));
        const next = mostRecent(rest);
        if (next) gBrowser.selectedTab = next;
        else openTabHere();
      }
      apply();
    }

    // ---------- workspace list ----------

    function update(id, changes) {
      saveList(list.map((w) => (w.id === id ? { ...w, ...changes } : w)));
    }

    function editContainer(id, { name, color }) {
      const ws = byId(id);
      const c = identity(ws?.container);
      if (!c) return;
      ContextualIdentityService.update(c.userContextId, name ?? labelOf(c.userContextId), c.icon, color ?? c.color);
    }

    const taken = () => new Set(list.map((w) => w.container));

    function create(name, opts = {}) {
      const usedColors = new Set(list.map((w) => identity(w.container)?.color));
      const color = opts.color ?? Object.keys(COLORS).find((c) => !usedColors.has(c)) ?? "blue";
      const used = taken();
      const container = identity(opts.container) && !used.has(opts.container) ? opts.container : containerFor(name, color, used);
      const ws = { id: newId(), icon: opts.icon ?? "", container };
      saveList([...list, ws]);
      return ws.id;
    }

    function remove(id) {
      if (list.length < 2 || !byId(id)) return;
      const fallback = list.find((w) => w.id !== id).id;
      for (const t of tabsOf(id)) setWs(t, fallback);
      if (active === id) switchTo(fallback);
      saveList(list.filter((w) => w.id !== id));
    }

    function reorder(id, delta) {
      const i = list.findIndex((w) => w.id === id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= list.length) return;
      const next = [...list];
      [next[i], next[j]] = [next[j], next[i]];
      saveList(next);
    }

    function ask(title, label, value = "") {
      const input = { value };
      return Services.prompt.prompt(window, title, label, input, null, {}) ? input.value.trim() : null;
    }

    // ---------- new tabs ----------

    // Fresh tabs (Ctrl+T, URL bar, bookmarks, external links) open in the
    // workspace's container. Restored tabs, links and popups keep the one they come with.
    const origAddTab = gBrowser.addTab;
    gBrowser.addTab = function (uri, options = {}) {
      const container = byId(active)?.container;
      const fresh =
        options.userContextId == null &&
        !options.relatedToCurrent &&
        !options.openerBrowser &&
        !options.openWindowInfo &&
        !options.referrerInfo?.originalReferrer &&
        !options.skipLoad &&
        options.insertTab !== false;
      if (fresh && identity(container)) {
        options = { ...options, userContextId: container };
      }
      return origAddTab.call(this, uri, options);
    };

    // SessionStore carries the old window's value over to an adopted tab
    const origAdoptTab = gBrowser.adoptTab;
    gBrowser.adoptTab = function (...args) {
      const tab = origAdoptTab.apply(this, args);
      if (tab) {
        setWs(tab, active);
        scheduleApply();
      }
      return tab;
    };

    // ---------- events ----------

    const tc = gBrowser.tabContainer;
    tc.addEventListener("TabOpen", (e) => {
      wsOf(e.target);
      scheduleApply();
    });
    tc.addEventListener("TabSelect", (e) => {
      if (wsOf(e.target) !== active) apply();
    });
    for (const ev of ["TabPinned", "TabUnpinned", "SSTabRestoring", "TabGroupCreate", "TabGroupRemoved"]) {
      tc.addEventListener(ev, scheduleApply);
    }

    // A tab joining a group or split view joins the workspace of its new neighbours
    tc.addEventListener("TabGrouped", (e) => {
      const tab = e.detail;
      const other = e.target.tabs.find((t) => t !== tab && !t.closing);
      if (other) setWs(tab, wsOf(other));
      scheduleApply();
    });
    tc.addEventListener("SplitViewCreated", (e) => {
      for (const t of e.target.tabs ?? []) setWs(t, active);
      scheduleApply();
    });

    window.addEventListener("SSWindowRestored", () => apply());

    window.addEventListener(
      "keydown",
      (e) => {
        if (!e.ctrlKey || !e.altKey || e.shiftKey || e.metaKey) return;
        const n = Number(e.code.replace(/^Digit/, ""));
        if (!Number.isInteger(n) || n < 1 || n > 9 || !list[n - 1]) return;
        e.preventDefault();
        e.stopPropagation();
        switchTo(list[n - 1].id);
      },
      true,
    );

    const listObserver = {
      observe() {
        list = readList();
        if (!byId(active)) setActive(list[0].id);
        apply();
      },
    };
    Services.prefs.addObserver(PREF_LIST, listObserver);

    const containerTopics = ["contextual-identity-updated", "contextual-identity-deleted"];
    const containerObserver = {
      observe: (_, topic) => (topic === "contextual-identity-deleted" ? listObserver.observe() : render()),
    };
    for (const t of containerTopics) Services.obs.addObserver(containerObserver, t);

    window.addEventListener(
      "unload",
      () => {
        Services.prefs.removeObserver(PREF_LIST, listObserver);
        for (const t of containerTopics) Services.obs.removeObserver(containerObserver, t);
      },
      { once: true },
    );

    // ---------- switcher ----------

    const bar = document.createElementNS(XHTML, "div");
    bar.id = "uc-ws-bar";

    function workspaceButton(ws) {
      const btn = document.createElementNS(XHTML, "button");
      btn.className = "uc-ws-btn";
      btn.dataset.id = ws.id;
      btn.title = nameOf(ws);
      btn.textContent = ws.icon || [...nameOf(ws)][0]?.toUpperCase() || "?";
      btn.toggleAttribute("uc-ws-emoji", !!ws.icon);
      btn.toggleAttribute("active", ws.id === active);
      btn.style.setProperty("--uc-ws-btn-color", colorOf(ws));
      btn.addEventListener("click", () => switchTo(ws.id));
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        menu.dataset.id = ws.id;
        menu.openPopupAtScreen(e.screenX, e.screenY, true, e);
      });
      btn.addEventListener("dragover", (e) => {
        if (!e.dataTransfer?.types?.includes(TAB_DRAG_TYPE)) return;
        e.preventDefault();
        btn.setAttribute("dragover", "");
      });
      btn.addEventListener("dragleave", () => btn.removeAttribute("dragover"));
      btn.addEventListener("drop", (e) => {
        btn.removeAttribute("dragover");
        const tab = e.dataTransfer.mozGetDataAt(TAB_DRAG_TYPE, 0);
        if (!tab || tab.ownerGlobal !== window) return;
        e.preventDefault();
        e.stopPropagation();
        const tabs = tab.multiselected ? gBrowser.selectedTabs : [tab];
        moveTabs(tabs, ws.id);
      });
      return btn;
    }

    const addBtn = document.createElementNS(XHTML, "button");
    addBtn.className = "uc-ws-btn uc-ws-add";
    addBtn.title = "New workspace";
    addBtn.textContent = "+";
    addBtn.addEventListener("click", () => {
      const name = ask("New workspace", "Name:");
      if (name) switchTo(create(name));
    });

    function render() {
      bar.replaceChildren(...list.map(workspaceButton), addBtn);
      const ws = byId(active);
      root.style.setProperty("--uc-ws-accent", colorOf(ws));
      root.setAttribute("uc-ws-name", nameOf(ws));
    }

    function mount() {
      const vertical = document.getElementById("vertical-tabs");
      const tabs = document.getElementById("tabbrowser-tabs");
      if (vertical && tabs?.parentElement === vertical) tabs.after(bar);
      else (document.getElementById("TabsToolbar-customization-target") ?? tabs?.parentElement)?.append(bar);
    }

    // ---------- menus ----------

    const menu = document.createXULElement("menupopup");
    menu.id = "uc-ws-menu";
    document.getElementById("mainPopupSet").appendChild(menu);

    function item(label, oncommand, attrs = {}) {
      const mi = document.createXULElement("menuitem");
      mi.setAttribute("label", label);
      for (const [k, v] of Object.entries(attrs)) mi.setAttribute(k, v);
      mi.addEventListener("command", oncommand);
      return mi;
    }

    function submenu(label, children) {
      const m = document.createXULElement("menu");
      m.setAttribute("label", label);
      const p = document.createXULElement("menupopup");
      p.append(...children);
      m.append(p);
      return m;
    }

    menu.addEventListener("popupshowing", (e) => {
      if (e.target !== menu) return;
      const ws = byId(menu.dataset.id);
      if (!ws) return e.preventDefault();
      const i = list.indexOf(ws);

      const current = identity(ws.container);
      const colorItems = Object.keys(COLORS).map((c) =>
        item(c[0].toUpperCase() + c.slice(1), () => editContainer(ws.id, { color: c }), {
          type: "radio",
          checked: String(current?.color === c),
        }),
      );
      const owner = (c) => list.find((w) => w.container === c.userContextId);
      const containerItems = [
        ...containers().map((c) => {
          const other = owner(c);
          const label = labelOf(c.userContextId) + (other && other !== ws ? ` (${nameOf(other)})` : "");
          return item(label, () => update(ws.id, { container: c.userContextId }), {
            type: "radio",
            checked: String(ws.container === c.userContextId),
            disabled: String(!!other && other !== ws),
          });
        }),
        document.createXULElement("menuseparator"),
        item("New container…", () => {
          const name = ask("New container", "Name:", nameOf(ws));
          if (name) update(ws.id, { container: containerFor(name, current?.color, new Set(containers().map((c) => c.userContextId))) });
        }),
      ];

      menu.replaceChildren(
        item("Rename…", () => {
          const name = ask("Rename workspace", "Renames its container too:", nameOf(ws));
          if (name) editContainer(ws.id, { name });
        }),
        item("Icon…", () => {
          const icon = ask("Workspace icon", "An emoji or a short label (leave empty to use the first letter):", ws.icon);
          if (icon != null) update(ws.id, { icon });
        }),
        submenu("Colour", colorItems),
        submenu("Container", containerItems),
        document.createXULElement("menuseparator"),
        item("Move up", () => reorder(ws.id, -1), { disabled: String(i === 0) }),
        item("Move down", () => reorder(ws.id, 1), { disabled: String(i === list.length - 1) }),
        document.createXULElement("menuseparator"),
        item("Delete workspace (keeps the container)", () => remove(ws.id), { disabled: String(list.length < 2) }),
      );
    });

    const tabMenu = document.getElementById("tabContextMenu");
    const moveMenu = document.createXULElement("menu");
    moveMenu.id = "uc-ws-move-tab";
    moveMenu.setAttribute("label", "Move to workspace");
    const movePopup = document.createXULElement("menupopup");
    moveMenu.append(movePopup);
    (document.getElementById("context_moveTabOptions") ?? tabMenu?.lastElementChild)?.after(moveMenu);

    movePopup.addEventListener("popupshowing", () => {
      const tab = window.TabContextMenu?.contextTab;
      const tabs = tab?.multiselected ? gBrowser.selectedTabs : tab ? [tab] : [];
      const current = tab ? wsOf(tab) : null;
      movePopup.replaceChildren(
        ...list.map((ws) =>
          item(nameOf(ws), () => moveTabs(tabs, ws.id), { disabled: String(ws.id === current) }),
        ),
      );
    });

    // ---------- go ----------

    window.UCWorkspaces = {
      get list() {
        return list;
      },
      get active() {
        return active;
      },
      wsOf,
      switchTo,
      create,
      remove,
      update,
      moveTabs,
    };

    mount();
    apply();
  }

  UC_API.Runtime.startupFinished().then(init);
})();
