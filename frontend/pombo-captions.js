// Subtítulos de lectura: el historial conserva siempre la respuesta completa.
// Ritmo de habla estimado (español, velocidad 1) mientras la duración del audio aún no se conoce.
const CAPTION_CHARS_PER_SECOND = 15;
const CAPTION_END_BEAT_MS = 600;
const CAPTION_TYPE_MS = 15;
const CAPTION_HOLD_MIN_MS = 1200;
const CAPTION_HOLD_PER_CHAR_MS = 45;
window.PomboCaptions = {
  CHARS_PER_SECOND: CAPTION_CHARS_PER_SECOND,
  split(text, limit = 42) {
    const words = text.trim().split(/\s+/).filter(Boolean);
    const parts = [];
    let part = "", count = 0;
    for (const word of words) {
      if (part && (part.length + word.length + 1 > limit || count >= 3)) { parts.push(part); part = ""; count = 0; }
      part += `${part ? " " : ""}${word}`;
      count++;
      if (/[,.!?;:…]$/.test(word) && part.length >= 12) { parts.push(part); part = ""; count = 0; }
    }
    if (part) parts.push(part);
    return parts;
  },
  create(element, { reduced, announcement, schedule = setTimeout, cancel = clearTimeout, frame, cancelFrame }) {
    let timer, frameId, finisher, mode = null;
    // Sin rAF se vuelve a un temporizador de ~50 ms.
    if (!frame) {
      if (typeof requestAnimationFrame === "function") { frame = callback => requestAnimationFrame(callback); cancelFrame = id => cancelAnimationFrame(id); }
      else { frame = callback => schedule(callback, 50); cancelFrame = id => cancel(id); }
    }
    function graphemes(part) {
      return typeof Intl.Segmenter === "function"
        ? Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(part), item => item.segment)
        : Array.from(part);
    }
    function stop() {
      cancel(timer); if (frameId !== undefined) cancelFrame(frameId); frameId = undefined; mode = null; finisher = null;
      element.hidden = true; element.textContent = "";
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
        const characters = graphemes(part);
        element.textContent = ""; element.hidden = false;
        delete element.dataset.fading;
        function hold() {
          timer = schedule(() => {
            element.dataset.fading = "true";
            timer = schedule(next, reduced.matches ? 0 : 400);
          }, Math.max(CAPTION_HOLD_MIN_MS, part.length * CAPTION_HOLD_PER_CHAR_MS));
        }
        function type() {
          element.textContent += characters.shift();
          if (characters.length) timer = schedule(type, CAPTION_TYPE_MS);
          else hold();
        }
        if (reduced.matches) { element.textContent = part; hold(); }
        else type();
      }
      mode = "fixed";
      next();
    }
    // Modo sincronizado con la voz: clock() devuelve { currentTime, duration } del audio en curso.
    function follow(text, clock) {
      stop();
      const parts = window.PomboCaptions.split(text);
      if (!parts.length) return;
      mode = "follow";
      if (announcement) announcement.textContent = text;
      const glyphs = parts.map(graphemes);
      const total = parts.reduce((sum, part) => sum + part.length, 0);
      const ends = []; let acc = 0;
      for (const part of parts) { acc += part.length; ends.push(acc); }
      let shownPart = -1, shownCount = -1;
      function render(index, count) {
        if (index === shownPart && count === shownCount) return;
        shownPart = index; shownCount = count;
        element.hidden = false; delete element.dataset.fading;
        element.textContent = count >= glyphs[index].length ? parts[index] : glyphs[index].slice(0, count).join("");
      }
      function tick() {
        frameId = undefined;
        if (mode !== "follow") return;
        let time = 0, duration = NaN;
        try { const state = clock() || {}; time = Number(state.currentTime) || 0; duration = Number(state.duration); } catch {}
        // Duración real en cuanto es finita; antes, estimada por ritmo de habla.
        const length = Number.isFinite(duration) && duration > 0 ? duration : total / CAPTION_CHARS_PER_SECOND;
        const position = Math.min(1, Math.max(0, time / length)) * total;
        let index = ends.findIndex(end => position < end);
        if (index < 0) index = parts.length - 1;
        const startAt = index ? ends[index - 1] : 0;
        const progress = (position - startAt) / parts[index].length;
        const count = reduced.matches ? glyphs[index].length : Math.min(glyphs[index].length, Math.max(1, Math.ceil(progress * glyphs[index].length)));
        render(index, count);
        frameId = frame(tick);
      }
      function finish() {
        mode = "ending";
        if (frameId !== undefined) cancelFrame(frameId); frameId = undefined;
        render(parts.length - 1, glyphs[parts.length - 1].length);
        timer = schedule(stop, CAPTION_END_BEAT_MS);
      }
      finisher = finish;
      tick();
    }
    // Fin natural del audio: muestra la última parte completa y oculta tras una pausa breve.
    function finish() { if (mode === "follow") finisher(); }
    // Detiene solo el modo sincronizado (el audio se cortó); respeta el cierre ya en curso y el reloj fijo.
    function halt() { if (mode === "follow") stop(); }
    return { start, follow, finish, halt, stop, get following() { return mode === "follow"; } };
  },
};
