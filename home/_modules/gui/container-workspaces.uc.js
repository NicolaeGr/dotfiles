// ==UserScript==
// @name           container-workspaces
// @description    Zen-style workspaces on top of containers.
//                 A workspace is a group of tabs (stored per tab, survives restarts).
//                 Each workspace has a "home" container (the container it is named after).
//                 Tabs keep their own container; a tab whose container differs from its
//                 workspace's home container gets a coloured line on its right edge.
// @include        main
// ==/UserScript==

// Prefs (about:config / user.js):
//   uc.workspaces.sharedPins  (bool, default false)
//       false: pinned tabs only show in their own workspace
//       true:  pinned tabs show everywhere; selecting one switches to its workspace
//   uc.workspaces.tint        (int, default 8)  strength of the accent wash, in percent
//   uc.workspaces.debug       (bool, default false)  log to the Browser Console
//   uc.workspaces.last        (int, written by the script) last active workspace,
//                             used so new windows open in the workspace you were in

(() => {
  // Firefox keeps moving its modules around, so look the service up defensively:
  // 1) the global the browser window already defines, 2) moz-src, 3) the old resource:// URL
  const CIS_URLS = [
    "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
    "resource://gre/modules/ContextualIdentityService.sys.mjs",
  ];
  function findService() {
    try {
      if (window.ContextualIdentityService)
        return window.ContextualIdentityService;
    } catch (e) {
      console.warn("[workspaces] window global lookup failed:", e.message);
    }
    for (const url of CIS_URLS) {
      try {
        return ChromeUtils.importESModule(url).ContextualIdentityService;
      } catch (e) {
        console.warn("[workspaces] import failed:", url, e.message);
      }
    }
    return null;
  }
  const ContextualIdentityService = findService();
  if (!ContextualIdentityService) {
    console.error("[workspaces] ContextualIdentityService not found, aborting");
    return;
  }

  const XHTML = "http://www.w3.org/1999/xhtml";
  const PREF_SHARED = "uc.workspaces.sharedPins";
  const PREF_DEBUG = "uc.workspaces.debug";
  const PREF_TINT = "uc.workspaces.tint";
  const PREF_LAST = "uc.workspaces.last";
  const TAB_KEY = "uc-workspace"; // SessionStore custom tab value
  const PLACEHOLDER_ATTR = "uc-ws-placeholder"; // tab that backs the empty-workspace page
  const PLACEHOLDER_KEY = "uc-placeholder"; // SessionStore value that survives a restart
  const NO_CONTAINER_COLOR = "#8f8f9d";

  // Fallback palette if the identity object has no colorCode
  const COLORS = {
    blue: "#37adff",
    turquoise: "#00c79a",
    green: "#51cd00",
    yellow: "#ffcb00",
    orange: "#ff9f00",
    red: "#ff613d",
    pink: "#ff4bda",
    purple: "#af51f5",
    toolbar: "#7c7c7d",
  };

  const log = (...args) => {
    if (Services.prefs.getBoolPref(PREF_DEBUG, false)) {
      console.log("[workspaces]", ...args);
    }
  };

  function init() {
    // No workspaces in private windows or popup windows
    if (window.browsingContext?.usePrivateBrowsing) return;
    if (!window.toolbar?.visible) return;
    if (typeof gBrowser === "undefined" || !gBrowser?.tabContainer) {
      log("gBrowser not available, giving up");
      return;
    }

    const identities = () => ContextualIdentityService.getPublicIdentities();
    if (!identities().length) {
      log("no containers defined, nothing to do");
      return;
    }

    const hasWs = (id) => identities().some((i) => i.userContextId === id);
    const firstId = () => identities()[0]?.userContextId ?? 0;
    const identityOf = (id) => identities().find((i) => i.userContextId === id);
    const colorOf = (identity) =>
      identity?.colorCode || COLORS[identity?.color] || COLORS.toolbar;
    const sharedPins = () => Services.prefs.getBoolPref(PREF_SHARED, false);
    const systemPrincipal = () =>
      Services.scriptSecurityManager.getSystemPrincipal();

    // ---------- workspace membership (independent of the tab's container) ----------
    // A workspace id is the userContextId of its home container.

    let SS = null;
    try {
      SS = window.SessionStore ?? null;
    } catch (e) {}
    if (!SS)
      log("SessionStore not found: membership will not survive restarts");

    function getWs(tab) {
      let v = "";
      try {
        v = SS?.getCustomTabValue(tab, TAB_KEY) ?? "";
      } catch (e) {}
      if (!v) v = tab.getAttribute("uc-ws") ?? "";
      const id = Number(v);
      return id && hasWs(id) ? id : null;
    }

    function setWs(tab, id) {
      tab.setAttribute("uc-ws", String(id));
      try {
        if (SS && SS.getCustomTabValue(tab, TAB_KEY) !== String(id)) {
          SS.setCustomTabValue(tab, TAB_KEY, String(id));
        }
      } catch (e) {
        log("setCustomTabValue failed:", e.message);
      }
    }

    // Every tab always belongs to a workspace: unassigned tabs are adopted by the
    // workspace of their container, or the first workspace.
    function wsOf(tab) {
      if (isPlaceholder(tab)) return null;
      let ws = getWs(tab);
      if (ws == null) {
        ws = hasWs(tab.userContextId) ? tab.userContextId : firstId();
        setWs(tab, ws);
      }
      return ws;
    }

    // "Foreign" = the tab's container is not its workspace's home container
    function markTab(tab, ws) {
      const foreign = tab.userContextId !== ws;
      tab.toggleAttribute("uc-foreign", foreign);
      if (foreign) {
        const ident = identityOf(tab.userContextId);
        tab.style.setProperty(
          "--uc-foreign-color",
          ident ? colorOf(ident) : NO_CONTAINER_COLOR,
        );
      } else {
        tab.style.removeProperty("--uc-foreign-color");
      }
    }

    // ---------- state ----------

    const lastPref = Services.prefs.getIntPref(PREF_LAST, 0);
    let active =
      (gBrowser.selectedTab && getWs(gBrowser.selectedTab)) ??
      (hasWs(lastPref) ? lastPref : firstId());
    const lastTab = new Map(); // workspace id -> last selected tab

    const rememberLast = () => {
      try {
        Services.prefs.setIntPref(PREF_LAST, active);
      } catch (e) {}
    };

    // ---------- visibility ----------

    function applyVisibility() {
      if (window.closed) return;
      const shared = sharedPins();
      const current = [];

      for (const tab of Array.from(gBrowser.tabs)) {
        if (tab.closing || isPlaceholder(tab)) continue;
        const ws = wsOf(tab);
        markTab(tab, ws);
        const show = ws === active || (shared && tab.pinned);
        tab.toggleAttribute("uc-ws-hidden", !show);
        if (ws === active) current.push(tab);
      }

      // An empty workspace shows the placeholder page instead of a tab.
      const empty = current.length === 0;
      const placeholderTab = ensurePlaceholder(empty ? active : null);
      root.toggleAttribute("uc-ws-idle", empty);
      if (empty) {
        if (gBrowser.selectedTab !== placeholderTab) {
          gBrowser.selectedTab = placeholderTab;
        }
      } else if (gBrowser.selectedTab === placeholderTab) {
        const target = pickTab(active, current);
        if (target) gBrowser.selectedTab = target;
      }

      // Hide/show after the selection above, so the tab we just left can hide.
      for (const tab of Array.from(gBrowser.tabs)) {
        if (tab.closing || tab.pinned || isPlaceholder(tab)) continue;
        if (tab.hasAttribute("uc-ws-hidden")) {
          if (!tab.hidden && !tab.selected) gBrowser.hideTab(tab);
        } else if (tab.hidden) {
          gBrowser.showTab(tab);
        }
      }
    }

    let pending = 0;
    function scheduleApply() {
      if (pending) return;
      pending = window.setTimeout(() => {
        pending = 0;
        applyVisibility();
      }, 0);
    }

    // ---------- switching ----------

    function switchTo(id) {
      if (id === active) return;
      active = id;
      rememberLast();
      // applyVisibility() selects the workspace's last tab, or the empty
      // placeholder when the workspace has no tabs.
      applyVisibility();
      render();
    }

    // The tab a workspace should show: its last selected tab if still valid,
    // otherwise the first unpinned tab, otherwise whatever is left.
    function pickTab(id, list) {
      const remembered = lastTab.get(id);
      if (
        remembered &&
        !remembered.closing &&
        remembered.isConnected &&
        !isPlaceholder(remembered) &&
        wsOf(remembered) === id
      ) {
        return remembered;
      }
      return list.find((t) => !t.pinned) ?? list[0] ?? null;
    }

    // Selecting a tab of another workspace (Ctrl+Tab on a shared pin, restored session,
    // ...) follows it into that workspace. Foreign tabs do NOT cause this: they belong
    // to the workspace they are shown in.
    gBrowser.tabContainer.addEventListener("TabSelect", (e) => {
      const tab = e.target;
      // Auto-selected hidden tabs and the empty placeholder must not pull the
      // window into another workspace. Schedule a pass so a workspace with real
      // tabs immediately takes the selection back from the placeholder.
      if (isPlaceholder(tab) || tab.hasAttribute("uc-ws-hidden")) {
        scheduleApply();
        return;
      }
      const ws = wsOf(tab);
      lastTab.set(ws, tab);
      if (ws !== active) {
        log("following selected tab into workspace", ws);
        active = ws;
        rememberLast();
        applyVisibility();
        render();
      }
    });

    for (const ev of [
      "TabOpen",
      "TabClose",
      "TabPinned",
      "TabUnpinned",
      "SSTabRestored",
    ]) {
      gBrowser.tabContainer.addEventListener(ev, scheduleApply);
    }

    // ---------- new tabs ----------
    // Every new tab joins the active workspace. Unless a specific container is requested
    // (container 0 / none counts as "unspecified"), it opens in the workspace's home container.
    const origAddTab = gBrowser.addTab;
    gBrowser.addTab = function (url, opts = {}) {
      const home = active;
      opts = {
        ...opts,
        userContextId: opts.userContextId ? opts.userContextId : home,
      };
      const tab = origAddTab.call(this, url, opts);
      if (tab) setWs(tab, home);
      return tab;
    };

    // Tabs dragged in from another window join this window's active workspace,
    // keeping their own container (so they show up as foreign if it differs).
    const origAdoptTab = gBrowser.adoptTab;
    if (typeof origAdoptTab === "function") {
      gBrowser.adoptTab = function (...args) {
        const tab = origAdoptTab.apply(this, args);
        if (tab) {
          setWs(tab, active);
          scheduleApply();
        }
        return tab;
      };
    }

    // ---------- empty workspaces ----------
    // A window always keeps at least one tab. This placeholder is it: it never
    // belongs to a workspace, CSS hides it from the tab strip, and it backs the
    // empty-workspace page. Because Firefox sees it as a normal open tab, closing
    // a workspace's last tab selects the placeholder instead of closing the
    // window.

    function isPlaceholder(tab) {
      return !!tab && tab.hasAttribute(PLACEHOLDER_ATTR);
    }

    function isBlankTab(tab) {
      const spec = tab?.linkedBrowser?.currentURI?.spec ?? "";
      return [
        "about:blank",
        "about:newtab",
        "about:home",
        "chrome://browser/content/blanktab.html",
      ].includes(spec);
    }

    let placeholder = null;

    function attachPlaceholderBrowser(tab) {
      const browser = tab.linkedBrowser;
      if (browser)
        browser.addEventListener("pageshow", onPlaceholderLoaded, true);
    }

    // Firefox and the floating URL bar treat a blank selected tab as reusable.
    // The placeholder must not be reused: a new tab has to open in the active
    // workspace's container, so report it as non-empty.
    function configurePlaceholder(tab) {
      tab.setAttribute(PLACEHOLDER_ATTR, "");
      try {
        Object.defineProperty(tab, "isEmpty", {
          configurable: true,
          get: () => false,
        });
      } catch (e) {}
      attachPlaceholderBrowser(tab);
    }

    function findPlaceholder() {
      if (placeholder?.isConnected) return placeholder;
      placeholder = null;
      for (const tab of gBrowser.tabs) {
        if (isPlaceholder(tab)) {
          placeholder = tab;
          return tab;
        }
        try {
          if (SS?.getCustomTabValue(tab, PLACEHOLDER_KEY) === "1") {
            configurePlaceholder(tab);
            placeholder = tab;
            return tab;
          }
        } catch (e) {}
      }
      return null;
    }

    function markPlaceholder(tab) {
      configurePlaceholder(tab);
      try {
        SS?.setCustomTabValue(tab, PLACEHOLDER_KEY, "1");
      } catch (e) {}
      placeholder = tab;
    }

    function ensurePlaceholder(container) {
      const existing = findPlaceholder();
      if (
        existing &&
        (container == null || existing.userContextId === container)
      ) {
        return existing;
      }
      const tab = origAddTab.call(gBrowser, "about:blank", {
        userContextId: container ?? 0,
        triggeringPrincipal: systemPrincipal(),
      });
      markPlaceholder(tab);
      if (existing) {
        // The old placeholder is hidden and no longer selected; drop it.
        try {
          gBrowser.removeTab(existing);
        } catch (e) {}
      }
      return tab;
    }

    // Ctrl+T and the URL bar reuse a blank tab instead of opening another one.
    // That is fine for the empty page: the first navigation turns the placeholder
    // into a normal tab of the active workspace, and a fresh placeholder takes
    // its place in the background.
    function onPlaceholderLoaded(event) {
      const tab = gBrowser.getTabForBrowser(event.target);
      if (!isPlaceholder(tab) || isBlankTab(tab)) return;
      log("placeholder reused for a real page; promoting it to a tab");
      tab.removeAttribute(PLACEHOLDER_ATTR);
      try {
        delete tab.isEmpty;
      } catch (e) {}
      try {
        SS?.deleteCustomTabValue(tab, PLACEHOLDER_KEY);
      } catch (e) {}
      placeholder = null;
      setWs(tab, active);
      lastTab.set(active, tab);
      ensurePlaceholder(active);
      applyVisibility();
    }

    // Closing a workspace's last tab leaves the empty page in place. The close
    // shortcut only closes the window when no real tab is left anywhere. Wrapping
    // the command (not removeTab itself) keeps Firefox's internal cleanup away.
    const origCloseTabOrWindow = window.BrowserCommands?.closeTabOrWindow;
    if (typeof origCloseTabOrWindow === "function") {
      window.BrowserCommands.closeTabOrWindow = function (event) {
        if (isPlaceholder(gBrowser.selectedTab)) {
          const realTabs = Array.from(gBrowser.tabs).some(
            (t) => !t.closing && !isPlaceholder(t),
          );
          if (!realTabs) window.close();
          return;
        }
        return origCloseTabOrWindow.call(this, event);
      };
    }

    // A lone blank tab from a fresh or empty session becomes the placeholder;
    // restored sessions already have their real tabs and are left alone.
    function adoptInitialTab() {
      const args0 = window.arguments?.[0];
      if (args0 && typeof args0 !== "string") return; // e.g. a tab being torn off
      const tabs = Array.from(gBrowser.tabs).filter((t) => !t.closing);
      if (tabs.length !== 1) return;
      const tab = tabs[0];
      if (isPlaceholder(tab) || getWs(tab) != null || !isBlankTab(tab)) return;
      markPlaceholder(tab);
    }

    // ---------- UI ----------

    const root = document.documentElement;

    const BAR_CSS = `
      /* The sidebar's own bottom buttons live in sidebar-main's shadow DOM.
         Anchor the bar to the launcher's bottom edge instead of adding a child
         inside that shadow tree, and reserve room for it with padding so the
         buttons stay above the bar. */
      #sidebar-container {
        position: relative;
        padding-bottom: var(--uc-ws-bar-height, 0px);
      }
      #uc-ws-bar {
        position: absolute;
        inset-inline: 0;
        bottom: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        padding: 6px 4px;
        border-top: 1px solid color-mix(in srgb, var(--ws-accent) 45%, transparent);
      }
      .uc-ws-btn {
        appearance: none;
        border: none;
        border-radius: 8px;
        width: 32px;
        height: 32px;
        padding: 0;
        display: grid;
        place-items: center;
        background-color: transparent;
        cursor: pointer;
        transition:
          background-color 180ms ease,
          box-shadow 180ms ease;
      }
      .uc-ws-btn:hover,
      .uc-ws-btn[dragover] {
        background-color: color-mix(in srgb, var(--ws-color) 18%, transparent);
      }
      .uc-ws-btn[active] {
        background-color: color-mix(in srgb, var(--ws-color) 30%, transparent);
        box-shadow: inset 0 0 0 1.5px var(--ws-color);
      }
      .uc-ws-icon {
        width: 16px;
        height: 16px;
        background: var(--ws-color);
        mask: var(--ws-icon) center / contain no-repeat;
        filter: grayscale(1) opacity(0.5);
        transition: filter 180ms ease;
      }
      .uc-ws-btn:hover .uc-ws-icon,
      .uc-ws-btn[dragover] .uc-ws-icon {
        filter: grayscale(0.4) opacity(0.85);
      }
      .uc-ws-btn[active] .uc-ws-icon {
        filter: none;
      }
    `;

    const style = document.createElementNS(XHTML, "style");
    style.id = "uc-ws-style";
    style.textContent = `
      /* Registered so the accent and wash can interpolate when the active
         workspace changes. */
      @property --ws-accent {
        syntax: "<color>";
        inherits: true;
        initial-value: ${COLORS.toolbar};
      }
      @property --ws-a {
        syntax: "<color>";
        inherits: true;
        initial-value: transparent;
      }
      @property --ws-b {
        syntax: "<color>";
        inherits: true;
        initial-value: transparent;
      }

      :root {
        --ws-accent: ${COLORS.toolbar};
        transition: --ws-accent 200ms ease;
      }

      .tabbrowser-tab[uc-ws-hidden] { display: none !important; }

      /* The placeholder tab backs the empty-workspace page. It is a real tab
         for Firefox, but never shows in the tab strip. */
      .tabbrowser-tab[uc-ws-placeholder] { display: none !important; }

      #uc-ws-empty {
        position: fixed;
        top: var(--ws-top, 36px);
        left: var(--ws-left, 0px);
        right: 0;
        bottom: 0;
        /* The floating URL bar's input is a fixed element in the normal layer
           (only its results view is promoted to the top layer). This page is
           opaque, so it must not paint over it: the rule below hides it while
           the bar is open. */
        z-index: 3;
        display: none;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        background: Canvas;
        color: CanvasText;
        pointer-events: none;
      }
      :root[uc-ws-idle] #uc-ws-empty { display: flex; }
      /* Never cover the floating URL bar (its input is painted below the
         top-layer results, so an opaque page would hide it). */
      :root:has(
        #urlbar[floatingurlbar-active]:is([focused], [popover-open], [floatingurlbar-hold])
      ) #uc-ws-empty {
        display: none;
      }
      #uc-ws-empty img {
        width: 72px;
        height: 72px;
        opacity: 0.85;
      }
      #uc-ws-empty .uc-ws-empty-title {
        font-size: 1.15em;
        font-weight: 600;
        opacity: 0.9;
      }
      #uc-ws-empty .uc-ws-empty-hint {
        font-size: 0.95em;
        opacity: 0.65;
      }
      #uc-ws-empty button {
        pointer-events: auto;
        margin-top: 6px;
        padding: 6px 14px;
        border-radius: 6px;
        border: 1px solid color-mix(in srgb, CanvasText 25%, transparent);
        background: color-mix(in srgb, var(--ws-accent) 18%, transparent);
        color: inherit;
        font: inherit;
        cursor: pointer;
      }
      #uc-ws-empty button:hover {
        background: color-mix(in srgb, var(--ws-accent) 30%, transparent);
      }

      /* Firefox's own container line is replaced by ours, which only shows on foreign tabs */
      .tabbrowser-tab .tab-context-line { display: none !important; }
      .tabbrowser-tab[uc-foreign] .tab-background {
        background-image: linear-gradient(
          var(--uc-foreign-color, ${NO_CONTAINER_COLOR}),
          var(--uc-foreign-color, ${NO_CONTAINER_COLOR})
        ) !important;
        background-repeat: no-repeat !important;
        background-size: 3px calc(100% - 10px) !important;
        background-position: right center !important;
      }

      /* #vertical-tabs is a flex row by default; make it a column so the tab strip
         and the fallback-placed bar stack correctly */
      #vertical-tabs {
        position: relative; /* fallback anchor if the bar lands here */
        flex-direction: column !important;
      }
      #vertical-tabs > #tabbrowser-tabs {
        min-height: 0;
      }

      ${BAR_CSS}

      /* accent follows the active workspace */
      .tabbrowser-tab[visuallyselected] .tab-background {
        background-color: color-mix(in srgb, var(--ws-accent) 16%, transparent) !important;
      }

      /* one soft wash over the window chrome only (top bar + full-height sidebar).
         --ws-top / --ws-left are set from JS to the toolbox bottom / sidebar right edge. */
      #uc-ws-glow {
        position: fixed;
        inset: 0;
        z-index: 100;
        pointer-events: none;
        transition:
          --ws-a 200ms ease,
          --ws-b 200ms ease;
        background-repeat: no-repeat;
        background-image:
          /* toolbar: strongest at the left, fading out to the right */
          linear-gradient(to right, var(--ws-a, transparent), transparent 70%),
          /* sidebar: starts at the toolbar's left colour, fades downward */
          linear-gradient(to bottom, var(--ws-a, transparent), var(--ws-b, transparent));
        background-size:
          100% var(--ws-top, 36px),
          var(--ws-left, 43px) calc(100% - var(--ws-top, 36px));
        background-position:
          0 0,
          0 var(--ws-top, 36px);
      }
    `;
    document.documentElement.appendChild(style);

    const bar = document.createElementNS(XHTML, "div");
    bar.id = "uc-ws-bar";

    // Keep the reserved space in sync as workspace buttons are added/removed.
    const barObserver = new ResizeObserver(() => {
      root.style.setProperty("--uc-ws-bar-height", bar.offsetHeight + "px");
    });
    barObserver.observe(bar);

    const glow = document.createElementNS(XHTML, "div");
    glow.id = "uc-ws-glow";
    root.appendChild(glow);

    // The page shown when the active workspace has no tabs.
    const empty = document.createElementNS(XHTML, "div");
    empty.id = "uc-ws-empty";
    const emptyLogo = document.createElementNS(XHTML, "img");
    emptyLogo.src = "chrome://branding/content/about-logo.svg";
    emptyLogo.alt = "";
    const emptyTitle = document.createElementNS(XHTML, "div");
    emptyTitle.className = "uc-ws-empty-title";
    const emptyHint = document.createElementNS(XHTML, "div");
    emptyHint.className = "uc-ws-empty-hint";
    emptyHint.textContent = "No tabs open";
    const emptyButton = document.createElementNS(XHTML, "button");
    emptyButton.type = "button";
    emptyButton.textContent = "New tab";
    emptyButton.addEventListener("click", () => openNewTab());
    empty.append(emptyLogo, emptyTitle, emptyHint, emptyButton);
    root.appendChild(empty);

    // Let the new-tab button reuse the floating URL bar's Ctrl+T flow.
    function openNewTab() {
      const command = document.getElementById("floatingUrlbarReplaceNewTab");
      if (typeof command?.doCommand === "function") {
        command.doCommand();
      } else if (window.BrowserCommands?.openTab) {
        window.BrowserCommands.openTab();
      } else if (typeof window.BrowserOpenTab === "function") {
        window.BrowserOpenTab();
      }
    }

    // With containers enabled Firefox turns every new-tab button into a
    // container menu (type="menu" plus a cloned popup), so a plain left click
    // shows that menu instead of opening a tab. Left click should start the
    // floating URL bar; right click keeps the container menu.
    function takeOverNewTabButtons() {
      for (const id of [
        "new-tab-button",
        "tabs-newtab-button",
        "vertical-tabs-newtab-button",
      ]) {
        const btn = document.getElementById(id);
        if (!btn || btn.hasAttribute("uc-ws-click")) continue;
        btn.setAttribute("uc-ws-click", "");
        btn.removeAttribute("type");
        btn.menupopup?.remove();
        btn.querySelector(":scope > .button-menu-dropmarker")?.remove();
        btn.setAttribute("context", "new-tab-button-popup");
        btn.addEventListener(
          "click",
          (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            openNewTab();
          },
          true,
        );
      }
    }

    // Size the wash and the empty page to the toolbox height and sidebar width
    function layoutGlow() {
      const tb = document.getElementById("navigator-toolbox");
      const sb = document.querySelector("sidebar-main"); // custom element, has no id
      const top = tb ? Math.round(tb.getBoundingClientRect().bottom) : 0;
      const left = sb ? Math.round(sb.getBoundingClientRect().right) : 0;
      root.style.setProperty("--ws-top", top + "px");
      root.style.setProperty("--ws-left", left + "px");
    }

    function mount() {
      // The bar overlays the bottom of the launcher, below sidebar-main's own
      // bottom buttons.
      const host =
        document.getElementById("sidebar-container") ??
        document.getElementById("vertical-tabs") ??
        document.querySelector("sidebar-main");
      if (host) {
        log("mounting switcher bar in", host.id || host.localName);
        host.appendChild(bar);
      } else {
        log("no sidebar host found, placing bar after the tab strip");
        document.getElementById("tabbrowser-tabs")?.after(bar);
      }
    }

    const TAB_DRAG_TYPE = "application/x-moz-tabbrowser-tab";

    // Buttons are kept across renders so the active background can transition
    // when switching workspaces instead of being recreated each time.
    const wsButtons = new Map();

    function createButton(id) {
      const btn = document.createElementNS(XHTML, "button");
      btn.className = "uc-ws-btn";

      const icon = document.createElementNS(XHTML, "span");
      icon.className = "uc-ws-icon";
      btn.appendChild(icon);

      btn.addEventListener("click", () => switchTo(id));

      // Drop a tab from this window on a button to move it to that workspace
      btn.addEventListener("dragover", (e) => {
        if (e.dataTransfer?.types?.includes(TAB_DRAG_TYPE)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          btn.setAttribute("dragover", "");
        }
      });
      btn.addEventListener("dragleave", () => btn.removeAttribute("dragover"));
      btn.addEventListener("drop", (e) => {
        btn.removeAttribute("dragover");
        try {
          const tab = e.dataTransfer.mozGetDataAt(TAB_DRAG_TYPE, 0);
          if (!tab || tab.ownerGlobal !== window) return;
          e.preventDefault();
          setWs(tab, id);
          if (tab.selected && id !== active) {
            lastTab.set(id, tab);
            switchTo(id);
          } else {
            applyVisibility();
          }
        } catch (err) {
          log("tab drop failed:", err.message);
        }
      });

      return btn;
    }

    function render() {
      const list = identities();
      const seen = new Set();
      let current = null;
      let index = 0;

      for (const identity of list) {
        const id = identity.userContextId;
        seen.add(id);

        let btn = wsButtons.get(id);
        if (!btn) {
          btn = createButton(id);
          wsButtons.set(id, btn);
        }

        btn.title = ContextualIdentityService.getUserContextLabel(id);
        btn.style.setProperty("--ws-color", colorOf(identity));
        btn.toggleAttribute("active", id === active);
        btn.firstElementChild.style.setProperty(
          "--ws-icon",
          `url("resource://usercontext-content/${identity.icon}.svg")`,
        );
        if (id === active) current = identity;

        if (bar.children[index] !== btn) {
          bar.insertBefore(btn, bar.children[index] ?? null);
        }
        index++;
      }

      while (bar.children.length > index) bar.lastElementChild.remove();
      for (const id of wsButtons.keys()) {
        if (!seen.has(id)) wsButtons.delete(id);
      }

      const accent = colorOf(current);
      const tint = Services.prefs.getIntPref(PREF_TINT, 8);
      emptyTitle.textContent =
        ContextualIdentityService.getUserContextLabel(active);
      root.style.setProperty("--ws-accent", accent);
      glow.style.setProperty(
        "--ws-a",
        `color-mix(in srgb, ${accent} ${tint}%, transparent)`,
      );
      glow.style.setProperty(
        "--ws-b",
        `color-mix(in srgb, ${accent} ${Math.round(tint / 3)}%, transparent)`,
      );
    }

    // ---------- reacting to container / pref changes ----------

    const identityObserver = {
      observe() {
        if (!hasWs(active)) {
          active = -1; // force a switch
          switchTo(firstId());
        } else {
          applyVisibility();
          render();
        }
      },
    };
    const topics = [
      "contextual-identity-created",
      "contextual-identity-updated",
      "contextual-identity-deleted",
    ];
    for (const t of topics) Services.obs.addObserver(identityObserver, t);

    const prefObserver = { observe: () => applyVisibility() };
    Services.prefs.addObserver(PREF_SHARED, prefObserver);

    const tintObserver = { observe: () => render() };
    Services.prefs.addObserver(PREF_TINT, tintObserver);

    window.addEventListener(
      "unload",
      () => {
        for (const t of topics)
          Services.obs.removeObserver(identityObserver, t);
        Services.prefs.removeObserver(PREF_SHARED, prefObserver);
        Services.prefs.removeObserver(PREF_TINT, tintObserver);
        gBrowser.addTab = origAddTab;
        if (typeof origCloseTabOrWindow === "function")
          window.BrowserCommands.closeTabOrWindow = origCloseTabOrWindow;
        if (typeof origAdoptTab === "function")
          gBrowser.adoptTab = origAdoptTab;
      },
      { once: true },
    );

    // ---------- go ----------

    mount();
    takeOverNewTabButtons();
    layoutGlow();
    const ro = new window.ResizeObserver(layoutGlow);
    for (const el of [
      document.getElementById("navigator-toolbox"),
      document.querySelector("sidebar-main"),
    ]) {
      if (el) ro.observe(el);
    }
    window.addEventListener("resize", layoutGlow);

    adoptInitialTab();
    const initial = gBrowser.selectedTab;
    if (initial && !isPlaceholder(initial)) lastTab.set(active, initial);
    rememberLast();
    applyVisibility();
    render();
    log("loaded, active workspace:", active);
  }

  UC_API.Runtime.startupFinished().then(init);
})();
