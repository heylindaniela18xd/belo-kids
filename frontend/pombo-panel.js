(() => {
  const S = window.BeloKidsShared;
  const panel = document.getElementById("pombo-panel");
  const image = document.getElementById("pombo-actor");
  const messages = document.getElementById("pombo-messages");

  function appendMessage(text, role) {
    const id = role === "user" ? "pombo-user-message" : "pombo-answer";
    document.getElementById(id)?.removeAttribute("id");
    const bubble = document.createElement("p");
    bubble.id = id;
    bubble.className = `pombo-message ${role}`;
    bubble.textContent = text;
    messages.append(bubble);
    messages.scrollTop = messages.scrollHeight;
  }
  const mute = document.getElementById("pombo-mute");
  const status = document.getElementById("pombo-status");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const captions = window.PomboCaptions.create(document.getElementById("pombo-caption"), { reduced, announcement: document.getElementById("pombo-caption-announcement") });
  let latestAnswer = "";
  const poses = { entrada: "saludando", reposo: "base", escucha: "base", pensando: "husmeando",
    responde: "saludando", celebra: "feliz", protege: "protegiendo", triste: "triste", duerme: "durmiendo" };
  let wallet, actorId, responseId = null, active = false, current = "reposo", request = null;
  let player = null, objectUrl = null, idleTimer, stateTimer, version = 0;
  let audioContext = null, decodedPlayer = null;
  // Reloj del audio en curso: mientras exista, los subtítulos siguen la voz en vez de un ritmo fijo.
  let audioClock = null;
  const captionsVisible = () => panel.open && panel.dataset.chatHidden === "true";
  function showCaptions() {
    if (!latestAnswer) return;
    if (audioClock) captions.follow(latestAnswer, audioClock); else captions.start(latestAnswer);
  }
  function syncCaptions(clock) {
    audioClock = clock;
    if (captionsVisible()) showCaptions();
  }
  const supportsMse = () => typeof MediaSource !== "undefined" && MediaSource.isTypeSupported("audio/mpeg");
  function unlockAudio() {
    // Safari conserva el AudioContext activado por el toque, también después de fetch.
    if (supportsMse()) return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    try {
      audioContext ??= new AudioContextClass();
      void audioContext.resume().catch(() => {});
    } catch { /* El texto permanece disponible. */ }
  }
  let pending = false, afterSpeech = "reposo";
  const motion = window.PomboMotion.create({
    stage: document.getElementById("pombo-stage"), image,
    entry: document.getElementById("pombo-entry"), loop: document.getElementById("pombo-loop"), reduced,
    isOpen: () => panel.open && !document.hidden,
    onEntryEnd: () => setState(pending ? "pensando" : wallet?.saldo.estado_billetera === "congelada" ? "protege" : "reposo"),
  });

  function setState(value) {
    current = value;
    image.src = S.getPomboAsset(wallet?.hijo.plantilla_edad, poses[value] || "base");
    image.alt = `Pombo ${value === "pensando" ? "pensando" : value === "protege" ? "cuidando tu billetera" : value}`;
    image.dataset.state = reduced.matches ? "fijo" : value;
    void motion.show(value, wallet?.hijo.plantilla_edad);
    status.textContent = value === "pensando" ? "Pombo está pensando…" : value === "responde" ? "Pombo responde" : "Pombo está con vos";
    clearTimeout(idleTimer);
    if (panel.open && value === "reposo") idleTimer = setTimeout(() => setState("duerme"), 30_000);
  }

  function stopAudio() {
    version++;
    audioClock = null; captions.halt();
    request?.abort(); request = null;
    if (player) { player.pause(); player.removeAttribute("src"); player.load(); player = null; }
    if (decodedPlayer) { decodedPlayer.onended = null; decodedPlayer.stop(); decodedPlayer.disconnect(); decodedPlayer = null; }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }

  function renderMute() {
    const label = active ? "Silenciar a Pombo" : "Activar sonido de Pombo";
    mute.setAttribute("aria-label", label); mute.title = label;
    mute.setAttribute("aria-pressed", String(!active));
    mute.querySelector(".voice-off").toggleAttribute("hidden", active);
    mute.querySelector(".voice-on").toggleAttribute("hidden", !active);
  }

  function muteAudio() {
    active = false; stopAudio();
    renderMute();
  }

  async function listen() {
    stopAudio();
    if (!panel.open || !active || !wallet?.politica.voz_pombo_habilitada || !responseId) return;
    const turn = version;
    request = new AbortController();
    let source;
    try {
      // MSE permite reproducir los bytes MP3 conforme llegan, sin esperar a un blob completo.
      const mse = supportsMse();
      player = new Audio();
      // Duración fiable solo al terminar el streaming MSE (antes crece con los bytes anexados).
      let streamDone = !mse;
      const mediaClock = () => ({ currentTime: player?.currentTime, duration: streamDone ? player?.duration : NaN });
      player.onplaying = () => { if (turn === version) { setState("responde"); if (!audioClock) syncCaptions(mediaClock); } };
      player.onended = () => { if (turn === version) { captions.finish(); stopAudio(); setState(afterSpeech); } };
      player.onerror = () => { if (turn === version) { stopAudio(); setState(afterSpeech); } };
      if (mse) {
        source = new MediaSource(); objectUrl = URL.createObjectURL(source); player.src = objectUrl;
        // Llamado desde el toque inicial; si el navegador bloquea play, se conserva el texto.
        void player.play().catch(() => { if (turn === version) { stopAudio(); setState(afterSpeech); } });
      }
      const opened = mse ? new Promise((resolve, reject) => {
        source.addEventListener("sourceopen", resolve, { once: true });
        request.signal.addEventListener("abort", reject, { once: true });
      }) : null;
      // Evitar una promesa sin observador si fetch falla antes de abrir MSE.
      opened?.catch(() => {});
      const res = await fetch("/api/v1/pombo/voz", { method: "POST", signal: request.signal,
        headers: { "x-actor-id": actorId, "Content-Type": "application/json", Accept: "audio/mpeg" },
        body: JSON.stringify({ billetera_id: wallet.billetera_id, respuesta_id: responseId }) });
      if (!res.ok || res.status === 204 || !res.headers.get("content-type")?.startsWith("audio/mpeg") || !res.body) throw new Error();
      if (mse) {
        await opened;
        if (turn !== version) return;
        const buffer = source.addSourceBuffer("audio/mpeg");
        const reader = res.body.getReader();
        const audioSignal = request.signal;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done || turn !== version) break;
            await new Promise((resolve, reject) => {
              const cleanup = () => { buffer.removeEventListener("updateend", end); buffer.removeEventListener("error", error); audioSignal.removeEventListener("abort", error); };
              const end = () => { cleanup(); resolve(); };
              const error = () => { cleanup(); reject(new Error()); };
              buffer.addEventListener("updateend", end, { once: true }); buffer.addEventListener("error", error, { once: true });
              audioSignal.addEventListener("abort", error, { once: true });
              if (audioSignal.aborted) { error(); return; }
              try { buffer.appendBuffer(value); } catch { error(); }
            });
          }
          if (source.readyState === "open" && !buffer.updating) source.endOfStream();
          streamDone = true;
        } finally { await reader.cancel().catch(() => {}); }
      } else {
        // Safari sin MSE MP3: respaldo de descarga completa, no se presenta como streaming.
        const blob = await res.blob();
        if (turn !== version) return;
        if (audioContext) {
          const context = audioContext;
          const decoded = await context.decodeAudioData(await blob.arrayBuffer());
          if (turn !== version) return;
          decodedPlayer = context.createBufferSource();
          decodedPlayer.buffer = decoded; decodedPlayer.connect(context.destination);
          decodedPlayer.onended = () => { if (turn === version) { captions.finish(); stopAudio(); setState(afterSpeech); } };
          const startedAt = context.currentTime;
          decodedPlayer.start(); setState("responde");
          syncCaptions(() => ({ currentTime: context.currentTime - startedAt, duration: decoded.duration }));
        } else {
          objectUrl = URL.createObjectURL(blob); player.src = objectUrl;
          await player.play();
        }
      }
    } catch { if (turn === version) { stopAudio(); setState(afterSpeech); } }
  }

  function update(nextWallet, nextActor) {
    const previous = wallet;
    wallet = nextWallet; actorId = nextActor;
    if (previous && previous.billetera_id !== wallet.billetera_id) {
      messages.replaceChildren(); responseId = null; latestAnswer = ""; afterSpeech = "reposo"; captions.stop(); muteAudio();
      appendMessage("Estoy acá para ayudarte a entender tu pedido.", "assistant");
    }
    if (previous && previous.hijo.plantilla_edad !== wallet.hijo.plantilla_edad) setState(current);
    mute.disabled = !wallet.politica.voz_pombo_habilitada || !wallet.politica.voz_pombo_disponible;
    if (mute.disabled) muteAudio();
    if (wallet.saldo.estado_billetera === "congelada") { stopAudio(); setState("protege"); }
  }

  function answer(data, proposalState) {
    pending = false;
    clearTimeout(stateTimer); stopAudio();
    responseId = data?.respuesta_voz_id || null;
    latestAnswer = data?.mensaje_nino || "Estoy acá para ayudarte a entender tu pedido.";
    appendMessage(latestAnswer, "assistant");
    if (captionsVisible()) captions.start(latestAnswer);
    setState("responde");
    const outcome = wallet?.saldo.estado_billetera === "congelada" || ["bloqueada", "cancelada"].includes(proposalState) ? "protege"
      : proposalState === "ejecutada" ? "celebra" : ["rechazada", "fallida", "expirada"].includes(proposalState) ? "triste" : "reposo";
    afterSpeech = outcome;
    if (panel.open && active && responseId) void listen();
    else stateTimer = setTimeout(() => setState(outcome), 3500);
  }

  document.getElementById("pombo-open").addEventListener("click", () => {
    if (!wallet) return;
    window.BeloKidsOverlays.open(panel); setState("entrada");
    clearTimeout(stateTimer);
    setChatHidden(true);
  });
  document.getElementById("pombo-close").addEventListener("click", () => panel.close());
  panel.addEventListener("close", () => { clearTimeout(idleTimer); clearTimeout(stateTimer); muteAudio(); void audioContext?.close().catch(() => {}); audioContext = null; motion.close(); captions.stop(); });
  mute.addEventListener("click", () => {
    if (active) { muteAudio(); setState("reposo"); }
    else { unlockAudio(); active = true; renderMute(); void listen(); }
  });
  const chatToggle = document.getElementById("pombo-chat-toggle");
  function setChatHidden(hidden) {
    panel.dataset.chatHidden = String(hidden);
    chatToggle.textContent = hidden ? "Ver chat" : "Ocultar chat";
    chatToggle.setAttribute("aria-expanded", String(!hidden));
    if (hidden && latestAnswer) showCaptions();
    else { delete chatToggle.dataset.attention; captions.stop(); messages.scrollTop = messages.scrollHeight; }
  }
  chatToggle.addEventListener("click", () => setChatHidden(panel.dataset.chatHidden !== "true"));
  reduced.addEventListener("change", () => setState(current));
  const composer = document.getElementById("pombo-msg");
  composer.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault(); document.getElementById("pombo-ask-form").requestSubmit();
    }
  });
  composer.addEventListener("input", () => {
    composer.style.height = "auto";
    composer.style.height = `${Math.min(104, composer.scrollHeight)}px`;
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) { muteAudio(); motion.close(); captions.stop(); } else if (panel.open) { setState(pending ? "pensando" : "reposo"); if (panel.dataset.chatHidden === "true" && latestAnswer) showCaptions(); } });
  window.PomboPanel = { update, answer, userMessage: text => appendMessage(text, "user"), thinking: () => { captions.stop(); pending = true; clearTimeout(stateTimer); stopAudio(); setState("pensando"); },
    listening: () => { clearTimeout(stateTimer); stopAudio(); setState("escucha"); }, rest: () => { pending = false; setState("reposo"); } };
})();
