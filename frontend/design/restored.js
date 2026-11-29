window.BeloKidsDesign = {
  bikeArt() {
    return '<div class="bike-art" aria-label="Ilustración de tu bici"><svg viewBox="0 0 200 110" fill="none" aria-hidden="true"><circle cx="45" cy="77" r="27" stroke="#0d1e44" stroke-width="5"/><circle cx="156" cy="77" r="27" stroke="#0d1e44" stroke-width="5"/><path d="M45 77 77 31 111 77H45l22-34h64l25 34M111 77l24-56h-16M66 26h25" stroke="#6b00f9" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="111" cy="77" r="6" fill="#00ffb2"/></svg></div>';
  },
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
