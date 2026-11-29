// Reproduce solo los clips de la etapa abierta. Los PNG cubren falta de códec,
// alfa opaco, errores de reproducción y preferencias de movimiento reducido.
window.PomboMotion = {
  create({ stage, image, entry, loop, reduced, isOpen, onEntryEnd }) {
    let generation = 0, controller, stageName, state, loopReady, fallbackTimer;
    const noAlpha = new Set();
    const stageFor = age => age === "6_9" ? "bebe" : age === "14_17" ? "adolescente" : "nino";

    function reset() {
      generation++;
      controller?.abort(); controller = new AbortController();
      clearTimeout(fallbackTimer); loopReady = null;
      stage.dataset.video = "false"; stage.dataset.framing = "center";
      for (const video of [entry, loop]) {
        video.pause(); video.hidden = true;
        video.onended = video.ontimeupdate = video.onseeked = video.onerror = null;
        if (video.hasAttribute("src")) { video.removeAttribute("src"); video.load(); }
      }
    }

    function fallback() {
      reset();
      if (state === "entrada" && isOpen()) {
        const token = generation;
        fallbackTimer = setTimeout(() => { if (token === generation && isOpen()) onEntryEnd(); }, reduced.matches ? 0 : 1200);
      }
    }

    function transparent(video) {
      try {
        const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        // La esquina superior izquierda es transparente en todos los clips aprobados.
        context.drawImage(video, 0, 0, 1, 1, 0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data[3] < 10;
      } catch { return false; }
    }

    function load(video, mode, token) {
      return new Promise(resolve => {
        const signal = controller.signal;
        let timer;
        const finish = ok => {
          clearTimeout(timer);
          video.removeEventListener("loadeddata", ready); video.removeEventListener("error", error);
          signal.removeEventListener("abort", abort); resolve(ok);
        };
        const ready = () => {
          const alpha = transparent(video);
          if (!alpha) noAlpha.add(stageName);
          finish(alpha && token === generation && !reduced.matches && isOpen());
        };
        const error = () => finish(false);
        const abort = () => finish(false);
        video.addEventListener("loadeddata", ready, { once: true });
        video.addEventListener("error", error, { once: true });
        signal.addEventListener("abort", abort, { once: true });
        timer = setTimeout(error, 6000);
        video.muted = true; video.preload = "auto"; video.loop = mode === "bucle";
        video.src = `/app/assets/pombo/${stageName}/pombo-${stageName}-${mode}.webm`;
        video.load();
      });
    }

    function prepareLoop(token) {
      return loopReady ??= load(loop, "bucle", token);
    }

    async function play(video, token) {
      if (token !== generation || !isOpen() || reduced.matches) return;
      video.onerror = () => { if (token === generation) fallback(); };
      try {
        await video.play();
        if (token !== generation) return;
        entry.hidden = video !== entry; loop.hidden = video !== loop;
        stage.dataset.video = "true";
      } catch { if (token === generation) fallback(); }
    }

    async function show(value, age) {
      const nextStage = stageFor(age);
      const same = stageName === nextStage && state === value;
      state = value;
      stage.setAttribute("aria-label", image.alt);
      if (stageName !== nextStage) { reset(); stageName = nextStage; }
      if (!isOpen() || reduced.matches || noAlpha.has(stageName) || !entry.canPlayType('video/webm; codecs="vp8"')) {
        fallback(); return;
      }
      if (!["entrada", "reposo", "responde"].includes(value)) { reset(); return; }
      if (same && stage.dataset.video === "true") return;
      if (value === "entrada") {
        reset(); const token = generation;
        if (!await load(entry, "entrada", token)) { if (token === generation) fallback(); return; }
        if (token !== generation || state !== "entrada") return;
        // El vistazo (frames 0–50) toca el borde derecho del recuadro.
        // El cambio al centro ocurre en los frames fuera de campo, antes del salto.
        const frameEntry = () => {
          stage.dataset.framing = entry.currentTime < 51 / 30 ? "peek" : "center";
          if (entry.currentTime >= 6.3) void prepareLoop(token);
        };
        entry.ontimeupdate = entry.onseeked = frameEntry; frameEntry();
        entry.onended = () => { if (token === generation && state === "entrada") onEntryEnd(); };
        await play(entry, token);
      } else {
        const token = generation;
        if (!controller) controller = new AbortController();
        if (await prepareLoop(token)) {
          if (token !== generation || !["reposo", "responde"].includes(state)) return;
          stage.dataset.framing = "center"; entry.pause(); await play(loop, token);
        } else if (token === generation) fallback();
      }
    }

    reset();
    return { show, close: reset };
  },
};
