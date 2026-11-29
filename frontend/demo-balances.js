// Panel del operador: se abre expresamente con ?belo_demo=1, fuera del celular.
(() => {
  if (new URLSearchParams(location.search).get("belo_demo") !== "1") return;
  const panel = document.createElement("aside");
  panel.className = "demo-balances";
  panel.setAttribute("aria-label", "Cuentas reales de la demo");
  panel.innerHTML = `<h2>Cuentas reales</h2><p>Solo consulta. Los pagos están desactivados.</p><div class="demo-account" data-account="origen"><h3>Origen · adulto de prueba</h3><p class="demo-belotag"></p><strong class="demo-amount">—</strong><p class="demo-account-state" role="status">Sin conectar</p><button type="button">Conectar origen</button><a hidden target="_blank" rel="noopener noreferrer">Continuar en Belo →</a></div><div class="demo-account" data-account="tienda"><h3>Tienda de prueba</h3><p class="demo-belotag"></p><strong class="demo-amount">—</strong><p class="demo-account-state" role="status">Sin conectar</p><button type="button">Conectar tienda</button><a hidden target="_blank" rel="noopener noreferrer">Continuar en Belo →</a></div><p class="demo-budget"></p><p class="demo-updated" role="status"></p><button type="button" class="demo-refresh">Actualizar saldos</button>`;
  document.querySelector(".layout").append(panel);
  document.querySelectorAll('.experience-switch a, .stage-options a, #connected-wallet').forEach(link => {
    const url = new URL(link.href); url.searchParams.set("belo_demo", "1"); link.href = url.href;
  });
  const status = panel.querySelector(".demo-updated");
  const refresh = panel.querySelector(".demo-refresh");
  let busy = false;
  function money(text) {
    const [integer, fraction = ""] = String(text).split(".");
    return `${BigInt(integer).toLocaleString("es-CO")}${fraction.replace(/0+$/, "") ? `,${fraction.replace(/0+$/, "")}` : ""}`;
  }
  async function api(path, method = "GET") {
    const response = await fetch(`/api/v1/demo/belo/${path}`, { method,
      headers: { "x-actor-id": localStorage.getItem("bk_padre_actor") || "usr_mama_demo", "x-belo-demo": "1", Accept: "application/json" } });
    if (!response.ok) throw new Error(response.status === 403 ? "El panel requiere la sesión del titular." : "No se pudo consultar la conexión.");
    return response.json();
  }
  async function update() {
    if (busy || document.hidden) return;
    busy = true;
    try {
      const data = await api("estado");
      panel.querySelectorAll(".demo-account button").forEach(button => { button.disabled = !data.enabled; });
      if (!data.enabled) { status.textContent = "La conexión real todavía no está configurada."; return; }
      panel.querySelector(".demo-budget").textContent = `Máximo por pago: ${money(data.max_payment)} COP. Presupuesto total: ${money(data.total_limit)} COP.`;
      const dates = [];
      for (const account of data.accounts) {
        const card = panel.querySelector(`[data-account="${account.id}"]`);
        if (!card) continue;
        card.querySelector(".demo-belotag").textContent = `Belotag esperado: @${account.belotag}`;
        const balance = account.balances.find(value => value.currency === "COLt" || value.currency === "COP");
        card.querySelector(".demo-amount").textContent = balance ? `${money(balance.amount)} COP` : "—";
        card.querySelector(".demo-account-state").textContent = account.error ? "Reconectá la cuenta para consultar." : !account.connected ? "Sin conectar" : !balance ? "Conectada. Sin saldo COP informado." : "Conectada para consulta. Verificá el titular autorizado.";
        if (account.connected) card.querySelector("a").hidden = true;
        if (account.updated) dates.push(account.updated);
      }
      status.textContent = dates.length ? `Última consulta: ${new Date(dates.sort()[0]).toLocaleTimeString("es-CO")}` : "Autorizá cada cuenta en Belo para consultar sus saldos.";
    } catch (error) {
      status.textContent = error.message;
      // No conservar un saldo antiguo aparentando que la conexión sigue vigente.
      panel.querySelectorAll(".demo-amount").forEach(amount => { amount.textContent = "—"; });
      panel.querySelectorAll(".demo-account-state").forEach(state => { state.textContent = "Consulta no disponible."; });
    } finally { busy = false; }
  }
  panel.querySelectorAll(".demo-account button").forEach(button => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      const card = button.closest(".demo-account"), link = card.querySelector("a");
      link.hidden = true;
      try {
        const data = await api(`cuentas/${card.dataset.account}/conectar`, "POST");
        if (data.estado === "requiere_autorizacion") {
          const url = new URL(data.url_autorizacion);
          if (url.protocol !== "https:" || url.username || url.password) throw new Error("Belo devolvió una dirección de autorización inválida.");
          link.href = url.href; link.hidden = false;
          card.querySelector(".demo-account-state").textContent = "Continuá en Belo y elegí la cuenta correspondiente.";
        } else await update();
      } catch (error) { card.querySelector(".demo-account-state").textContent = error.message; }
      finally { button.disabled = false; }
    });
  });
  refresh.addEventListener("click", update);
  void update();
  setInterval(update, 15_000);
})();
