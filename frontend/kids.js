(() => {
  const S = window.BeloKidsShared;

  const state = {
    actorId: new URLSearchParams(window.location.search).get("kid") || "kid_santi",
    activeTab: "inicio",
    walletState: null,
    pomboCache: new Map(), // `${propuesta_id}:${estado}` -> pombo explanation
    pomboInterpret: null,
    inFlight: false,
  };

  const els = {
    kidBadge: document.getElementById("kid-badge"),
    alertBanner: document.getElementById("alert-banner"),
    loadingBanner: document.getElementById("loading-banner"),
    main: document.getElementById("kids-main"),
    btnRefresh: document.getElementById("btn-refresh"),
  };

  function showBanner(type, message) {
    els.alertBanner.hidden = false;
    els.alertBanner.className = `bk-banner ${type}`;
    els.alertBanner.textContent = message;
  }

  function clearBanner() {
    els.alertBanner.hidden = true;
    els.alertBanner.textContent = "";
  }

  function pomboCacheKey(propuestaId, estado) {
    return `${propuestaId}:${estado || ""}`;
  }

  async function fetchPomboForProposal(billeteraId, propuestaId, estado) {
    const key = pomboCacheKey(propuestaId, estado);
    if (state.pomboCache.has(key)) return state.pomboCache.get(key);
    try {
      window.PomboPanel.thinking();
      const data = await S.apiFetch("/pombo/explicar", {
        actorId: state.actorId,
        method: "POST",
        body: { billetera_id: billeteraId, propuesta_id: propuestaId },
      });
      state.pomboCache.set(key, data);
      window.PomboPanel.answer(data, estado);
      return data;
    } catch {
      window.PomboPanel.rest();
      return null;
    }
  }

  function isUserEditingForm() {
    if (state.activeTab === "pedir" || state.activeTab === "meta") return true;
    const active = document.activeElement;
    if (!active || !els.main.contains(active)) return false;
    return ["INPUT", "SELECT", "TEXTAREA"].includes(active.tagName);
  }

  async function loadAll({ silent = false } = {}) {
    if (state.inFlight) return;
    state.inFlight = true;
    if (!silent) els.loadingBanner.hidden = false;
    try {
      const ws = await S.apiFetch(`/billeteras/${encodeURIComponent(state.actorId)}/estado`, {
        actorId: state.actorId,
      });
      state.walletState = ws;
      window.PomboPanel.update(ws, state.actorId);
      els.kidBadge.textContent = `${ws.hijo.apodo || ws.hijo.nombre} · ${ws.hijo.edad} años`;

      const latest = ws.propuestas_kids?.[0];
      if (latest?.propuesta_id) {
        await fetchPomboForProposal(ws.billetera_id, latest.propuesta_id, latest.estado);
      }

      if (!silent || !isUserEditingForm()) {
        renderTab();
      }
    } catch (err) {
      showBanner("error", `No pudimos cargar tu billetera: ${err.message}`);
    } finally {
      state.inFlight = false;
      els.loadingBanner.hidden = true;
    }
  }

  function renderTab() {
    if (!state.walletState) return;
    if (state.activeTab === "inicio") return renderInicio();
    if (state.activeTab === "meta") return renderMeta();
    if (state.activeTab === "pedir") return renderPedir();
    if (state.activeTab === "tarjeta") return renderTarjeta();
  }

  function renderInicio() {
    const ws = state.walletState;
    const saldo = ws.saldo;
    const isFrozen = saldo.estado_billetera === "congelada";
    const meta = ws.metas?.metas?.[0];
    const latest = ws.propuestas_kids?.[0];
    const latestState = latest
      ? S.describeProposalState(latest.estado, "kids", {
          expiraEn: latest.expira_en,
          motivoRechazo: latest.motivo_rechazo_belo || null,
        })
      : null;
    const pomboExp = latest ? state.pomboCache.get(pomboCacheKey(latest.propuesta_id, latest.estado)) : null;
    const pomboMood = isFrozen ? "protegiendo" : latestState?.mood || "saludando";

    const latestCard = latest
      ? `<section class="bk-card" style="margin-top:14px">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px">
            <h3 style="margin:0">Tu último pedido</h3>
            <span class="bk-pill ${latestState.pillClass}">${S.escapeHtml(latestState.label)}</span>
          </div>
          <p style="margin:8px 0 4px">
            <strong>${S.escapeHtml(latest.comercio?.nombre || latest.categoria || "Compra")}</strong> —
            ${S.formatArs(latest.monto?.unidades_menores, latest.monto?.exponente)} ARS
          </p>
          <p class="bk-muted" style="margin:0">${S.escapeHtml(latestState.detail)}</p>
          <div class="bk-pombo-box">
            <img src="${S.getPomboAsset(ws.hijo.plantilla_edad, pomboMood)}" alt="Pombo" />
            <div>
              <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-bottom:4px">
                <strong>Pombo te explica</strong>
                ${
                  pomboExp
                    ? `<span class="bk-pill ${pomboExp.origen === "gemini" ? "mint" : ""}">${pomboExp.origen === "gemini" ? "Gemini" : "Respaldo local"}</span>`
                    : ""
                }
              </div>
              <p style="margin:0">${S.escapeHtml(
                pomboExp?.mensaje_nino ||
                  latest.motivo_nino ||
                  latestState.detail ||
                  "Estoy acá para ayudarte a entender cómo va tu pedido."
              )}</p>
            </div>
          </div>
        </section>`
      : `<section class="bk-card" style="margin-top:14px">
          <div class="bk-pombo-box" style="margin-top:0">
            <img src="${S.getPomboAsset(ws.hijo.plantilla_edad, pomboMood)}" alt="Pombo" />
            <div>
              <strong>¡Hola, ${S.escapeHtml(ws.hijo.nombre)}!</strong>
              <p style="margin:4px 0 0">Cuando pidas una compra o recibas tu mesada, te voy a contar qué pasó con números claros.</p>
            </div>
          </div>
        </section>`;

    const movsHtml =
      ws.movimientos.length === 0
        ? `<p class="bk-muted">Todavía no tenés movimientos.</p>`
        : `<ul class="bk-list">${[...ws.movimientos]
            .reverse()
            .slice(0, 8)
            .map((m) => {
              const sign = m.tipo === "mesada" ? "+" : m.tipo === "ahorro_meta" ? "→" : "−";
              return `<li class="bk-list-item">
                <div>
                  <strong>${S.escapeHtml(m.etiqueta)}</strong>
                  <div class="bk-muted">${S.formatDateTime(m.ts)}</div>
                </div>
                <strong>${sign} ${S.formatArs(m.unidades_menores, m.exponente)}</strong>
              </li>`;
            })
            .join("")}</ul>`;

    els.main.innerHTML = `
      ${
        isFrozen
          ? `<div class="bk-banner error">Tu billetera está en pausa por seguridad. Solo tu mamá/papá puede volver a activarla desde su vista.</div>`
          : ""
      }
      <section class="bk-card hero">
        <span class="bk-pill ${isFrozen ? "danger" : "mint"}">${isFrozen ? "Billetera congelada" : "Dinero disponible"}</span>
        <div class="bk-amount">${S.formatArs(saldo.disponible, saldo.exponente)} <small style="font-size:0.9rem">ARS</small></div>
        <p class="bk-muted" style="margin:0">${S.formatHormiguitas(saldo.disponible, saldo.exponente)}</p>
        <div class="bk-metrics">
          <div class="bk-metric"><small>Ahorro en ${S.escapeHtml(meta?.nombre || "tu meta")}</small><strong>${S.formatArs(saldo.ahorrado_en_metas, saldo.exponente)}</strong></div>
          <div class="bk-metric"><small>En espera (reservado)</small><strong>${S.formatArs(saldo.reservado, saldo.exponente)}</strong></div>
        </div>
      </section>

      ${latestCard}

      <section class="bk-card" style="margin-top:14px">
        <h3>Tus movimientos recientes</h3>
        ${movsHtml}
      </section>
    `;
  }

  function renderMeta() {
    const ws = state.walletState;
    const meta = ws.metas?.metas?.[0];
    if (!meta) {
      els.main.innerHTML = `<section class="bk-card"><p class="bk-muted">Todavía no tenés una meta activa.</p></section>`;
      return;
    }
    const isFrozen = ws.saldo.estado_billetera === "congelada";
    els.main.innerHTML = `
      <section class="bk-card">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px">
          <h2 style="margin:0">Meta: ${S.escapeHtml(meta.nombre)}</h2>
          <span class="bk-pill mint">${meta.porcentaje_progreso}%</span>
        </div>
        <div class="bk-progress-track">
          <div class="bk-progress-fill" style="width:${Math.min(100, meta.porcentaje_progreso)}%"></div>
        </div>
        <div class="bk-metrics">
          <div class="bk-metric"><small>Ahorrado</small><strong>${S.formatArs(meta.acumulado_unidades_menores)}</strong></div>
          <div class="bk-metric"><small>Objetivo</small><strong>${S.formatArs(meta.objetivo_unidades_menores)}</strong></div>
          <div class="bk-metric"><small>Te falta</small><strong>${S.formatArs(meta.faltante_unidades_menores)}</strong></div>
        </div>
        <p class="bk-muted" style="margin-top:10px">
          De cada mesada se separa automáticamente <strong>${meta.porcentaje_mesada}%</strong> para tu meta.
        </p>

        <hr style="border:none; border-top:1px solid var(--bk-border); margin:14px 0" />
        <h3>Guardar un poquito más</h3>
        <form id="aporte-form">
          <div class="bk-field">
            <label for="aporte-ars">¿Cuánto querés pasar desde tu disponible (${S.formatArs(ws.saldo.disponible)})?</label>
            <input id="aporte-ars" type="number" min="1000" step="1000" value="5000" required ${isFrozen ? "disabled" : ""} />
          </div>
          <button type="submit" class="bk-btn primary" ${isFrozen ? "disabled" : ""}>Pasar a mi meta</button>
        </form>
      </section>
    `;

    document.getElementById("aporte-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      clearBanner();
      const ars = Number(document.getElementById("aporte-ars").value);
      try {
        await S.apiFetch(
          `/billeteras/${encodeURIComponent(ws.billetera_id)}/metas/${encodeURIComponent(meta.meta_id)}/aportes`,
          {
            actorId: state.actorId,
            method: "POST",
            idempotencyKey: S.newIdempotencyKey("aporte"),
            body: { unidades_menores: Math.round(ars * 100) },
          }
        );
        showBanner("ok", `¡Genial! Separaste ${S.formatArs(ars * 100)} más para ${meta.nombre}.`);
        await loadAll({ silent: true });
        renderTab();
      } catch (err) {
        showBanner("error", err.message);
      }
    });
  }

  function renderPedir() {
    const ws = state.walletState;
    const isFrozen = ws.saldo.estado_billetera === "congelada";

    els.main.innerHTML = `
      <section class="bk-card" style="margin-bottom:14px">
        <h2>Pedir una compra</h2>
        <p class="bk-muted">Disponible actual: <strong>${S.formatArs(ws.saldo.disponible)} ARS</strong>. Probá uno de los escenarios o escribí el tuyo:</p>
        <div class="bk-actions" style="margin-bottom:14px">
          <button class="bk-btn small" data-preset="libro">Libro ($12.000 · permitida)</button>
          <button class="bk-btn small" data-preset="pase">Pase de juego ($45.000 · pide permiso)</button>
          <button class="bk-btn small" data-preset="hormiga">Gasto hormiga ($2.500)</button>
          <button class="bk-btn small danger" data-preset="fraude">Sitio de apuestas ($80.000 · bloqueo)</button>
        </div>

        <form id="solicitud-form">
          <div class="bk-field">
            <label for="req-comercio">¿Qué querés comprar o dónde?</label>
            <input id="req-comercio" type="text" placeholder="Ej. Librería Escolar - Libro" required ${isFrozen ? "disabled" : ""} />
          </div>
          <div class="bk-field">
            <label for="req-monto">Precio en pesos (ARS)</label>
            <input id="req-monto" type="number" min="100" step="100" placeholder="12000" required ${isFrozen ? "disabled" : ""} />
          </div>
          <div class="bk-field">
            <label for="req-categoria">Categoría</label>
            <select id="req-categoria" ${isFrozen ? "disabled" : ""}>
              <option value="libros">Libros</option>
              <option value="educacion">Educación</option>
              <option value="juegos">Juegos</option>
              <option value="comida">Comida / Kiosco</option>
              <option value="transporte">Transporte</option>
              <option value="otros">Otros</option>
              <option value="apuestas">Apuestas (prohibida)</option>
            </select>
          </div>
          <div class="bk-actions">
            <button type="submit" class="bk-btn primary" ${isFrozen ? "disabled" : ""}>Enviar solicitud</button>
          </div>
        </form>
      </section>

      <section class="bk-card">
        <h3>Preguntale a Pombo (interpretación asistida)</h3>
        <form id="pombo-ask-form">
          <div class="bk-field">
            <label for="pombo-msg">Contale a Pombo qué querés comprar</label>
            <input id="pombo-msg" type="text" placeholder="Ej. Quiero comprar un pase de juego de 45000 pesos" />
          </div>
          <button type="submit" class="bk-btn mint small">Consultar a Pombo</button>
        </form>
        ${
          state.pomboInterpret
            ? `<div class="bk-pombo-box">
                <img src="${S.getPomboAsset(ws.hijo.plantilla_edad, "base")}" alt="Pombo" />
                <div>
                  <span class="bk-pill ${state.pomboInterpret.origen === "gemini" ? "mint" : ""}">${state.pomboInterpret.origen === "gemini" ? "Gemini" : "Respaldo local"}</span>
                  <p style="margin:6px 0 0">${S.escapeHtml(state.pomboInterpret.mensaje_nino)}</p>
                </div>
              </div>`
            : ""
        }
      </section>
    `;

    const presets = {
      libro: { comercio: "Librería Escolar - Libro", monto: 12000, categoria: "libros" },
      pase: { comercio: "Tienda de Juegos - Pase de temporada", monto: 45000, categoria: "juegos" },
      hormiga: { comercio: "Kiosco Digital - Mini recarga", monto: 2500, categoria: "juegos" },
      fraude: { comercio: "Casino Express Online", monto: 80000, categoria: "apuestas" },
    };

    els.main.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = presets[btn.dataset.preset];
        document.getElementById("req-comercio").value = p.comercio;
        document.getElementById("req-monto").value = p.monto;
        document.getElementById("req-categoria").value = p.categoria;
      });
    });

    document.getElementById("solicitud-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      clearBanner();
      const comercio = document.getElementById("req-comercio").value.trim();
      const montoArs = Number(document.getElementById("req-monto").value);
      const categoria = document.getElementById("req-categoria").value;

      try {
        const res = await S.apiFetch("/solicitudes", {
          actorId: state.actorId,
          method: "POST",
          idempotencyKey: S.newIdempotencyKey("sol"),
          body: {
            billetera_id: ws.billetera_id,
            tipo: "compra",
            categoria,
            monto: {
              unidades_menores: Math.round(montoArs * 100),
              exponente: 2,
              moneda: "ARS",
            },
            comercio: { nombre: comercio },
            contexto: { solicitud_nino: comercio },
          },
        });
        state.pomboCache.clear();
        state.activeTab = "inicio";
        updateTabButtons();
        const st = S.describeProposalState(res.estado, "kids");
        showBanner(st.pillClass === "ok" ? "ok" : st.pillClass === "danger" ? "error" : "info", `${st.label}: ${st.detail}`);
        await loadAll({ silent: true });
      } catch (err) {
        showBanner("error", err.message);
      }
    });

    document.getElementById("pombo-ask-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      clearBanner();
      const msg = document.getElementById("pombo-msg").value.trim();
      if (!msg) return;
      try {
        window.PomboPanel.thinking();
        state.pomboInterpret = await S.apiFetch("/pombo/interpretar", {
          actorId: state.actorId,
          method: "POST",
          body: { billetera_id: ws.billetera_id, mensaje_nino: msg },
        });
        window.PomboPanel.answer(state.pomboInterpret);
        renderPedir();
      } catch (err) {
        window.PomboPanel.rest();
        showBanner("error", err.message);
      }
    });
    document.getElementById("pombo-msg").addEventListener("input", () => window.PomboPanel.listening());
  }

  function renderTarjeta() {
    const ws = state.walletState;
    const isFrozen = ws.saldo.estado_billetera === "congelada";
    const pol = ws.politica;
    const umbral =
      pol.umbral_unidades_menores ??
      pol.reglas?.find((r) => r.tipo === "limite_transaccion")?.max?.unidades_menores;
    const semanal =
      pol.limite_semanal_unidades_menores ??
      pol.reglas?.find((r) => r.tipo === "limite_semanal")?.max?.unidades_menores;

    els.main.innerHTML = `
      <section class="bk-virtual-card ${isFrozen ? "frozen" : ""}" style="margin-bottom:14px">
        <span class="bk-pill ${isFrozen ? "danger" : "mint"}">${isFrozen ? "En pausa (billetera congelada)" : "Tarjeta virtual simulada · Activa"}</span>
        <p style="margin:18px 0 6px; font-size:1.15rem; letter-spacing:0.12em">•••• •••• •••• 4821</p>
        <p style="margin:0; opacity:0.85">${S.escapeHtml(ws.hijo.nombre)} · Belo Kids (simulada)</p>
      </section>

      <section class="bk-card">
        <h3>Tus reglas actuales (v${pol.version})</h3>
        <ul class="bk-list">
          <li class="bk-list-item"><span>Compras que piden permiso</span><strong>Desde ${umbral ? S.formatArs(umbral) : "todas"}</strong></li>
          <li class="bk-list-item"><span>Límite semanal</span><strong>${semanal ? S.formatArs(semanal) : "Según regla"}</strong></li>
          <li class="bk-list-item"><span>Estado de billetera</span><strong>${isFrozen ? "Congelada (solo tu mamá/papá la activa)" : "Activa"}</strong></li>
        </ul>
      </section>
    `;
  }

  function updateTabButtons() {
    document.querySelectorAll(".bk-tab").forEach((btn) => {
      btn.setAttribute("aria-selected", btn.dataset.tab === state.activeTab ? "true" : "false");
    });
  }

  document.querySelectorAll(".bk-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      updateTabButtons();
      renderTab();
    });
  });

  els.btnRefresh.addEventListener("click", () => {
    state.pomboCache.clear();
    loadAll();
  });

  loadAll();
  setInterval(() => {
    if (!document.hidden) {
      loadAll({ silent: true });
    }
  }, 4000);
})();
