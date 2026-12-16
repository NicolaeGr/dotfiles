// ==UserScript==
// @name           floating-urlbar-extras
// @description    + buttons start the floating URL bar like Ctrl+T (right click keeps the container menu);
//                 clicking toolbar or sidebar background closes the floating bar like clicking the page does
// @include        main
// ==/UserScript==

(() => {
  const BUTTONS = "#tabs-newtab-button, #vertical-tabs-newtab-button, #new-tab-button";
  const FLOATING_COMMAND = "floatingUrlbarReplaceNewTab";
  const FLOATING_ATTR = "floatingurlbar-active";

  function openNewTab(event) {
    const command = document.getElementById(FLOATING_COMMAND);
    if (command) command.doCommand();
    else window.BrowserCommands.openTab({ event });
  }

  // With containers enabled every + button is a type="menu" button whose popup
  // opens on mousedown, so the press has to be stopped before it gets there.
  function interceptButton(event) {
    const button = event.target.closest?.(BUTTONS);
    if (!button || event.button !== 0 || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === "click") openNewTab(event);
  }

  function onButtonKey(event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (!event.target.closest?.(BUTTONS)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openNewTab(event);
  }

  // The floating bar closes when its input loses focus, but toolbar and
  // sidebar backgrounds don't take focus when clicked.
  function dismissOnOutsideClick(event) {
    if (event.button !== 0) return;
    const urlbar = document.getElementById("urlbar");
    if (!urlbar?.hasAttribute(FLOATING_ATTR) || !gURLBar.focused) return;
    if (urlbar.contains(event.target) || event.target.closest?.("menupopup, panel")) return;
    gURLBar.inputField.blur();
  }

  for (const type of ["mousedown", "mouseup", "click"]) window.addEventListener(type, interceptButton, true);
  window.addEventListener("keydown", onButtonKey, true);
  window.addEventListener("click", dismissOnOutsideClick);
})();
