// Panel del operador: se abre expresamente con ?belo_demo=1, fuera del celular.
(() => {
  if (new URLSearchParams(location.search).get("belo_demo") !== "1") return;
  const panel = document.createElement("aside");
  panel.className = "demo-balances";
  panel.setAttribute("aria-label", "Cuentas reales de la demo");
  panel.innerHTML = `<h2>Cuentas reales</h2><p class="demo-mode">Solo consulta. Los pagos están desactivados.</p><div class="demo-account" data-account="origen"><h3>Origen · adulto de prueba</h3><p class="demo-belotag"></p><strong class="demo-amount">—</strong><p class="demo-account-state" role="status">Sin conectar</p><button type="button">Conectar origen</button><a hidden target="_blank" rel="noopener noreferrer">Continuar en Belo →</a></div><div class="demo-account" data-account="tienda"><h3>Tienda de prueba</h3><p class="demo-belotag"></p><strong class="demo-amount">—</strong><p class="demo-account-state" role="status">Sin conectar</p><button type="button">Conectar tienda</button><a hidden target="_blank" rel="noopener noreferrer">Continuar en Belo →</a></div><p class="demo-budget"></p><div class="demo-confirm" hidden><label><input type="checkbox" class="demo-confirm-check"> <span class="demo-confirm-label"></span></label><button type="button" class="demo-confirm-button" disabled>Confirmar cuentas</button></div><p class="demo-ready" role="status" hidden></p><p class="demo-updated" role="status"></p><button type="button" class="demo-refresh">Actualizar saldos</button>`;
  document.querySelector(".layout").append(panel);
  document.querySelectorAll('.experience-switch a, .stage-options a, #connected-wallet').forEach(link => {
    const url = new URL(link.href); url.searchParams.set("belo_demo", "1"); link.href = url.href;
  });
  const status = panel.querySelector(".demo-updated");
  const refresh = panel.querySelector(".demo-refresh");
  let inFlight = null, generation = 0;
  function money(text) {
    const [integer, fraction = ""] = String(text).split(".");
    return `${BigInt(integer).toLocaleString("es-CO")}${fraction.replace(/0+$/, "") ? `,${fraction.replace(/0+$/, "")}` : ""}`;
  }
  const cop = value => `${Number(value || 0).toLocaleString("es-CO", { maximumFractionDigits: 0 })} COP`;
  async function api(path, method = "GET", body) {
    const headers = { "x-actor-id": localStorage.getItem("bk_padre_actor") || "usr_mama_demo", "x-belo-demo": "1", Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`/api/v1/demo/belo/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) {
      let detail = "";
      try { detail = (await response.json())?.error; } catch { /* sin detalle */ }
      throw new Error(response.status === 403 ? "El panel requiere la sesión del titular." : typeof detail === "string" && detail ? detail : "No se pudo consultar la conexión.");
    }
    return response.json();
  }
  const confirmBox = panel.querySelector(".demo-confirm"), confirmCheck = panel.querySelector(".demo-confirm-check"), confirmButton = panel.querySelector(".demo-confirm-button"), readyText = panel.querySelector(".demo-ready");
  let latest = null;
  confirmCheck.addEventListener("change", () => { confirmButton.disabled = !confirmCheck.checked; });
  async function update(force = false) {
    if (document.hidden) return;
    if (inFlight) {
      if (!force) return inFlight;
      await inFlight;
      return update();
    }
    const turn = generation;
    inFlight = (async () => {
    try {
      const data = await api("estado");
      if (turn !== generation) return;
      panel.querySelectorAll(".demo-account button").forEach(button => { button.disabled = !data.enabled; });
      if (!data.enabled) { status.textContent = "La conexión real todavía no está configurada."; return; }
      latest = data;
      const execution = data.execution_enabled === true;
      panel.querySelector(".demo-mode").textContent = execution
        ? "Pago real de prueba habilitado en COP. Los saldos reales de estas cuentas son aparte del presupuesto de Kids y no se mezclan con él."
        : "Solo consulta. Los pagos están desactivados.";
      const budget = data.budget;
      panel.querySelector(".demo-budget").textContent = execution && budget
        ? `Máximo total por pago (incluye comisión): ${cop(data.max_payment)}. Presupuesto total: ${cop(budget.total)}. Comprometido (confirmación enviada, aún puede no estar acreditado): ${cop(budget.committed)}. Reservado (cotizado, sin confirmar): ${cop(budget.reserved)}. Disponible: ${cop(budget.available)}. El gasto efectivo se ve en el saldo real de la cuenta de origen.`
        : `Máximo total por pago (incluye comisión): ${money(data.max_payment)} COP. Presupuesto total: ${money(data.total_limit)} COP.`;
      const allConnected = data.accounts.every(account => account.connected);
      const confirmed = data.account_binding_confirmed === true;
      confirmBox.hidden = !(execution && allConnected && !confirmed);
      if (!confirmBox.hidden) {
        const origin = data.accounts.find(account => account.id === "origen")?.belotag, shop = data.accounts.find(account => account.id === "tienda")?.belotag;
        panel.querySelector(".demo-confirm-label").textContent = `Verifiqué que @${origin} (origen, adulto de prueba) y @${shop} (tienda de prueba) son las cuentas autorizadas para esta demo. Belo no verificó la identidad por nosotros.`;
      } else { confirmCheck.checked = false; confirmButton.disabled = true; }
      readyText.hidden = !execution;
      readyText.textContent = !execution ? "" : data.ready ? "Cuentas confirmadas por el titular. Listo para pedir pagos reales de prueba." : confirmed ? "Actualizá los saldos. Si alguna cuenta está desconectada, volvé a conectarla." : "Pagos reales todavía bloqueados: conectá ambas cuentas y confirmá que son las autorizadas.";
      const dates = [];
      for (const account of data.accounts) {
        const card = panel.querySelector(`[data-account="${account.id}"]`);
        if (!card) continue;
        card.querySelector(".demo-belotag").textContent = `Belotag esperado: @${account.belotag}`;
        const balance = account.balances.find(value => value.currency === "COLt" || value.currency === "COP");
        card.querySelector(".demo-amount").textContent = balance ? `${money(balance.amount)} COP` : "—";
        card.querySelector(".demo-account-state").textContent = (account.error ? "Reconectá la cuenta para consultar." : !account.connected ? "Sin conectar" : !balance ? "Conectada. Sin saldo COP informado." : "Conectada para consulta. Verificá el titular autorizado.") + (account.connected && account.identity_verified !== true ? " Identidad no verificada por el proveedor." : "");
        if (account.connected) card.querySelector("a").hidden = true;
        if (account.updated) dates.push(account.updated);
      }
      status.textContent = dates.length ? `Última consulta: ${new Date(dates.sort()[0]).toLocaleTimeString("es-CO")}` : "Autorizá cada cuenta en Belo para consultar sus saldos.";
    } catch (error) {
      if (turn !== generation) return;
      status.textContent = error.message;
      confirmBox.hidden = true; readyText.hidden = true; latest = null;
      // No conservar un saldo antiguo aparentando que la conexión sigue vigente.
      panel.querySelectorAll(".demo-amount").forEach(amount => { amount.textContent = "—"; });
      panel.querySelectorAll(".demo-account-state").forEach(state => { state.textContent = "Consulta no disponible."; });
    } finally { inFlight = null; }
    })();
    return inFlight;
  }
  panel.querySelectorAll(".demo-account button").forEach(button => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      const card = button.closest(".demo-account"), link = card.querySelector("a");
      link.hidden = true;
      try {
        generation++;
        const data = await api(`cuentas/${card.dataset.account}/conectar`, "POST");
        generation++;
        if (data.estado === "requiere_autorizacion") {
          const url = new URL(data.url_autorizacion);
          if (url.protocol !== "https:" || url.username || url.password) throw new Error("Belo devolvió una dirección de autorización inválida.");
          link.href = url.href; link.hidden = false;
          card.querySelector(".demo-account-state").textContent = "Continuá en Belo y elegí la cuenta correspondiente.";
        } else await update(true);
      } catch (error) { card.querySelector(".demo-account-state").textContent = error.message; }
      finally { button.disabled = false; }
    });
  });
  confirmButton.addEventListener("click", async () => {
    if (!confirmCheck.checked || !latest?.execution_enabled) return;
    const origin = latest.accounts.find(account => account.id === "origen")?.belotag, shop = latest.accounts.find(account => account.id === "tienda")?.belotag;
    confirmButton.disabled = true;
    try {
      generation++;
      await api("confirmar-cuentas", "POST", { origin, shop, identity_ack: true });
      generation++;
      status.textContent = "Cuentas confirmadas.";
      await update(true);
    } catch (error) { status.textContent = error.message; confirmButton.disabled = !confirmCheck.checked; }
  });
  refresh.addEventListener("click", () => { void update(); });
  void update();
  setInterval(update, 15_000);
})();
