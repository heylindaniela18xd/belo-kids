// Subtítulos de lectura: el historial conserva siempre la respuesta completa.
window.PomboCaptions = {
  split(text, limit = 90) {
    const words = text.trim().split(/\s+/).filter(Boolean);
    const parts = [];
    let part = "";
    for (const word of words) {
      if (part && part.length + word.length + 1 > limit) { parts.push(part); part = ""; }
      part += `${part ? " " : ""}${word}`;
      if (/[.!?…]$/.test(word) && part.length >= 35) { parts.push(part); part = ""; }
    }
    if (part) parts.push(part);
    return parts;
  },
  create(element, { reduced, schedule = setTimeout, cancel = clearTimeout }) {
    let timer;
    function stop() {
      cancel(timer); element.hidden = true; element.textContent = "";
      delete element.dataset.fading;
    }
    function start(text) {
      stop();
      const parts = window.PomboCaptions.split(text);
      function next() {
        const part = parts.shift();
        if (!part) { stop(); return; }
        element.textContent = part; element.hidden = false;
        delete element.dataset.fading;
        timer = schedule(() => {
          element.dataset.fading = "true";
          timer = schedule(next, reduced.matches ? 0 : 400);
        }, Math.max(2800, part.length * 60));
      }
      next();
    }
    return { start, stop };
  },
};
