(() => {
  const S = window.BeloKidsShared;

  const state = {
    actorId: new URLSearchParams(window.location.search).get("kid") || "kid_santi",
    activeTab: "inicio",
    walletState: null,
    pomboCache: new Map(), // `${propuesta_id}:${estado}` -> pombo explanation
    pomboInterpret: null,
    inFlight: false,
    purchase: { step: 1, name: "", category: "", price: "", key: null },
    sending: false,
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
      document.body.dataset.stage = ws.hijo.plantilla_edad === "6_9" ? "puppy" : ws.hijo.plantilla_edad === "14_17" ? "urban" : "junior";
      document.getElementById("kid-avatar").src = `/avatars/${encodeURIComponent(ws.hijo.avatar_id || "leo")}.svg`;
      document.querySelector('[data-tab="tarjeta"]').hidden = ws.hijo.plantilla_edad === "6_9";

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
    if (state.activeTab === "perfil") return renderPerfil();
  }

  function renderInicio() {
    const ws = state.walletState, saldo = ws.saldo, meta = ws.metas?.metas?.[0];
    const latest = ws.propuestas_kids?.[0];
    const latestState = latest ? S.describeProposalState(latest.estado, "kids") : null;
    const explanation = latest ? state.pomboCache.get(pomboCacheKey(latest.propuesta_id, latest.estado)) : null;
    const mood = saldo.estado_billetera === "congelada" ? "protegiendo" : latestState?.mood || "saludando";
    els.main.innerHTML = `
      <div class="eyeline"><div><p class="sub">Qué bueno verte por acá</p><h2>Hola, ${S.escapeHtml(ws.hijo.apodo || ws.hijo.nombre)} ${vectorIcon("sun")}</h2></div><span class="pill">TU ESPACIO</span></div>
      <section class="balance"><span>Disponible para usar</span><div class="amount">${S.formatArs(saldo.disponible,saldo.exponente)}</div><span class="currency">PESOS ARGENTINOS · ARS</span>
        <p><span class="ants">${vectorIcon("ant")} ${S.formatHormiguitas(saldo.disponible,saldo.exponente).replace(" 🐜", "")}</span></p>
        <div class="divider"><span>Guardado para ${S.escapeHtml(meta?.nombre || "tu meta")}</span><strong>${S.formatArs(saldo.ahorrado_en_metas,saldo.exponente)}</strong></div>
        <button class="primary" data-kids-go="pedir">＋ Quiero pedir algo</button>
      </section>
      ${saldo.estado_billetera === "congelada" ? '<div class="notice">Tu billetera está en pausa. Un adulto puede ayudarte a revisarla.</div>' : ""}
      <div class="pombo-note"><img src="${S.getPomboAsset(ws.hijo.plantilla_edad,mood)}" alt="Pombo"><div><strong>POMBO TE ACOMPAÑA</strong><p>${S.escapeHtml(explanation?.mensaje_nino || "Tu ahorro va por separado. Vamos a cuidar tus pequeños grandes planes.")}</p></div></div>
      ${latest ? `<section class="card status-card"><span class="pill">${S.escapeHtml(latestState.label)}</span><h3 style="margin-top:12px">${S.escapeHtml(latest.comercio?.nombre || "Tu pedido")}</h3><p class="sub">${S.escapeHtml(latestState.detail)}</p></section>` : ""}
      ${meta ? `<section class="card"><div class="bike-art">${vectorIcon("bike")}</div><div class="row"><h3>Tu ${S.escapeHtml(meta.nombre)}</h3><span class="pill">${meta.porcentaje_progreso}%</span></div><progress value="${Math.min(100,meta.porcentaje_progreso)}" max="100" aria-label="Progreso de tu meta"></progress><p class="sub">${S.formatArs(meta.acumulado_unidades_menores,saldo.exponente)} de ${S.formatArs(meta.objetivo_unidades_menores,saldo.exponente)}</p><button class="text-btn" data-kids-go="meta">Ver mi meta →</button></section>` : ""}
      <div class="row section-title"><h3>Lo que pasó con tu dinero</h3><button class="text-btn" data-kids-go="perfil">Ver todo</button></div>
      ${movements(2)}
    `;
    bindShortcuts();
  }

  function movements(limit = 30) {
    const ws = state.walletState;
    return [...ws.movimientos].reverse().slice(0,limit).map(m => `<div class="activity"><span class="symbol">${vectorIcon(m.tipo === "mesada" ? "sun" : m.tipo === "ahorro_meta" ? "flag" : "card")}</span><div class="info"><strong>${S.escapeHtml(m.etiqueta)}</strong><small>${S.formatDateTime(m.ts)}</small></div><b>${m.tipo === "mesada" ? "+" : m.tipo === "ahorro_meta" ? "→" : "−"} ${S.formatArs(m.unidades_menores,m.exponente)}</b></div>`).join("") || '<p class="sub">Tu próxima historia empieza con la mesada.</p>';
  }

  function bindShortcuts() {
    els.main.querySelectorAll("[data-kids-go]").forEach(button => button.addEventListener("click", () => {
      state.activeTab = button.dataset.kidsGo; updateTabButtons(); renderTab(); els.main.scrollTop = 0;
    }));
  }

  function renderPerfil() {
    const ws = state.walletState;
    els.main.innerHTML = `<p class="sub">TU ESPACIO</p><h2>${S.escapeHtml(ws.hijo.apodo || ws.hijo.nombre)}</h2><p class="sub">${ws.hijo.edad} años · Un paso a la vez</p><section class="card"><h3>Tus movimientos</h3>${movements()}</section><button class="secondary" id="text-size">Cambiar tamaño del texto</button><button class="text-btn" data-kids-go="tarjeta">Ver mis reglas →</button>`;
    document.getElementById("text-size").addEventListener("click", () => document.body.classList.toggle("large-text"));
    bindShortcuts();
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

    if (ws.hijo.plantilla_edad === "6_9") {
      document.getElementById("aporte-form").replaceWith(Object.assign(document.createElement("p"), { className: "sub", textContent: "Parte de tu mesada ya va a tu meta. Si querés guardar más, hablalo con un adulto." }));
    }
    document.getElementById("aporte-form")?.addEventListener("submit", async (e) => {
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
    const ws = state.walletState, p = state.purchase;
    const choices = window.BeloKidsPurchaseOptions;
    const progress = `<div class="flow-progress"><span>Paso ${p.step} de 3</span><div aria-hidden="true">${[1,2,3].map(n=>`<i class="${n<=p.step?'done':''}"></i>`).join("")}</div></div>`;
    const frozen = ws.saldo.estado_billetera === "congelada";
    const minor = Math.round(Number(p.price) * 10 ** ws.saldo.exponente);
    els.main.innerHTML = progress + (p.step === 1 ? `
      <p class="sub">EMPECEMOS</p><h2>¿Qué querés comprar?</h2><p class="flow-description">Elegí lo que más se parezca.</p>
      <form id="idea-step"><fieldset class="category-picker"><legend class="sr-only">Tipo de compra</legend>${choices.map(([value,icon,title])=>`<label class="category-option"><input type="radio" name="category" value="${value}" ${p.category===value?'checked':''} required><span class="category-tile"><span class="category-icon">${vectorIcon(icon)}</span><span>${title}</span><span class="category-check" aria-hidden="true">✓</span></span></label>`).join("")}</fieldset><label for="purchase-name">¿Qué es exactamente?</label><input id="purchase-name" name="item" maxlength="60" value="${S.escapeHtml(p.name)}" placeholder="Por ejemplo, un cuento" required><button class="primary">Seguir →</button></form><p class="flow-footnote">Todavía no estás comprando nada.</p>
    ` : p.step === 2 ? `
      <button class="back" data-flow-back="1">← Volver</button><p class="sub">EL PRECIO</p><h2>¿Cuánto cuesta?</h2><p class="flow-description">${S.escapeHtml(p.name)}</p>
      <form id="price-step"><label for="purchase-price">Precio en pesos</label><div class="price-input"><span aria-hidden="true">$</span><input id="purchase-price" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" value="${S.escapeHtml(p.price)}" placeholder="0" required></div><p class="sub">Tenés ${S.formatArs(ws.saldo.disponible,ws.saldo.exponente)} para usar.</p><button class="primary">Ver mi pedido →</button></form><p class="flow-footnote">El ahorro de tu meta queda separado.</p>
    ` : `
      <button class="back" data-flow-back="2">← Cambiar el precio</button><p class="sub">TODO A LA VISTA</p><h2>¿Así está bien?</h2><section class="purchase-summary"><span class="summary-icon">${vectorIcon(choices.find(c=>c[0]===p.category)?.[1] || "sparkle")}</span><h3>${S.escapeHtml(p.name)}</h3><div class="amount">${S.formatArs(minor,ws.saldo.exponente)}</div></section><div class="purchase-impact"><div><span>Disponible hoy</span><strong>${S.formatArs(ws.saldo.disponible,ws.saldo.exponente)}</strong></div><div><span>Tu ahorro</span><strong>${S.formatArs(ws.saldo.ahorrado_en_metas,ws.saldo.exponente)}</strong></div></div><p class="permission-hint">Al enviarlo revisamos las reglas de tu familia. Si hace falta permiso, un adulto tiene que confirmar antes del cobro.</p>${frozen ? '<div class="notice">Las compras están en pausa. Un adulto puede ayudarte.</div>' : ''}<button id="send-request" class="primary" ${frozen || state.sending ? 'disabled' : ''}>${state.sending?'Enviando…':'Enviar mi pedido'}</button><button class="text-btn flow-cancel" data-kids-go="inicio">Ahora no</button>
    `);
    els.main.querySelectorAll("[data-flow-back]").forEach(button => button.addEventListener("click",()=>{ p.step=Number(button.dataset.flowBack); renderPedir(); }));
    document.getElementById("idea-step")?.addEventListener("submit",event=>{
      event.preventDefault(); const form = new FormData(event.target);
      const name=String(form.get("item")).trim(), category=String(form.get("category"));
      if(name!==p.name||category!==p.category) p.key=null;
      p.name=name; p.category=category;
      if (!p.name || !choices.some(c=>c[0]===p.category)) return;
      p.step=2; renderPedir(); els.main.scrollTop=0;
    });
    document.getElementById("price-step")?.addEventListener("submit",event=>{
      event.preventDefault(); const price=document.getElementById("purchase-price").value;
      if(price!==p.price) p.key=null;
      p.price=price;
      const amount=Math.round(Number(p.price)*10**ws.saldo.exponente);
      if(!Number.isSafeInteger(amount)||amount<1) return;
      p.step=3; renderPedir(); els.main.scrollTop=0;
    });
    document.getElementById("send-request")?.addEventListener("click",async()=>{
      if(state.sending) return; state.sending=true; clearBanner(); renderPedir();
      p.key ||= S.newIdempotencyKey("sol");
      try {
        const res=await S.apiFetch("/solicitudes",{actorId:state.actorId,method:"POST",idempotencyKey:p.key,body:{billetera_id:ws.billetera_id,tipo:"compra",categoria:p.category,monto:{unidades_menores:minor,exponente:ws.saldo.exponente,moneda:ws.saldo.moneda},comercio:{nombre:p.name},contexto:{solicitud_nino:p.name}}});
        state.pomboCache.clear(); state.purchase={step:1,name:"",category:"",price:"",key:null}; state.activeTab="inicio"; updateTabButtons();
        const result=S.describeProposalState(res.estado,"kids"); showBanner(result.pillClass==="danger"?"error":"ok",result.detail); await loadAll({silent:true});
      } catch(error) { showBanner("error",error.message); }
      finally { state.sending=false; renderTab(); }
    });
    bindShortcuts();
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
    window.BeloKidsDesign.syncNav();
  }

  document.querySelectorAll(".bk-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      updateTabButtons();
      renderTab();
      els.main.scrollTop=0;
    });
  });

  document.getElementById("pombo-ask-form").addEventListener("submit", async event => {
    event.preventDefault(); const ws=state.walletState; const msg=document.getElementById("pombo-msg").value.trim();
    if(!ws||!msg) return; window.PomboPanel.thinking();
    try { const data=await S.apiFetch("/pombo/interpretar",{actorId:state.actorId,method:"POST",body:{billetera_id:ws.billetera_id,mensaje_nino:msg}}); state.pomboInterpret=data; window.PomboPanel.answer(data); }
    catch { window.PomboPanel.rest(); }
  });
  document.getElementById("pombo-msg").addEventListener("input",()=>window.PomboPanel.listening());

  els.btnRefresh.addEventListener("click", () => {
    state.pomboCache.clear();
    loadAll();
  });

  window.BeloKidsDesign.syncNav();
  loadAll();
  setInterval(() => {
    if (!document.hidden) {
      loadAll({ silent: true });
    }
  }, 4000);
})();
