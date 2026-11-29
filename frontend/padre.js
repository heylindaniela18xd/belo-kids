(() => {
  const S = window.BeloKidsShared;

  const state = {
    actorId: localStorage.getItem("bk_padre_actor") || "usr_mama_demo",
    activeTab: "familia",
    selectedWalletId: localStorage.getItem("bk_padre_wallet") || "kid_santi",
    session: null,
    walletState: null,
    auditData: null,
    pomboCache: new Map(), // `${propuesta_id}:${estado}` -> pombo explanation response
    inFlight: false,
  };

  let renderedView = null, renderedChildren = null;
  const viewSnapshot = () => JSON.stringify([state.actorId, state.selectedWalletId, state.session, state.walletState, state.auditData]);

  const els = {
    actorSelect: document.getElementById("actor-select"),
    alertBanner: document.getElementById("alert-banner"),
    loadingBanner: document.getElementById("loading-banner"),
    childSelector: document.getElementById("child-selector"),
    badgePending: document.getElementById("badge-pending"),
    main: document.getElementById("padre-main"),
    btnRefresh: document.getElementById("btn-refresh"),
    dialog: document.getElementById("confirm-dialog"),
    dialogTitle: document.getElementById("confirm-title"),
    dialogCopy: document.getElementById("confirm-copy"),
    dialogAccept: document.getElementById("confirm-accept"),
    dialogCancel: document.getElementById("confirm-cancel"),
  };

  els.actorSelect.value = state.actorId;

  function showBanner(type, message) {
    els.alertBanner.hidden = false;
    els.alertBanner.className = `bk-banner ${type}`;
    els.alertBanner.textContent = message;
  }

  function clearBanner() {
    els.alertBanner.hidden = true;
    els.alertBanner.textContent = "";
  }

  function askConfirm(title, copy) {
    return new Promise((resolve) => {
      els.dialogTitle.textContent = title;
      els.dialogCopy.textContent = copy;
      const cleanup = (result) => {
        els.dialogAccept.onclick = null;
        els.dialogCancel.onclick = null;
        els.dialog.oncancel = null;
        if (els.dialog.open) els.dialog.close();
        resolve(result);
      };
      els.dialogAccept.onclick = () => cleanup(true);
      els.dialogCancel.onclick = () => cleanup(false);
      els.dialog.oncancel = (e) => {
        e.preventDefault();
        cleanup(false);
      };
      window.BeloKidsOverlays.open(els.dialog);
    });
  }

  function pomboCacheKey(propuestaId, estado) {
    return `${propuestaId}:${estado || ""}`;
  }

  async function fetchPomboForProposal(billeteraId, propuestaId, estado) {
    const key = pomboCacheKey(propuestaId, estado);
    if (state.pomboCache.has(key)) return state.pomboCache.get(key);
    try {
      const data = await S.apiFetch("/pombo/explicar", {
        actorId: state.actorId,
        method: "POST",
        body: { billetera_id: billeteraId, propuesta_id: propuestaId },
      });
      state.pomboCache.set(key, data);
      return data;
    } catch {
      return null;
    }
  }

  function isUserEditingForm() {
    if (state.activeTab === "reglas" || state.activeTab === "alta") return true;
    const active = document.activeElement;
    if (!active || !els.main.contains(active)) return false;
    return ["INPUT", "SELECT", "TEXTAREA"].includes(active.tagName);
  }

  async function loadAll({ silent = false } = {}) {
    if (state.inFlight) return;
    state.inFlight = true;
    if (!silent) els.loadingBanner.hidden = false;
    try {
      const session = await S.apiFetch("/session", { actorId: state.actorId });
      state.session = session;

      const wallets = session.hijos.filter((h) => h.billetera_id);
      if (wallets.length > 0 && !wallets.some((h) => h.billetera_id === state.selectedWalletId)) {
        state.selectedWalletId = wallets[0].billetera_id;
      }

      if (state.selectedWalletId) {
        state.walletState = await S.apiFetch(`/billeteras/${encodeURIComponent(state.selectedWalletId)}/estado`, {
          actorId: state.actorId,
        });

        const bandeja = state.walletState.bandeja_padre;
        const pendientes = (bandeja?.aprobaciones || []).filter((a) => a.estado === "pendiente");
        const propuestas = bandeja?.propuestas || [];
        const byId = new Map(propuestas.map((p) => [p.propuesta.propuesta_id, p.estado]));
        const targets = [];
        const seen = new Set();
        for (const ap of pendientes) {
          if (!seen.has(ap.propuesta_id)) {
            seen.add(ap.propuesta_id);
            targets.push({ id: ap.propuesta_id, estado: byId.get(ap.propuesta_id) || "pendiente_aprobacion" });
          }
        }
        for (const p of propuestas.slice(0, 3)) {
          if (!seen.has(p.propuesta.propuesta_id)) {
            seen.add(p.propuesta.propuesta_id);
            targets.push({ id: p.propuesta.propuesta_id, estado: p.estado });
          }
        }
        await Promise.all(
          targets.slice(0, 5).map((t) => fetchPomboForProposal(state.selectedWalletId, t.id, t.estado))
        );

        if (state.activeTab === "auditoria") {
          state.auditData = await S.apiFetch(
            `/billeteras/${encodeURIComponent(state.selectedWalletId)}/auditoria`,
            { actorId: state.actorId }
          );
        }
      }

      renderChildSelector();
      renderPendingBadge();
      if (!silent) renderTab();
      else if (viewSnapshot() !== renderedView && !isUserEditingForm() && !document.querySelector(".device[data-overlay]")) {
        S.refreshView(els.main, renderTab);
      }
    } catch (err) {
      showBanner("error", `No pudimos actualizar tu familia: ${err.message}`);
    } finally {
      state.inFlight = false;
      els.loadingBanner.hidden = true;
    }
  }

  function renderChildSelector() {
    if (!state.session) return;
    const hijos = state.session.hijos.filter((h) => h.billetera_id);
    const snapshot = JSON.stringify([hijos, state.selectedWalletId]);
    if (snapshot === renderedChildren) return;
    renderedChildren = snapshot;
    els.childSelector.hidden = hijos.length < 2;
    els.childSelector.innerHTML = hijos
      .map((h) => {
        const active = h.billetera_id === state.selectedWalletId ? "active" : "";
        const avatar = `/avatars/${encodeURIComponent(h.avatar_id || "leo")}.svg`;
        return `<button class="bk-chip ${active}" data-wallet="${S.escapeHtml(h.billetera_id)}">
          <img src="${avatar}" alt="" onerror="this.style.display='none'" />
          <span>${S.escapeHtml(h.apodo || h.nombre)} (${S.escapeHtml(h.edad)} años)</span>
          ${h.estado_billetera === "congelada" ? '<span class="bk-pill danger">Congelada</span>' : ""}
        </button>`;
      })
      .join("");

    els.childSelector.querySelectorAll("[data-wallet]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedWalletId = btn.dataset.wallet;
        localStorage.setItem("bk_padre_wallet", state.selectedWalletId);
        state.pomboCache.clear();
        loadAll();
      });
    });
  }

  function renderPendingBadge() {
    const count = (state.walletState?.bandeja_padre?.aprobaciones || []).filter(
      (a) => a.estado === "pendiente"
    ).length;
    els.badgePending.textContent = count > 0 ? `(${count})` : "";
  }

  function renderTab() {
    renderedView = viewSnapshot();
    if (!state.walletState) {
      els.main.innerHTML = `<section class="bk-card"><p class="bk-muted">Sin billeteras cargadas.</p></section>`;
      return;
    }
    if (state.activeTab === "familia") return renderFamiliaTab();
    if (state.activeTab === "decisiones") return renderDecisionesTab();
    if (state.activeTab === "reglas") return renderReglasTab();
    if (state.activeTab === "auditoria") return renderAuditoriaTab();
    if (state.activeTab === "alta") return renderAltaTab();
  }

  function renderFamiliaTab() {
    const ws = state.walletState;
    const saldo = ws.saldo;
    const isFrozen = saldo.estado_billetera === "congelada";
    const isTitular = state.session?.actor?.rol === "padre";
    const meta = ws.metas?.metas?.[0];
    const currentMonth = new Date().toISOString().slice(0, 7);
    const currentYear = new Date().getUTCFullYear();

    const movimientosHtml =
      ws.movimientos.length === 0
        ? `<p class="bk-muted">Todavía no hay movimientos registrados.</p>`
        : `<ul class="bk-list">${[...ws.movimientos]
            .reverse()
            .map((m) => {
              const isCredit = m.tipo === "mesada";
              const sign = isCredit ? "+" : m.tipo === "ahorro_meta" ? "→" : "−";
              const comisionHtml = m.comision_unidades_menores
                ? `<div class="bk-muted">Comisión: ${S.formatArs(m.comision_unidades_menores, m.exponente)}</div>`
                : "";
              return `<li class="bk-list-item">
                <div>
                  <strong>${S.escapeHtml(m.etiqueta)}</strong>
                  <div class="bk-muted">${S.escapeHtml(m.tipo)} · ${S.formatDateTime(m.ts)}</div>
                  ${comisionHtml}
                </div>
                <strong>${sign} ${S.formatArs(m.unidades_menores, m.exponente)} ${S.escapeHtml(m.moneda)}</strong>
              </li>`;
            })
            .join("")}</ul>`;

    const beloRealCard = state.session?.belo_real_enabled
      ? `<section class="bk-card" style="border: 2px solid var(--bk-violet)">
          <span class="bk-pill mint">Instancia local · Cuenta real del titular en Belo</span>
          <h3 style="margin-top: 8px">Saldo y transferencia del titular (separado de ${S.escapeHtml(ws.hijo.nombre)})</h3>
          <p class="bk-muted">
            Esta sección solo existe en la instancia local con OAuth del titular (BK-42). Nunca aparece en el enlace público.
            Una transferencia real requiere dos aprobaciones en orden: primero tu aprobación <strong>en Belo Kids</strong> sobre la cotización exacta antes de confirmar; después, si Belo lo indica, la aprobación <strong>en Belo</strong> mediante el enlace y código por correo (vence a los 15 minutos). Solo el estado final <code>success</code> prueba que se movió dinero.
          </p>
        </section>`
      : "";

    const umbral = ws.politica.reglas.find(r=>r.tipo==="limite_transaccion"&&r.activa)?.max?.unidades_menores;
    const pending = (ws.bandeja_padre?.aprobaciones || []).filter(a=>a.estado==="pendiente").length;
    els.main.innerHTML = `
      <div class="eyeline"><div><p class="sub">Qué bueno verte por acá</p><h2>Tu familia</h2></div><span class="pill">A SU LADO</span></div>
      <div class="child-selector"><span class="child-avatar"><img src="/avatars/${S.escapeHtml(ws.hijo.avatar_id || "leo")}.svg" alt=""></span><div><strong>${S.escapeHtml(ws.hijo.nombre)}</strong><span>${ws.hijo.edad} años · ${isFrozen?'Billetera en pausa':'Billetera activa'}</span></div><button class="text-btn" data-parent-go="alta">+ Agregar</button></div>
      ${isFrozen?'<div class="notice">Las compras están en pausa. Podés revisar la billetera antes de volver a activarla.</div>':''}
      <section class="balance"><span>Disponible de ${S.escapeHtml(ws.hijo.nombre)}</span><div class="amount">${S.formatArs(saldo.disponible,saldo.exponente)}</div><div class="currency">PESOS ARGENTINOS · ARS</div><div class="divider"><span>Guardado para ${S.escapeHtml(meta?.nombre || 'su meta')}</span><strong>${S.formatArs(saldo.ahorrado_en_metas,saldo.exponente)}</strong></div><button class="primary" data-parent-go="decisiones">${pending?'Ver '+pending+' pedido'+(pending>1?'s':'')+' pendiente'+(pending>1?'s':''):'Ver decisiones'}</button></section>
      <div class="pombo-note"><img src="${S.getPomboAsset(ws.hijo.plantilla_edad,isFrozen?'protegiendo':'base')}" alt="Pombo"><div><strong>POMBO TE CUENTA</strong><p>${pending?'Hay pedidos para revisar juntos. Enviar un pedido no hace el cobro.':'Sus ahorros están separados del dinero disponible para gastar.'}</p></div></div>
      <div class="section-heading"><h3>Así lo acompañás</h3><button class="text-btn" data-parent-go="reglas">Ver reglas</button></div><div class="rule-summary"><div class="rule-symbol">${vectorIcon('shield')}</div><div><strong>${umbral? 'Umbral por compra: '+S.formatArs(umbral,saldo.exponente):'Reglas adaptadas a su etapa'}</strong><p>Ahorro de mesada: ${meta?.porcentaje_mesada || 0}% · Vos acompañás sus decisiones</p></div></div>
      <button id="${isFrozen?'btn-unfreeze':'btn-freeze'}" class="list-button"><span>${isFrozen?'Revisar y activar billetera':'Pausar la billetera'}</span><span aria-hidden="true">›</span></button>
      <button id="btn-mesada" class="secondary">Enviar una mesada ($50.000)</button>
      <section class="card"><h3>Sus movimientos</h3>${movimientosHtml}</section>
      <details class="card"><summary>Extractos y comprobantes</summary><p class="sub">Descargá los movimientos de la billetera.</p><label for="extract-month">Mes</label><input id="extract-month" type="month" value="${currentMonth}"><button id="btn-csv-month" class="secondary">Descargar extracto mensual</button><p class="sub">Reporte anual ${currentYear}${!isTitular?' · Solo Titular':''}</p><button id="btn-annual-csv" class="secondary">Descargar reporte anual</button><button id="btn-annual-json" class="text-btn">Ver el detalle del reporte</button><pre id="annual-preview" hidden style="font-size:11px;overflow:auto"></pre></details>
      ${beloRealCard}
    `;
    els.main.querySelectorAll("[data-parent-go]").forEach(button=>button.addEventListener("click",()=>{
      state.activeTab=button.dataset.parentGo; updateTabButtons(); renderTab(); els.main.scrollTop=0;
    }));

    document.getElementById("btn-mesada")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      clearBanner();
      try {
        const res = await S.apiFetch(`/billeteras/${encodeURIComponent(ws.billetera_id)}/mesadas`, {
          actorId: state.actorId,
          method: "POST",
          idempotencyKey: S.newIdempotencyKey("mesada"),
          body: { unidades_menores: 5000000 },
        });
        showBanner(
          "ok",
          `Mesada acreditada: +${S.formatArs(res.disponible_agregado_unidades_menores)} disponibles y +${S.formatArs(res.separado_a_meta_unidades_menores)} a la meta.`
        );
        await loadAll({ silent: true });
      } catch (err) {
        showBanner("error", err.message);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById("btn-freeze")?.addEventListener("click", async () => {
      const ok = await askConfirm(
        "¿Congelar billetera en Belo Kids?",
        "Esto bloquea nuevas compras y cancela aprobaciones pendientes. La tarjeta es simulada; el congelamiento de billetera es real en Belo Kids."
      );
      if (!ok) return;
      clearBanner();
      try {
        await S.apiFetch(`/billeteras/${encodeURIComponent(ws.billetera_id)}/congelar`, {
          actorId: state.actorId,
          method: "POST",
          body: {},
        });
        showBanner("warn", "Billetera congelada y aprobaciones pendientes canceladas.");
        await loadAll({ silent: true });
      } catch (err) {
        showBanner("error", err.message);
      }
    });

    document.getElementById("btn-unfreeze")?.addEventListener("click", async () => {
      const ok = await askConfirm(
        "¿Descongelar billetera?",
        "Solo el Titular puede descongelar. Descongelar no aprueba solicitudes anteriores."
      );
      if (!ok) return;
      clearBanner();
      try {
        await S.apiFetch(`/billeteras/${encodeURIComponent(ws.billetera_id)}/descongelar`, {
          actorId: state.actorId,
          method: "POST",
          body: {},
        });
        showBanner("ok", "Billetera descongelada.");
        await loadAll({ silent: true });
      } catch (err) {
        showBanner("error", err.message);
      }
    });

    document.getElementById("btn-csv-month")?.addEventListener("click", async () => {
      const month = document.getElementById("extract-month").value || currentMonth;
      clearBanner();
      try {
        await S.downloadWithActor(
          `/billeteras/${encodeURIComponent(ws.billetera_id)}/extractos/${encodeURIComponent(month)}?format=csv`,
          state.actorId,
          `extracto-${ws.billetera_id}-${month}.csv`
        );
        showBanner("ok", `Extracto mensual ${month} descargado en CSV.`);
      } catch (err) {
        showBanner("error", err.message);
      }
    });

    document.getElementById("btn-annual-csv")?.addEventListener("click", async () => {
      clearBanner();
      try {
        await S.downloadWithActor(
          `/billeteras/${encodeURIComponent(ws.billetera_id)}/reporte-anual/${currentYear}?format=csv`,
          state.actorId,
          `reporte-anual-${ws.billetera_id}-${currentYear}.csv`
        );
        showBanner("ok", `Reporte anual fiscal ${currentYear} descargado en CSV.`);
      } catch (err) {
        showBanner("error", err.message);
      }
    });

    document.getElementById("btn-annual-json")?.addEventListener("click", async () => {
      clearBanner();
      const pre = document.getElementById("annual-preview");
      try {
        const report = await S.apiFetch(
          `/billeteras/${encodeURIComponent(ws.billetera_id)}/reporte-anual/${currentYear}`,
          { actorId: state.actorId }
        );
        pre.hidden = false;
        pre.textContent = JSON.stringify(report, null, 2);
      } catch (err) {
        showBanner("error", err.message);
      }
    });
  }

  function renderDecisionesTab() {
    const ws = state.walletState;
    const bandeja = ws.bandeja_padre || { aprobaciones: [], propuestas: [] };
    const aprobacionesPendientes = (bandeja.aprobaciones || []).filter((a) => a.estado === "pendiente");
    const propuestasRecientes = bandeja.propuestas || [];
    const isFrozen = ws.saldo.estado_billetera === "congelada";

    const pendingCards =
      aprobacionesPendientes.length === 0
        ? `<div class="bk-banner info">No hay solicitudes pendientes de decisión en este momento.</div>`
        : aprobacionesPendientes
            .map((ap) => {
              const propItem = propuestasRecientes.find((p) => p.propuesta.propuesta_id === ap.propuesta_id);
              const prop = propItem?.propuesta;
              const decision = propItem?.decision_inicial;
              const pombo = state.pomboCache.get(
                pomboCacheKey(ap.propuesta_id, propItem?.estado || "pendiente_aprobacion")
              );
              const comercio = prop?.comercio?.nombre || prop?.categoria || "Compra";
              const monto = prop ? S.formatArs(prop.monto.unidades_menores, prop.monto.exponente) : "—";
              const motivos = S.formatMotivos(decision?.motivos || []);

              return `<article class="bk-card" style="margin-bottom:12px; border: 2px solid var(--bk-violet)">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px">
                  <span class="bk-pill warn">Pendiente en Belo Kids</span>
                  <span class="bk-muted">Vence: ${S.formatDateTime(ap.expira_en)}</span>
                </div>
                <h3 style="margin-top:8px">${S.escapeHtml(comercio)} — ${monto} ARS</h3>
                <p class="bk-muted" style="margin:4px 0"><strong>Hijo:</strong> ${S.escapeHtml(ws.hijo.nombre)} · <strong>Regla / motivo:</strong> ${S.escapeHtml(motivos)}</p>
                ${
                  pombo
                    ? `<div class="bk-pombo-box">
                        <img src="${S.getPomboAsset(ws.hijo.plantilla_edad, "husmeando")}" alt="Pombo" />
                        <div>
                          <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-bottom:4px">
                            <strong>Pombo te cuenta</strong>
                            <span class="bk-pill ${pombo.origen === "gemini" ? "mint" : ""}">${pombo.origen === "gemini" ? "Gemini" : "Respaldo local"}</span>
                          </div>
                          <p style="margin:0">${S.escapeHtml(pombo.mensaje_padre)}</p>
                        </div>
                      </div>`
                    : ""
                }
                <div class="bk-actions">
                  <button class="bk-btn primary" data-decide="aprobar" data-ap="${S.escapeHtml(ap.aprobacion_id)}" data-hash="${S.escapeHtml(ap.hash_propuesta)}" ${isFrozen ? "disabled" : ""}>Aprobar en Belo Kids</button>
                  <button class="bk-btn danger" data-decide="rechazar" data-ap="${S.escapeHtml(ap.aprobacion_id)}" data-hash="${S.escapeHtml(ap.hash_propuesta)}">Rechazar</button>
                </div>
              </article>`;
            })
            .join("");

    const historyHtml =
      propuestasRecientes.length === 0
        ? `<p class="bk-muted">Sin solicitudes registradas todavía.</p>`
        : `<ul class="bk-list">${propuestasRecientes
            .map((item) => {
              const p = item.propuesta;
              const ultRes = item.ultimo_resultado_ejecucion;
              const st = S.describeProposalState(item.estado, "padre", {
                expiraEn: ultRes?.expira_en || item.aprobacion?.expira_en,
                motivoRechazo: ultRes?.motivo_rechazo || null,
              });
              const pombo = state.pomboCache.get(pomboCacheKey(p.propuesta_id, item.estado));
              const needsConciliate = item.estado === "incierta" || item.estado === "pendiente_proveedor";
              const needsManual = item.estado === "requiere_revision";
              const comision = ultRes?.comision || item.cotizacion?.comision || null;
              return `<li class="bk-list-item" style="flex-direction:column; align-items:stretch">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap">
                  <div>
                    <strong>${S.escapeHtml(p.comercio?.nombre || p.categoria)}</strong> — ${S.formatArs(p.monto.unidades_menores, p.monto.exponente)} ARS
                    <div class="bk-muted">${S.escapeHtml(S.formatMotivos((item.decision_reevaluacion || item.decision_inicial)?.motivos || []))}</div>
                    ${comision ? `<div class="bk-muted">Comisión: ${S.formatArs(comision.unidades_menores, comision.exponente)} ${S.escapeHtml(comision.moneda)}</div>` : ""}
                  </div>
                  <span class="bk-pill ${st.pillClass}">${S.escapeHtml(st.label)}</span>
                </div>
                <p class="bk-muted" style="margin:4px 0 0">${S.escapeHtml(st.detail)}</p>
                ${
                  pombo
                    ? `<p style="margin:6px 0 0; font-size:0.88rem"><strong>Pombo (${pombo.origen === "gemini" ? "Gemini" : "Respaldo"}):</strong> ${S.escapeHtml(pombo.mensaje_padre)}</p>`
                    : ""
                }
                ${
                  needsConciliate
                    ? `<div class="bk-actions"><button class="bk-btn small primary" data-conciliar="${S.escapeHtml(p.propuesta_id)}">Conciliar estado con proveedor</button></div>`
                    : ""
                }
                ${
                  needsManual
                    ? `<div class="bk-actions">
                        <button class="bk-btn small primary" data-manual="confirmar" data-prop="${S.escapeHtml(p.propuesta_id)}">Confirmar manualmente</button>
                        <button class="bk-btn small danger" data-manual="liberar" data-prop="${S.escapeHtml(p.propuesta_id)}">Liberar reserva</button>
                      </div>`
                    : ""
                }
              </li>`;
            })
            .join("")}</ul>`;

    els.main.innerHTML = `
      <section class="bk-card" style="margin-bottom:14px">
        <h2>Bandeja de aprobaciones y alertas</h2>
        ${pendingCards}
      </section>
      <section class="bk-card">
        <h3>Historial de solicitudes</h3>
        ${historyHtml}
      </section>
    `;

    els.main.querySelectorAll("[data-decide]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const resultado = btn.dataset.decide;
        const ok = await askConfirm(
          resultado === "aprobar" ? "¿Aprobar esta solicitud en Belo Kids?" : "¿Rechazar esta solicitud?",
          resultado === "aprobar"
            ? "El backend reevaluará saldo, reglas y bloqueo antes de ejecutar el débito."
            : "No se realizará ningún cobro y el niño verá el motivo en su vista."
        );
        if (!ok) return;
        clearBanner();
        try {
          await S.apiFetch(`/aprobaciones/${encodeURIComponent(btn.dataset.ap)}/decision`, {
            actorId: state.actorId,
            method: "POST",
            idempotencyKey: S.newIdempotencyKey(`dec_${resultado}`),
            body: {
              resultado,
              hash_propuesta: btn.dataset.hash,
              canal: "app_padre",
            },
          });
          showBanner("ok", resultado === "aprobar" ? "Solicitud aprobada y procesada." : "Solicitud rechazada sin débito.");
          state.pomboCache.clear();
          await loadAll({ silent: true });
        } catch (err) {
          showBanner("error", err.message);
        }
      });
    });

    els.main.querySelectorAll("[data-conciliar]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        clearBanner();
        try {
          await S.apiFetch(`/propuestas/${encodeURIComponent(btn.dataset.conciliar)}/conciliar`, {
            actorId: state.actorId,
            method: "POST",
            body: {},
          });
          showBanner("info", "Conciliación ejecutada.");
          await loadAll({ silent: true });
        } catch (err) {
          showBanner("error", err.message);
        }
      });
    });

    els.main.querySelectorAll("[data-manual]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        clearBanner();
        try {
          await S.apiFetch(`/propuestas/${encodeURIComponent(btn.dataset.prop)}/revision-manual`, {
            actorId: state.actorId,
            method: "POST",
            body: { resolucion: btn.dataset.manual },
          });
          showBanner("ok", "Revisión manual registrada.");
          await loadAll({ silent: true });
        } catch (err) {
          showBanner("error", err.message);
        }
      });
    });
  }

  function renderReglasTab() {
    const ws = state.walletState;
    const pol = ws.politica;
    const meta = ws.metas?.metas?.[0];
    const umbral = pol.reglas.find((r) => r.tipo === "limite_transaccion")?.max?.unidades_menores ?? 3000000;
    const semanal = pol.reglas.find((r) => r.tipo === "limite_semanal")?.max?.unidades_menores ?? 10000000;
    const ahorroRule = pol.reglas.find((r) => r.tipo === "ahorro_automatico");
    const ahorro = meta ? meta.porcentaje_mesada : ahorroRule?.activa ? ahorroRule.porcentaje : 0;
    const bloqueadas = pol.reglas.find((r) => r.tipo === "categorias_bloqueadas")?.valores || [];
    const isTitular = state.session?.actor?.rol === "padre";

    els.main.innerHTML = `
      <section class="bk-card">
        <h2>Reglas para ${S.escapeHtml(ws.hijo.nombre)}</h2>
        <div class="bk-field">
          <label for="pombo-voice-permission">
            <input id="pombo-voice-permission" type="checkbox" ${pol.voz_pombo_habilitada === true ? "checked" : ""} ${!isTitular ? "disabled" : ""} />
            Permitir que Pombo hable con audio
          </label>
          <p class="bk-muted">Usa una voz de Sol. Tu hijo puede silenciarla. El permiso no cambia sus límites de gasto; el audio estará disponible cuando se complete su configuración.</p>
        </div>
        ${!isTitular ? `<div class="bk-banner warn">Estás en sesión Co-tutor. Guardar cambios será rechazado por el backend (403) porque solo el Titular edita reglas.</div>` : ""}
        <form id="rules-form">
          <div class="bk-field">
            <label for="rule-umbral">Umbral de aprobación por compra (ARS)</label>
            <input id="rule-umbral" type="number" min="1000" step="1000" value="${Math.round(umbral / 100)}" required />
          </div>
          <div class="bk-field">
            <label for="rule-semanal">Límite semanal máximo (ARS)</label>
            <input id="rule-semanal" type="number" min="5000" step="1000" value="${Math.round(semanal / 100)}" required />
          </div>
          <div class="bk-field">
            <label for="rule-ahorro">Ahorro automático de mesada (%)</label>
            <input id="rule-ahorro" type="number" min="0" max="100" step="5" value="${ahorro}" required />
          </div>
          <p class="bk-muted"><strong>Categorías prohibidas (inalterables):</strong> ${S.escapeHtml(bloqueadas.join(", ") || "apuestas, cripto, adultos")}</p>
          <div class="bk-actions">
            <button type="submit" class="bk-btn primary">Guardar reglas</button>
          </div>
        </form>
      </section>
    `;

    document.getElementById("pombo-voice-permission").addEventListener("change", async (e) => {
      const control = e.target;
      control.disabled = true;
      try {
        await S.apiFetch(`/billeteras/${encodeURIComponent(ws.billetera_id)}/politica`, {
          actorId: state.actorId, method: "PUT", body: { voz_pombo_habilitada: control.checked },
        });
        await loadAll({ silent: true });
        renderTab();
      } catch (err) {
        control.checked = pol.voz_pombo_habilitada === true;
        showBanner("error", err.message);
      } finally {
        control.disabled = !isTitular;
      }
    });

    document.getElementById("rules-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      clearBanner();
      const newUmbral = Math.round(Number(document.getElementById("rule-umbral").value) * 100);
      const newSemanal = Math.round(Number(document.getElementById("rule-semanal").value) * 100);
      const newAhorro = Math.round(Number(document.getElementById("rule-ahorro").value));

      const updatedReglas = pol.reglas.map((r) => {
        if (r.tipo === "limite_transaccion") {
          return { ...r, max: { ...r.max, unidades_menores: newUmbral } };
        }
        if (r.tipo === "limite_semanal") {
          return { ...r, max: { ...r.max, unidades_menores: newSemanal } };
        }
        if (r.tipo === "ahorro_automatico") {
          if (newAhorro === 0) {
            return { ...r, activa: false, porcentaje: Math.max(1, r.porcentaje || 1) };
          }
          return { ...r, activa: true, porcentaje: newAhorro };
        }
        return r;
      });

      try {
        await S.apiFetch(`/billeteras/${encodeURIComponent(ws.billetera_id)}/politica`, {
          actorId: state.actorId,
          method: "PUT",
          body: { reglas: updatedReglas },
        });
        if (meta) {
          await S.apiFetch(
            `/billeteras/${encodeURIComponent(ws.billetera_id)}/metas/${encodeURIComponent(meta.meta_id)}/ahorro`,
            {
              actorId: state.actorId,
              method: "PUT",
              body: { porcentaje_mesada: newAhorro },
            }
          );
        }
        showBanner("ok", "Reglas y ahorro automático actualizados.");
        await loadAll({ silent: true });
        renderTab();
      } catch (err) {
        showBanner("error", err.message);
      }
    });
  }

  function renderAuditoriaTab() {
    const audit = state.auditData;
    if (!audit) {
      els.main.innerHTML = `<section class="bk-card"><p class="bk-muted">Cargando cadena de auditoría...</p></section>`;
      return;
    }
    els.main.innerHTML = `
      <section class="bk-card">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:12px">
          <h2 style="margin:0">Registro de auditoría (${audit.eventos.length} eventos)</h2>
          <span class="bk-pill ${audit.cadena_valida ? "ok" : "danger"}">${audit.cadena_valida ? "Cadena hash válida" : "Cadena alterada"}</span>
        </div>
        <ul class="bk-list">
          ${[...audit.eventos]
            .reverse()
            .slice(0, 25)
            .map(
              (ev) => `<li class="bk-list-item">
                <div>
                  <strong>${S.escapeHtml(ev.accion)}</strong>
                  <div class="bk-muted">Actor: ${S.escapeHtml(ev.actor?.tipo)} (${S.escapeHtml(ev.actor?.id)}) · ${S.formatDateTime(ev.ts)}</div>
                </div>
                <span class="bk-pill">${S.escapeHtml(S.formatMotivos(ev.motivos || []))}</span>
              </li>`
            )
            .join("")}
        </ul>
      </section>
    `;
  }

  function renderAltaTab() {
    const tycVigente = state.session?.tyc_vigente || {
      pais: state.session?.familia?.pais || "AR",
      version_documento: "v1.0.0-AR",
      bloques_requeridos: ["CHK_LEG_1", "CHK_LEG_2", "CHK_LEG_3", "CHK_LEG_4", "CHK_LEG_5"],
    };
    const blockLabels = {
      CHK_LEG_1: "1. Patria potestad y representación legal del menor.",
      CHK_LEG_2: "2. Términos de sub-cuenta subordinada y responsabilidad patrimonial.",
      CHK_LEG_3: "3. Consentimiento expreso y separado para tratamiento de datos del menor.",
      CHK_LEG_4: "4. Dinero prefondeado, sin crédito ni descubiertos, y reporte fiscal.",
      CHK_LEG_5: "5. Reglas de seguridad innegociables (apuestas, cripto y adultos bloqueados).",
      CHK_BR_ECA_6: "6. Estatuto da Criança e do Adolescente (Brasil).",
      CHK_CO_COL_7: "6. Consulta previa al menor conforme a legislación colombiana.",
    };
    const isTitular = state.session?.actor?.rol === "padre";

    const checkboxesHtml = tycVigente.bloques_requeridos
      .map(
        (id) => `<div class="bk-field" style="margin-bottom:8px">
          <label style="display:flex; align-items:flex-start; gap:8px; cursor:pointer">
            <input class="tyc-block-check" type="checkbox" data-block-id="${S.escapeHtml(id)}" style="width:20px; min-height:20px; margin-top:2px" required />
            <span>${S.escapeHtml(blockLabels[id] || `Bloque obligatorio ${id}`)}</span>
          </label>
        </div>`
      )
      .join("");

    els.main.innerHTML = `
      <section class="bk-card">
        <p class="sub">UN NUEVO COMIENZO</p><h2>Sumar a tu familia</h2>
        <p class="bk-muted">
          Documento vigente: <strong>${S.escapeHtml(tycVigente.pais)} · ${S.escapeHtml(tycVigente.version_documento)}</strong>.
          La billetera inicia en $0 ARS y se fondea acreditando la mesada desde Familia.
        </p>
        ${!isTitular ? `<div class="bk-banner warn">Solo el Titular puede crear perfiles Kids.</div>` : ""}
        <form id="alta-form">
          <div id="alta-terms"><div class="flow-progress"><span>Paso 1 de 2 · Antes de empezar</span><div><i class="done"></i><i></i></div></div>
            <fieldset style="border:0;padding:0;margin:0"><legend>Tu acompañamiento hace la diferencia</legend><p class="sub">Revisá y aceptá cada condición antes de completar el perfil.</p>${checkboxesHtml}</fieldset>
            <button id="alta-continue" type="button" class="primary" disabled>Aceptar y continuar →</button>
          </div>
          <div id="alta-profile" hidden><div class="flow-progress"><span>Paso 2 de 2 · Su espacio</span><div><i class="done"></i><i class="done"></i></div></div>
            <button id="alta-back" type="button" class="back">← Revisar las condiciones</button>
            <div class="bk-field"><label for="alta-nombre">¿Cómo se llama?</label><input id="alta-nombre" type="text" maxlength="30" placeholder="Por ejemplo, Valen" required disabled></div>
            <div class="bk-field"><label for="alta-edad">¿Cuántos años tiene?</label><input id="alta-edad" type="number" min="6" max="17" value="9" required disabled></div>
            <fieldset class="avatar-picker"><legend>Elegí su avatar</legend><div class="avatar-grid">${AVATARS.map((avatar,index)=>`<label class="avatar-option"><input type="radio" name="avatar" value="${avatar.id}" ${index===0?'checked':''}><span class="avatar-tile"><img src="/avatars/${avatar.id}.svg" alt=""><span>${S.escapeHtml(avatar.name)}</span><span class="avatar-check" aria-hidden="true">✓</span></span></label>`).join("")}</div></fieldset>
            <p class="avatar-credit">Ilustraciones de Lisa Wischofsky · Adventurer / DiceBear · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a></p>
            <p class="sub">Comienza con $0. Sus reglas iniciales se adaptan a la edad; después podés revisarlas en Reglas.</p>
            <button type="submit" class="primary" ${!isTitular?'disabled':''}>Crear su billetera</button>
          </div>
        </form>
      </section>
    `;

    const consentReady = () => [...els.main.querySelectorAll(".tyc-block-check")].every(check => check.checked);
    const setStep = profile => {
      document.getElementById("alta-terms").hidden=profile;
      document.getElementById("alta-profile").hidden=!profile;
      document.getElementById("alta-nombre").disabled=!profile;
      document.getElementById("alta-edad").disabled=!profile;
      els.main.scrollTop=0;
    };
    els.main.querySelectorAll(".tyc-block-check").forEach(check=>check.addEventListener("change",()=>{
      document.getElementById("alta-continue").disabled=!isTitular||!consentReady();
    }));
    document.getElementById("alta-continue").addEventListener("click",()=>{if(isTitular&&consentReady())setStep(true);});
    document.getElementById("alta-back").addEventListener("click",()=>setStep(false));

    document.getElementById("alta-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      clearBanner();
      const bloques = [...document.querySelectorAll(".tyc-block-check")].map((el) => ({
        bloque_id: el.dataset.blockId,
        aceptado: el.checked,
      }));
      try {
        const res = await S.apiFetch("/hijos", {
          actorId: state.actorId,
          method: "POST",
          body: {
            nombre: document.getElementById("alta-nombre").value.trim(),
            avatar_id: document.querySelector('input[name="avatar"]:checked').value,
            edad: Number(document.getElementById("alta-edad").value),
            tyc: {
              version_documento: tycVigente.version_documento,
              bloques,
            },
          },
        });
        state.selectedWalletId = res.saldo.billetera_id;
        localStorage.setItem("bk_padre_wallet", state.selectedWalletId);
        state.activeTab = "familia";
        updateTabButtons();
        showBanner("ok", `Billetera creada para ${res.perfil.nombre} ($0 ARS inicial; acreditá su mesada desde Familia).`);
        await loadAll({ silent: true });
      } catch (err) {
        showBanner("error", err.message);
      }
    });
  }

  function updateTabButtons() {
    document.querySelectorAll(".bk-tab").forEach((btn) => {
      btn.setAttribute("aria-selected", btn.dataset.tab === state.activeTab ? "true" : "false");
    });
    window.BeloKidsDesign.syncNav();
  }

  document.querySelectorAll(".bk-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      updateTabButtons();
      els.main.scrollTop=0;
      document.getElementById("family-options").open=false;
      if (state.activeTab === "auditoria") {
        loadAll();
      } else {
        renderTab();
      }
    });
  });

  els.actorSelect.addEventListener("change", () => {
    state.actorId = els.actorSelect.value;
    localStorage.setItem("bk_padre_actor", state.actorId);
    state.pomboCache.clear();
    clearBanner();
    loadAll();
  });

  els.btnRefresh.addEventListener("click", () => {
    state.pomboCache.clear();
    loadAll();
  });

  window.BeloKidsDesign.syncNav();
  loadAll();
  setInterval(() => {
    if (!document.hidden && !els.dialog.open) {
      loadAll({ silent: true });
    }
  }, 4000);
})();
