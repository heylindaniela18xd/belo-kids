// Diálogos contenidos por la app, sin usar la capa modal del documento entero.
(() => {
  const phone = document.querySelector(".device");
  if (!phone) return;
  const scrim = document.createElement("div");
  scrim.className = "phone-scrim"; scrim.hidden = true;
  scrim.setAttribute("aria-hidden", "true"); phone.append(scrim);
  let active = null, opener = null, previous = new Map(), generation = 0;

  function focusable(dialog) {
    return [...dialog.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]')]
      .filter(element => !element.hidden && element.getClientRects().length);
  }

  function restore(dialog, focus = true) {
    if (active !== dialog) return;
    previous.forEach((value, element) => { element.inert = value; }); previous.clear();
    delete phone.dataset.overlay; scrim.hidden = true; active = null;
    if (focus && opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  }

  function cancel() {
    if (active && active.dispatchEvent(new Event("cancel", { cancelable: true }))) active.close();
  }

  window.BeloKidsOverlays = {
    open(dialog) {
      if (active === dialog && dialog.open) return;
      const token = ++generation;
      if (active) { const old = active; old.close(); restore(old, false); }
      if (!phone.contains(dialog)) phone.append(dialog);
      opener = document.activeElement; active = dialog;
      dialog.classList.add("phone-dialog"); dialog.setAttribute("aria-modal", "true");
      previous = new Map([...phone.children].filter(element => element !== dialog && element !== scrim && element.tagName !== "DIALOG")
        .map(element => [element, element.inert]));
      previous.forEach((_value, element) => { element.inert = true; });
      phone.dataset.overlay = "true"; scrim.hidden = false;
      const closed = () => {
        if (token !== generation) { dialog.removeEventListener("close", closed); return; }
        if (dialog.open) return;
        dialog.removeEventListener("close", closed); restore(dialog);
      };
      dialog.addEventListener("close", closed);
      dialog.show();
      const focus = dialog.querySelector("[data-dialog-focus]") || focusable(dialog)[0];
      focus?.focus({ preventScroll: true });
    },
  };

  scrim.addEventListener("click", cancel);
  document.addEventListener("keydown", event => {
    if (!active?.open) return;
    if (event.key === "Escape") { event.preventDefault(); cancel(); }
    if (event.key === "Tab") {
      const items = focusable(active);
      const first = items[0], last = items.at(-1);
      if (!first) { event.preventDefault(); return; }
      if (!active.contains(document.activeElement) || (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault(); first.focus();
      } else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    }
  });
})();
