// Subtítulos de lectura: el historial conserva siempre la respuesta completa.
window.PomboCaptions = {
  split(text, limit = 48) {
    const words = text.trim().split(/\s+/).filter(Boolean);
    const parts = [];
    let part = "", count = 0;
    for (const word of words) {
      if (part && (part.length + word.length + 1 > limit || count >= 7)) { parts.push(part); part = ""; count = 0; }
      part += `${part ? " " : ""}${word}`;
      count++;
      if (/[,.!?;:…]$/.test(word) && part.length >= 12) { parts.push(part); part = ""; count = 0; }
    }
    if (part) parts.push(part);
    return parts;
  },
  create(element, { reduced, announcement, schedule = setTimeout, cancel = clearTimeout }) {
    let timer;
    function stop() {
      cancel(timer); element.hidden = true; element.textContent = "";
      if (announcement) announcement.textContent = "";
      delete element.dataset.fading;
    }
    function start(text) {
      stop();
      const parts = window.PomboCaptions.split(text);
      if (announcement) announcement.textContent = text;
      function next() {
        const part = parts.shift();
        if (!part) { stop(); return; }
        const characters = typeof Intl.Segmenter === "function"
          ? Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(part), item => item.segment)
          : Array.from(part);
        element.textContent = ""; element.hidden = false;
        delete element.dataset.fading;
        function hold() {
          timer = schedule(() => {
            element.dataset.fading = "true";
            timer = schedule(next, reduced.matches ? 0 : 400);
          }, Math.max(2800, part.length * 60));
        }
        function type() {
          element.textContent += characters.shift();
          if (characters.length) timer = schedule(type, 28);
          else hold();
        }
        if (reduced.matches) { element.textContent = part; hold(); }
        else type();
      }
      next();
    }
    return { start, stop };
  },
};
