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
    realLocked: new Set(), // propuestas con confirmación real de resultado desconocido: solo conciliar, nunca reenviar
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

  // Pago real P2P en COP (solo cuando el backend local lo declara).
  const copFormat = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });
  const cop = (value) => `$${copFormat.format(Number(value) || 0)} COP`;
  const copMoney = (m) => cop(Number(m?.unidades_menores) / 10 ** (m?.exponente || 0));
  // Importe con su moneda real: COP no se muestra como ARS.
  const fmtAmount = (m) => (m?.moneda === "COP" ? copMoney(m) : `${S.formatArs(m.unidades_menores, m.exponente)} ARS`);
  const TERMINAL = new Set(["ejecutada", "fallida", "rechazada", "expirada", "cancelada", "bloqueada"]);
  function isRealItem(item) {
    return Boolean(state.walletState?.demo_real?.enabled) &&
      Boolean(item?.demo_real_detalle || item?.propuesta?.tipo === "transferencia_p2p" || item?.propuesta?.monto?.moneda === "COP");
  }
  function awaitingRealConfirm(item) {
    const d = item?.demo_real_detalle, q = item?.cotizacion;
    return isRealItem(item) && item.estado === "ejecutando" && Boolean(q?.referencia_proveedor) && Boolean(d?.quote_hash) &&
      d.status === "cotizada" && d.committed !== true && !state.realLocked.has(item.propuesta.propuesta_id);
  }
  function realNeedsReconcile(item) {
    const d = item?.demo_real_detalle;
    if (!isRealItem(item) || TERMINAL.has(item.estado)) return false;
    return d?.committed === true || ["pendiente_proveedor", "incierta", "incierto"].includes(d?.status) || state.realLocked.has(item.propuesta.propuesta_id);
  }
  function quoteTotal(q) {
    const debit = (q?.debits || []).filter((m) => m.moneda === "COP").reduce((sum, m) => sum + Number(m.unidades_menores) / 10 ** (m.exponente || 0), 0);
    return debit || (Number(q?.monto?.unidades_menores) || 0) + (Number(q?.comision?.unidades_menores) || 0);
  }
  function safeBeloLink(raw) {
    try {
      const url = new URL(raw);
      return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
    } catch { return null; }
  }
  function currentItem(proposalId) {
    return (state.walletState?.bandeja_padre?.propuestas || []).find((p) => p.propuesta.propuesta_id === proposalId) || null;
  }
  function realDialog() {
    let dialog = document.getElementById("real-pay-dialog");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "real-pay-dialog"; dialog.className = "bk-dialog";
      dialog.setAttribute("aria-labelledby", "real-pay-title");
      document.body.append(dialog);
    }
    return dialog;
  }

  // Consentimiento explícito dentro del teléfono: nunca se confirma solo ni por polling.
  function openRealPayment(proposalId) {
    const item = currentItem(proposalId);
    if (!item || !awaitingRealConfirm(item) || state.session?.actor?.rol !== "padre") return;
    const q = item.cotizacion, d = item.demo_real_detalle, shownReference = q.referencia_proveedor, shownHash = d.quote_hash;
    const confirmUntil = Math.min(Date.parse(q.expira_en), item.aprobacion?.expira_en ? Date.parse(item.aprobacion.expira_en) : Infinity);
    const expired = confirmUntil <= Date.now();
    const dialog = realDialog();
    dialog.innerHTML = `<h3 id="real-pay-title" style="margin-top:0">Revisar pago real</h3>
      <p><span class="bk-pill mint">Pago real en COP · cuenta adulta de prueba</span></p>
      <div class="detail-line"><span>Origen configurado</span><strong>@${S.escapeHtml(d.origin || "cuenta de prueba")}</strong></div><div class="detail-line"><span>Destino real</span><strong>@${S.escapeHtml(d.destination)}</strong></div>
      <div class="detail-line"><span>Importe</span><strong>${copMoney(q.monto)}</strong></div>
      <div class="detail-line"><span>Comisión</span><strong>${q.comision ? copMoney(q.comision) : "—"}</strong></div>
      <div class="detail-line"><span>Total a debitar</span><strong>${cop(quoteTotal(q))}</strong></div>
      <div class="detail-line"><span>Confirmar antes de</span><strong>${S.escapeHtml(S.formatDateTime(new Date(confirmUntil).toISOString()))}</strong></div>
      <p class="bk-muted">Referencia: ${S.escapeHtml(shownReference)}</p>
      <p class="bk-muted">Belo no verificó la identidad de las cuentas por nosotros: la verificaste vos al confirmarlas. Si confirmás, se envía la orden a Belo y el dinero real puede salir. Esto no se puede deshacer desde acá.</p>
      ${expired ? '<div class="bk-banner warn">La cotización venció. No se puede confirmar; pedí una nueva.</div>' : ""}
      <label style="display:flex; align-items:flex-start; gap:8px; margin:12px 0"><input id="real-pay-consent" type="checkbox" style="width:20px; min-height:20px; margin-top:2px" ${expired ? "disabled" : ""}><span>Revisé el destino, el importe, la comisión y el total, y autorizo este pago real de prueba.</span></label>
      <label for="real-pay-pin">PIN privado del titular</label><input id="real-pay-pin" type="password" inputmode="numeric" autocomplete="off" minlength="6" maxlength="12" placeholder="PIN del titular" aria-describedby="real-pay-error">
      <p id="real-pay-error" class="bk-muted" role="alert"></p>
      <div class="bk-actions"><button id="real-pay-confirm" type="button" class="bk-btn primary" disabled>Confirmar pago real</button><button id="real-pay-cancel" type="button" class="bk-btn">Cancelar</button></div>`;
    const consent = dialog.querySelector("#real-pay-consent"), confirm = dialog.querySelector("#real-pay-confirm"), error = dialog.querySelector("#real-pay-error");
    consent.addEventListener("change", () => { confirm.disabled = expired || !consent.checked; });
    dialog.querySelector("#real-pay-cancel").addEventListener("click", () => dialog.close());
    confirm.addEventListener("click", async () => {
      if (confirm.disabled) return;
      const latest = currentItem(proposalId), lq = latest?.cotizacion, ld = latest?.demo_real_detalle;
      if (!latest || !awaitingRealConfirm(latest) || lq.referencia_proveedor !== shownReference || ld.quote_hash !== shownHash) {
        error.textContent = "El pago cambió mientras lo revisabas. Cerrá esta ventana y revisalo de nuevo."; confirm.disabled = true; return;
      }
      if (Math.min(Date.parse(lq.expira_en), latest.aprobacion?.expira_en ? Date.parse(latest.aprobacion.expira_en) : Infinity) <= Date.now()) { error.textContent = "El plazo para confirmar venció. Creá otro pedido."; confirm.disabled = true; return; }
      if(!/^[0-9]{6,12}$/.test(dialog.querySelector("#real-pay-pin").value)){error.textContent="Ingresá el PIN privado del titular.";return;}
      confirm.disabled = true; consent.disabled = true; error.textContent = "Enviando la confirmación…";
      clearBanner();
      try {
        const res = await S.apiFetch(`/demo/belo/propuestas/${encodeURIComponent(proposalId)}/confirmar`, {
          actorId: state.actorId, method: "POST", body: { reference: shownReference, hash: shownHash, pin: dialog.querySelector("#real-pay-pin").value },
        });
        state.realLocked.delete(proposalId);
        dialog.close();
        const result = S.describeProposalState(res?.estado, "padre");
        showBanner(result.pillClass === "danger" ? "error" : "info", `Confirmación procesada: ${result.label}. ${result.detail} Solo "Confirmada" prueba que el dinero se movió.`);
      } catch (err) {
        if (err.status && err.status < 500) { error.textContent = err.message; consent.disabled = false; confirm.disabled = !consent.checked; return; }
        // Sin respuesta clara: pudo haberse enviado. Solo se concilia, nunca se reenvía.
        state.realLocked.add(proposalId);
        dialog.close();
        showBanner("warn", "No sabemos si Belo recibió la confirmación. No la repitas: usá Conciliar pago existente.");
      }
      await loadAll({ silent: true });
    });
    window.BeloKidsOverlays.open(dialog);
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

    const dr = ws.demo_real?.enabled ? ws.demo_real : null, budget = dr?.budget;
    const demoRealCard = dr
      ? `<section class="bk-card" style="border: 2px solid var(--bk-violet)">
          <span class="bk-pill mint">Pago real de prueba · COP</span>
          <h3 style="margin-top: 8px">Presupuesto de pruebas (aparte del saldo Kids)</h3>
          <div class="detail-line"><span>Destino permitido</span><strong>@${S.escapeHtml(dr.belotag)}</strong></div>
          <div class="detail-line"><span>Máximo por pago</span><strong>${cop(dr.max_payment)}</strong></div>
          ${budget ? `<div class="detail-line"><span>Presupuesto total</span><strong>${cop(budget.total)}</strong></div>
          <div class="detail-line"><span>Comprometido (confirmación enviada)</span><strong>${cop(budget.committed)}</strong></div>
          <div class="detail-line"><span>Reservado (cotizado, sin confirmar)</span><strong>${cop(budget.reserved)}</strong></div>
          <div class="detail-line"><span>Disponible</span><strong>${cop(budget.available)}</strong></div>` : ""}
          <p class="bk-muted">${dr.ready ? "Cuentas confirmadas: se pueden pedir pagos." : "Todavía no están conectadas y confirmadas las cuentas de prueba."} Aprobar un pedido en Belo Kids no envía dinero: después revisás la cotización y confirmás el pago real en Decisiones. Solo el estado final "Confirmada" prueba que se movió dinero.</p>
        </section>`
      : "";
    const fmtWallet = (units) => (saldo.moneda === "COP" ? copMoney({ unidades_menores: units, exponente: saldo.exponente }) : S.formatArs(units, saldo.exponente));
    const umbral = ws.politica.reglas.find(r=>r.tipo==="limite_transaccion"&&r.activa)?.max?.unidades_menores;
    const pending = (ws.bandeja_padre?.aprobaciones || []).filter(a=>a.estado==="pendiente").length;
    els.main.innerHTML = `
      <div class="eyeline"><div><p class="sub">Qué bueno verte por acá</p><h2>Tu familia</h2></div><span class="pill">A SU LADO</span></div>
      <div class="child-selector"><span class="child-avatar"><img src="/avatars/${S.escapeHtml(ws.hijo.avatar_id || "leo")}.svg" alt=""></span><div><strong>${S.escapeHtml(ws.hijo.nombre)}</strong><span>${ws.hijo.edad} años · ${isFrozen?'Billetera en pausa':'Billetera activa'}</span></div><button class="text-btn" data-parent-go="alta">+ Agregar</button></div>
      ${isFrozen?'<div class="notice">Las compras están en pausa. Podés revisar la billetera antes de volver a activarla.</div>':''}
      <section class="balance"><span>Disponible de ${S.escapeHtml(ws.hijo.nombre)}</span><div class="amount">${fmtWallet(saldo.disponible)}</div><div class="currency">${saldo.moneda === "COP" ? "PESOS COLOMBIANOS · COP" : "PESOS ARGENTINOS · ARS"}</div><div class="divider"><span>Guardado para ${S.escapeHtml(meta?.nombre || 'su meta')}</span><strong>${fmtWallet(saldo.ahorrado_en_metas)}</strong></div><button class="primary" data-parent-go="decisiones">${pending?'Ver '+pending+' pedido'+(pending>1?'s':'')+' pendiente'+(pending>1?'s':''):'Ver decisiones'}</button></section>
      <div class="pombo-note"><img src="${S.getPomboAsset(ws.hijo.plantilla_edad,isFrozen?'protegiendo':'base')}" alt="Pombo"><div><strong>POMBO TE CUENTA</strong><p>${pending?'Hay pedidos para revisar juntos. Enviar un pedido no hace el cobro.':'Sus ahorros están separados del dinero disponible para gastar.'}</p></div></div>
      <div class="section-heading"><h3>Así lo acompañás</h3><button class="text-btn" data-parent-go="reglas">Ver reglas</button></div><div class="rule-summary"><div class="rule-symbol">${vectorIcon('shield')}</div><div><strong>${umbral? 'Umbral por compra: '+fmtWallet(umbral):'Reglas adaptadas a su etapa'}</strong><p>Ahorro de mesada: ${meta?.porcentaje_mesada || 0}% · Vos acompañás sus decisiones</p></div></div>
      <button id="${isFrozen?'btn-unfreeze':'btn-freeze'}" class="list-button"><span>${isFrozen?'Revisar y activar billetera':'Pausar la billetera'}</span><span aria-hidden="true">›</span></button>
      ${dr ? "" : '<button id="btn-mesada" class="secondary">Enviar una mesada ($50.000)</button>'}
      <section class="card"><h3>Sus movimientos</h3>${movimientosHtml}</section>
      <details class="card"><summary>Extractos y comprobantes</summary><p class="sub">Descargá los movimientos de la billetera.</p><label for="extract-month">Mes</label><input id="extract-month" type="month" value="${currentMonth}"><button id="btn-csv-month" class="secondary">Descargar extracto mensual</button><p class="sub">Reporte anual ${currentYear}${!isTitular?' · Solo Titular':''}</p><button id="btn-annual-csv" class="secondary">Descargar reporte anual</button><button id="btn-annual-json" class="text-btn">Ver el detalle del reporte</button><pre id="annual-preview" hidden style="font-size:11px;overflow:auto"></pre></details>
      ${beloRealCard}
      ${demoRealCard}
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
    const isTitular = state.session?.actor?.rol === "padre";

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
              const real = propItem ? isRealItem(propItem) : false;
              const monto = prop ? fmtAmount(prop.monto) : "—";
              const motivos = S.formatMotivos(decision?.motivos || []);

              return `<article class="bk-card" style="margin-bottom:12px; border: 2px solid var(--bk-violet)">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px">
                  <span class="bk-pill warn">Pendiente en Belo Kids</span>
                  <span class="bk-muted">Vence: ${S.formatDateTime(ap.expira_en)}</span>
                </div>
                <h3 style="margin-top:8px">${S.escapeHtml(prop?.contraparte?.nombre || comercio)} — ${monto}</h3>
                ${real ? '<p class="bk-muted" style="margin:4px 0"><span class="bk-pill mint">Pago real de prueba · COP</span> Se paga desde la cuenta adulta de prueba. Aprobar acá no envía dinero: después vas a revisar la cotización y confirmar el pago real aparte.</p>' : ""}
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
                  <button class="bk-btn primary" data-decide="aprobar" data-real="${real ? "1" : ""}" data-ap="${S.escapeHtml(ap.aprobacion_id)}" data-hash="${S.escapeHtml(ap.hash_propuesta)}" ${isFrozen ? "disabled" : ""}>Aprobar en Belo Kids</button>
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
              const real = isRealItem(item);
              const dReal = item.demo_real_detalle;
              const quoteReady = awaitingRealConfirm(item);
              const needsConciliate = item.estado === "incierta" || item.estado === "pendiente_proveedor" || realNeedsReconcile(item);
              const approvalLink = real && dReal?.approval_url ? safeBeloLink(dReal.approval_url) : null;
              const stOverride = quoteReady
                ? { label: "Cotización lista: falta tu confirmación", pillClass: "warn", detail: "Todavía no se envió dinero. Revisá destino, importe y total antes de confirmar." }
                : real && item.estado === "ejecutando" && dReal?.committed === true
                  ? { label: "Confirmación enviada a Belo", pillClass: "warn", detail: "Falta el resultado final. Conciliá el pago existente; no se vuelve a enviar." }
                  : null;
              const stShown = stOverride ? { ...st, ...stOverride } : st;
              const needsManual = item.estado === "requiere_revision" && !real;
              const comision = ultRes?.comision || item.cotizacion?.comision || null;
              return `<li class="bk-list-item" style="flex-direction:column; align-items:stretch">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap">
                  <div>
                    <strong>${S.escapeHtml(p.contraparte?.nombre || p.comercio?.nombre || p.categoria)}</strong> — ${fmtAmount(p.monto)}${real ? ' <span class="bk-pill mint">Pago real · COP</span>' : ""}
                    <div class="bk-muted">${S.escapeHtml(S.formatMotivos((item.decision_reevaluacion || item.decision_inicial)?.motivos || []))}</div>
                    ${comision ? `<div class="bk-muted">Comisión: ${comision.moneda === "COP" ? copMoney(comision) : `${S.formatArs(comision.unidades_menores, comision.exponente)} ${S.escapeHtml(comision.moneda)}`}</div>` : ""}
                  </div>
                  <span class="bk-pill ${stShown.pillClass}">${S.escapeHtml(stShown.label)}</span>
                </div>
                <p class="bk-muted" style="margin:4px 0 0">${S.escapeHtml(stShown.detail)}</p>
                ${real && dReal?.failure ? `<p class="bk-banner warn">${S.escapeHtml(dReal.failure)}</p>` : ""}
                ${
                  quoteReady
                    ? `<p class="bk-muted" style="margin:4px 0 0">La cotización vence ${S.escapeHtml(S.formatDateTime(item.cotizacion.expira_en))}.</p>
                       <div class="bk-actions">${isTitular
                         ? `<button class="bk-btn small primary" data-real-review="${S.escapeHtml(p.propuesta_id)}">Revisar pago real</button>`
                         : '<span class="bk-muted">Solo el titular puede revisar y confirmar este pago real.</span>'}</div>`
                    : ""
                }
                ${
                  approvalLink
                    ? `<p class="bk-muted" style="margin:6px 0 0">Belo pide tu aprobación. Antes de aprobar, verificá que el total sea ${cop(quoteTotal(item.cotizacion))} y que el destino sea @${S.escapeHtml(dReal.destination)}.</p>
                       <div class="bk-actions"><a class="bk-btn small" href="${S.escapeHtml(approvalLink)}" target="_blank" rel="noopener noreferrer">Abrir aprobación en Belo</a></div>`
                    : ""
                }
                ${
                  pombo
                    ? `<p style="margin:6px 0 0; font-size:0.88rem"><strong>Pombo (${pombo.origen === "gemini" ? "Gemini" : "Respaldo"}):</strong> ${S.escapeHtml(pombo.mensaje_padre)}</p>`
                    : ""
                }
                ${
                  needsConciliate
                    ? `<div class="bk-actions"><button class="bk-btn small primary" data-conciliar="${S.escapeHtml(p.propuesta_id)}">${real ? "Conciliar pago existente" : "Conciliar estado con proveedor"}</button></div>${real ? '<p class="bk-muted" style="margin:4px 0 0">Solo consulta el estado en Belo. No vuelve a enviar el dinero.</p>' : ""}`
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
            ? (btn.dataset.real === "1"
              ? "Pago real de prueba en COP. Aprobar en Belo Kids reevalúa las reglas y pide la cotización, pero no envía dinero: después tenés que revisar y confirmar el pago real aparte."
              : "El backend reevaluará saldo, reglas y bloqueo antes de ejecutar el débito.")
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
          showBanner("ok", resultado === "aprobar" ? (btn.dataset.real === "1" ? "Solicitud aprobada en Belo Kids. No se envió dinero: revisá la cotización y confirmá el pago real aparte." : "Solicitud aprobada y procesada.") : "Solicitud rechazada sin débito.");
          state.pomboCache.clear();
          await loadAll({ silent: true });
        } catch (err) {
          showBanner("error", err.message);
        }
      });
    });

    els.main.querySelectorAll("[data-real-review]").forEach((btn) => {
      btn.addEventListener("click", () => openRealPayment(btn.dataset.realReview));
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
