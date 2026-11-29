window.BeloKidsDesign = {
  syncNav() {
    const nav = document.querySelector(".design-nav");
    if (!nav) return;
    const active = nav.querySelector('[aria-selected="true"]');
    nav.querySelectorAll(".bk-tab").forEach(button => button.classList.toggle("active", button === active));
    const indicator = nav.querySelector(".nav-indicator"), slot = active?.querySelector("span");
    if (!indicator || !slot) { if (indicator) indicator.hidden = true; return; }
    nav.style.setProperty("--indicator-x", `${slot.getBoundingClientRect().left - nav.getBoundingClientRect().left}px`);
    indicator.hidden = false;
  },
};
addEventListener("resize", () => window.BeloKidsDesign.syncNav());
document.fonts.ready.then(() => window.BeloKidsDesign.syncNav());
document.querySelector("[data-family-options]")?.addEventListener("click", () => {
  const options = document.getElementById("family-options");
  options.open = !options.open;
});
document.getElementById("family-options")?.addEventListener("toggle", event => {
  document.querySelector("[data-family-options]").setAttribute("aria-expanded", String(event.target.open));
});
