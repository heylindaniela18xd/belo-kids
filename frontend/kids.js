(() => {
  const S = window.BeloKidsShared;
  const preview = window.BeloKidsStagePreview;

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

  let renderedWallet = null;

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
      const ws = preview ? preview.wallet() : await S.apiFetch(`/billeteras/${encodeURIComponent(state.actorId)}/estado`, {
        actorId: state.actorId,
      });
      state.walletState = ws;
      document.body.dataset.stage = ws.hijo.plantilla_edad === "6_9" ? "puppy" : ws.hijo.plantilla_edad === "14_17" ? "urban" : "junior";
      document.getElementById("kid-avatar").src = `/avatars/${encodeURIComponent(ws.hijo.avatar_id || "leo")}.svg`;
      document.querySelector('[data-tab="tarjeta"]').hidden = ws.hijo.plantilla_edad === "6_9";

      const stage = document.body.dataset.stage;
      document.querySelectorAll('.stage-options [data-stage]').forEach(link=>link.setAttribute('aria-pressed',String(link.dataset.stage===stage)));
      document.getElementById('stage-context').textContent = preview ? `Ejemplo de ${preview.name} · ${preview.age} años · Sin pagos reales` : `Billetera de ${ws.hijo.apodo || ws.hijo.nombre} · ${ws.hijo.edad} años`;
      const walletLink = document.getElementById('connected-wallet');
      walletLink.hidden = !preview;
      walletLink.textContent = 'Salir del ejemplo →';
      document.getElementById('intro-title').innerHTML = stage==='puppy'?'De a poquito,<br>¡juntamos un montón!':stage==='urban'?'Tu dinero.<br>Tus próximos pasos.':'Hoy un poquito.<br>Mañana, tu bici.';
      document.getElementById('intro-copy').textContent = stage==='puppy'?'Descubrir, pedir y guardar. Siempre con compañía.':stage==='urban'?'Control de tus gastos, claridad para tus metas y un copiloto cerca.':'Un lugar para aprender a usar tu dinero, con Pombo a tu lado.';
      window.PomboPanel.update(ws, preview ? '' : state.actorId);
      els.kidBadge.textContent = `${ws.hijo.apodo || ws.hijo.nombre} · ${ws.hijo.edad} años`;

      const latest = ws.propuestas_kids?.[0];
      if (latest?.propuesta_id) {
        await fetchPomboForProposal(ws.billetera_id, latest.propuesta_id, latest.estado);
      }

      if (!silent) renderTab();
      else if (JSON.stringify(state.walletState) !== renderedWallet && !isUserEditingForm() && !document.querySelector(".device[data-overlay]")) {
        S.refreshView(els.main, renderTab);
      }
      window.BeloKidsDesign.syncNav();
    } catch (err) {
      showBanner("error", `No pudimos cargar tu billetera: ${err.message}`);
    } finally {
      state.inFlight = false;
      els.loadingBanner.hidden = true;
    }
  }

  function renderTab() {
    if (!state.walletState) return;
    renderedWallet = JSON.stringify(state.walletState);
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
      ${meta ? `<section class="card">${window.BeloKidsDesign.bikeArt()}<div class="row"><h3>Tu ${S.escapeHtml(meta.nombre)}</h3><span class="pill">${meta.porcentaje_progreso}%</span></div><progress value="${Math.min(100,meta.porcentaje_progreso)}" max="100" aria-label="Progreso de tu meta"></progress><p class="sub">${S.formatArs(meta.acumulado_unidades_menores,saldo.exponente)} de ${S.formatArs(meta.objetivo_unidades_menores,saldo.exponente)}</p><button class="text-btn" data-kids-go="meta">Ver mi meta →</button></section>` : ""}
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

  function openDetail(html) {
    const dialog = document.getElementById("kids-detail-dialog");
    document.getElementById("kids-detail-content").innerHTML = html;
    window.BeloKidsOverlays.open(dialog);
  }

  function renderMeta() {
    const ws=state.walletState, meta=ws.metas?.metas?.[0];
    if(!meta){els.main.innerHTML='<p class="sub">TU PRÓXIMO PLAN</p><h2>Mi meta</h2><section class="card soft"><p>Todavía no tenés una meta activa. Podés planearla con tu familia.</p></section>';return;}
    const young=ws.hijo.plantilla_edad==="6_9", urban=ws.hijo.plantilla_edad==="14_17";
    const complete=meta.faltante_unidades_menores<=0;
    const title=/bici/i.test(meta.nombre)?young?'Mi bici soñada':urban?'Mi próxima bici':'Mi primera bici':S.escapeHtml(meta.nombre);
    const money=n=>S.formatArs(n,ws.saldo.exponente);
    const note=complete?'¡Llegaste a tu meta! Ahora podés planear con tu familia cómo usar ese ahorro.':preview?`Con ${money(preview.automatic*100)} de cada mesada, llegarías en ${Math.ceil(meta.faltante_unidades_menores/(preview.automatic*100))} semanas. Es una estimación si seguís con el mismo ahorro.`:`Te faltan ${money(meta.faltante_unidades_menores)} para llegar. Cada aporte te acerca un poquito más.`;
    els.main.innerHTML=`<p class="sub">${young?'MI ALCANCÍA':urban?'OBJETIVO DE AHORRO':'UN POQUITO CADA SEMANA'}</p><h2>${title}</h2>
      ${/bici/i.test(meta.nombre)?window.BeloKidsDesign.bikeArt():`<div class="bike-art">${vectorIcon('flag')}</div>`}
      <section class="card soft"><div class="row"><span>Ya guardaste</span><span class="pill">${meta.porcentaje_progreso}%</span></div><div class="amount">${money(meta.acumulado_unidades_menores)}</div><p class="sub">Meta: ${money(meta.objetivo_unidades_menores)}</p><progress value="${meta.acumulado_unidades_menores}" max="${meta.objetivo_unidades_menores}" aria-label="Progreso de ahorro"></progress><p class="sub">Te faltan ${money(meta.faltante_unidades_menores)}.</p>${young?`<div class="ant-trail" aria-hidden="true">${vectorIcon('ant')}<span>· · ·</span>${vectorIcon('ant')}<span>· · ·</span>${vectorIcon('bike')}</div>`:''}</section>
      <div class="pombo-note"><img src="${S.getPomboAsset(ws.hijo.plantilla_edad,complete?'feliz':'base')}" alt="Pombo"><div><strong>POMBO TE CUENTA</strong><p>${S.escapeHtml(note)}</p></div></div>
      <section class="card"><div class="row"><strong>${young?'Tu familia te ayuda a guardar':'Ahorro automático'}</strong><span class="pill">${meta.porcentaje_mesada>0?'ACTIVO':'PAUSADO'} · ${meta.porcentaje_mesada}%</span></div><p class="sub">${preview?`De cada mesada de ${money(preview.allowance*100)}, se guardan ${money(preview.automatic*100)}.`:`De cada mesada se guarda el ${meta.porcentaje_mesada}% para esta meta.`} Tu familia configuró este plan.</p>${young?'':`<button id="open-saving" class="secondary" ${complete||ws.saldo.estado_billetera==='congelada'?'disabled':''}>Guardar un poquito más</button>`}</section>
      <p class="sub section-title">${vectorIcon('ant')} Una hormiguita representa $1.000. No son puntos ni dinero extra: es otra forma de ver tu ahorro.</p>`;
    document.getElementById('open-saving')?.addEventListener('click',()=>{
      const max=Math.min(ws.saldo.disponible,meta.faltante_unidades_menores),factor=10**ws.saldo.exponente;
      openDetail(`<h2 id="kids-detail-title">Un paso más para tu meta</h2><p class="sub">Disponible: ${money(ws.saldo.disponible)}. Falta: ${money(meta.faltante_unidades_menores)}.</p><form id="aporte-form"><label for="aporte-ars">¿Cuánto querés guardar?</label><input id="aporte-ars" type="number" inputmode="decimal" min="${1/factor}" step="${1/factor}" max="${max/factor}" required><p id="aporte-error" class="error" role="alert"></p><button class="primary" ${preview||max<1?'disabled':''}>Guardar para mi meta</button></form>${preview?'<p class="sub">Vista de ejemplo: podés revisar el diseño, pero no se guarda ni mueve dinero.</p>':''}`);
      document.getElementById('aporte-form').addEventListener('submit',async event=>{
        event.preventDefault(); if(preview)return;
        const units=Math.round(Number(document.getElementById('aporte-ars').value)*factor);
        if(!Number.isSafeInteger(units)||units<1||units>max)return;
        const button=event.target.querySelector('button');button.disabled=true;
        try{
          await S.apiFetch(`/billeteras/${encodeURIComponent(ws.billetera_id)}/metas/${encodeURIComponent(meta.meta_id)}/aportes`,{actorId:state.actorId,method:'POST',idempotencyKey:S.newIdempotencyKey('aporte'),body:{unidades_menores:units}});
          document.getElementById('kids-detail-dialog').close(); await loadAll({silent:true});renderTab();
        }catch(error){document.getElementById('aporte-error').textContent=error.message;button.disabled=false;}
      });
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
      <button class="back" data-flow-back="2">← Cambiar el precio</button><p class="sub">TODO A LA VISTA</p><h2>¿Así está bien?</h2><section class="purchase-summary"><span class="summary-icon">${vectorIcon(choices.find(c=>c[0]===p.category)?.[1] || "sparkle")}</span><h3>${S.escapeHtml(p.name)}</h3><div class="amount">${S.formatArs(minor,ws.saldo.exponente)}</div></section><div class="purchase-impact"><div><span>Disponible hoy</span><strong>${S.formatArs(ws.saldo.disponible,ws.saldo.exponente)}</strong></div><div><span>Tu ahorro</span><strong>${S.formatArs(ws.saldo.ahorrado_en_metas,ws.saldo.exponente)}</strong></div></div><p class="permission-hint">Al enviarlo revisamos las reglas de tu familia. Si hace falta permiso, un adulto tiene que confirmar antes del cobro.</p>${frozen ? '<div class="notice">Las compras están en pausa. Un adulto puede ayudarte.</div>' : ''}<button id="send-request" class="primary" ${preview || frozen || state.sending ? 'disabled' : ''}>${preview?'Vista de ejemplo · no envía':state.sending?'Enviando…':'Enviar mi pedido'}</button><button class="text-btn flow-cancel" data-kids-go="inicio">Ahora no</button>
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
      if(preview){showBanner('info','Vista de ejemplo: no se envían pedidos ni se mueve dinero.');return;}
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
    const ws=state.walletState, pol=ws.politica, frozen=ws.saldo.estado_billetera==='congelada';
    const young=ws.hijo.plantilla_edad==='6_9', urban=ws.hijo.plantilla_edad==='14_17';
    if(young){
      els.main.innerHTML=`<p class="sub">COMPRAMOS CON COMPAÑÍA</p><h2>Tu familia revisa tus pedidos</h2><div class="pombo-note"><img src="${S.getPomboAsset('6_9','base')}" alt="Pombo"><div><strong>POMBO TE CUENTA</strong><p>Todavía no usás tarjeta. Podés pedir lo que te gustaría y un adulto lo revisa con vos.</p></div></div><button class="primary" data-kids-go="pedir">Pedir algo</button>`;
      bindShortcuts();return;
    }
    const threshold=pol.umbral_unidades_menores??pol.reglas?.find(r=>r.tipo==='limite_transaccion')?.max?.unidades_menores;
    const weekly=pol.limite_semanal_unidades_menores??pol.reglas?.find(r=>r.tipo==='limite_semanal')?.max?.unidades_menores;
    els.main.innerHTML=`<p class="sub">${urban?'PAGOS Y SEGURIDAD':'PARA TUS COMPRAS EN LÍNEA'}</p><h2>Mi tarjeta</h2>
      <div class="virtual-card"><div class="row"><span class="brand">belo<span>kids</span></span><span>${frozen?'EN PAUSA':'VIRTUAL'}</span></div><p class="number">•••• &nbsp; •••• &nbsp; 2048</p><div class="row"><span>${S.escapeHtml(ws.hijo.nombre.toUpperCase())}</span><svg class="card-network" viewBox="0 0 44 28" aria-hidden="true"><circle cx="16" cy="14" r="10" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="28" cy="14" r="10" fill="none" stroke="currentColor" stroke-width="2"/></svg></div></div>
      ${frozen?'<div class="notice"><strong>Tu tarjeta está en pausa</strong><p>Las compras están bloqueadas. Un adulto de tu familia puede revisar la billetera antes de volver a activarla.</p></div>':`<div class="pombo-note"><img src="${S.getPomboAsset(ws.hijo.plantilla_edad,'base')}" alt="Pombo"><div><strong>POMBO TE CUENTA</strong><p>Tu tarjeta usa el dinero disponible, nunca lo que guardaste para tu meta. No compartas sus datos por chat.</p></div></div>`}
      <section class="card"><h3>Las reglas de tu tarjeta</h3><div class="detail-line"><span>Umbral por compra</span><strong>${threshold==null?'Según tus reglas':S.formatArs(threshold,ws.saldo.exponente)}</strong></div><div class="detail-line"><span>Tope de la semana</span><strong>${weekly==null?'Según tus reglas':S.formatArs(weekly,ws.saldo.exponente)}</strong></div><div class="detail-line"><span>Horario para comprar</span><strong>${preview?'7 a 22 h':'Lo configura tu familia'}</strong></div><p class="sub">Las reglas de tu familia definen qué compras necesitan permiso. Nunca podés gastar más de lo que tenés.</p></section><button id="card-help" class="secondary">Necesito ayuda con mi tarjeta</button><p class="sub">Tarjeta de demostración. No tiene datos utilizables.</p>`;
    document.getElementById('card-help').addEventListener('click',()=>openDetail('<h2 id="kids-detail-title">Pedile ayuda a tu familia</h2><p>Si ves un cobro que no reconocés, avisale a un adulto de confianza. No compartas claves, códigos ni datos de tu tarjeta por chat.</p><p>Solo un adulto autorizado puede revisar y quitar una pausa de la billetera.</p>'));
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
    const send = event.target.querySelector('button[type="submit"]');
    if(!ws||!msg||send.disabled) return;
    window.PomboPanel.userMessage(msg);
    const input=document.getElementById("pombo-msg");input.value="";input.style.height="auto";
    send.disabled=true;
    try {
      if(preview){window.PomboPanel.answer({mensaje_nino:ws.hijo.plantilla_edad==='6_9'?'¡Vamos de a poquito! Tu familia te ayuda a pedir y guardar.':'Te acompaño a revisar tus metas y tus pedidos. Esta vista es un ejemplo.'});return;}
      window.PomboPanel.thinking();
      const data=await S.apiFetch("/pombo/interpretar",{actorId:state.actorId,method:"POST",body:{billetera_id:ws.billetera_id,mensaje_nino:msg}});state.pomboInterpret=data;window.PomboPanel.answer(data);
    } catch { window.PomboPanel.answer({mensaje_nino:"No pude responder ahora. Podés volver a intentarlo."}); }
    finally { send.disabled=false; }
  });
  document.getElementById("pombo-msg").addEventListener("input",()=>window.PomboPanel.listening());

  els.btnRefresh.addEventListener("click", () => {
    state.pomboCache.clear();
    loadAll();
  });

  document.getElementById("kids-detail-close").addEventListener("click",()=>document.getElementById("kids-detail-dialog").close());
  window.BeloKidsDesign.syncNav();
  loadAll();
  setInterval(() => {
    if (!preview && !document.hidden) {
      loadAll({ silent: true });
    }
  }, 4000);
})();
