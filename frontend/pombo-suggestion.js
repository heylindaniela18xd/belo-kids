// Tarjeta "Pombo entendió…" del chat Kids: convierte la sugerencia de Pombo en un
// pedido real SOLO si el niño lo confirma. Pombo sugiere; al enviarse, el pedido
// pasa por POST /solicitudes y las reglas de la familia deciden.
window.PomboSuggestion = (() => {
  const CATEGORIAS = { libros: "un libro", juegos: "un juego", comida: "algo para comer", transporte: "transporte",
    educacion: "algo para aprender", otros: "otra cosa" };

  function element(tag, className, html) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (html !== undefined) node.innerHTML = html;
    return node;
  }

  /** Qué entendió Pombo, en palabras del niño: comercio, contacto o categoría. */
  function describir(solicitud) {
    return solicitud.comercio?.nombre || solicitud.contraparte?.nombre || CATEGORIAS[solicitud.categoria] || "tu pedido";
  }

  /**
   * Por qué no se puede enviar la sugerencia tal como está (o null). El backend
   * ya marca el exceso del máximo de la demo real; aquí se vuelve a comprobar
   * con lo que la billetera informa, por si cambió.
   */
  function bloqueo(data, { wallet, realDemo, formatAmount }) {
    const solicitud = data.solicitud_sugerida;
    if (wallet?.saldo?.estado_billetera === "congelada") return "Tus compras están en pausa. Un adulto puede ayudarte.";
    if (realDemo) {
      const max = data.solicitud_sugerida_aviso?.max_payment ?? realDemo.max_payment;
      if (data.solicitud_sugerida_aviso?.codigo === "supera_maximo_demo" || solicitud.monto.unidades_menores > max) {
        return `Supera el máximo de ${formatAmount({ unidades_menores: max, exponente: 0, moneda: "COP" })} por pago. Pedile a Pombo algo más chico.`;
      }
      if (realDemo.budget && solicitud.monto.unidades_menores > realDemo.budget.available) return "No hay presupuesto de prueba disponible para ese importe.";
      if (!realDemo.ready) return "Todavía no está listo: un adulto debe conectar y confirmar las cuentas de prueba.";
    }
    return null;
  }

  /**
   * Agrega la tarjeta al contenedor del chat. `opts`: wallet, actorId, realDemo,
   * formatAmount(monto) y onSent(respuesta) para refrescar la vista. Devuelve la
   * tarjeta, o null si la respuesta de Pombo no trae una sugerencia usable.
   */
  // Solo la última sugerencia se puede enviar: una tarjeta vieja del historial no debe
  // crear un segundo pedido con otra clave.
  let retirarAnterior = null;

  function render(container, data, opts) {
    const S = window.BeloKidsShared;
    const solicitud = data?.solicitud_sugerida;
    if (!solicitud || !container) return null;
    retirarAnterior?.();
    const card = element("section", "pombo-proposal");
    card.setAttribute("aria-label", "Pedido que entendió Pombo");
    const resumen = `${S.escapeHtml(describir(solicitud))} por ${S.escapeHtml(opts.formatAmount(solicitud.monto))}`;
    card.append(element("p", "pombo-proposal-title", `<strong>Pombo entendió:</strong> ${resumen}`));
    if (solicitud.contexto?.solicitud_nino) card.append(element("p", "sub", S.escapeHtml(solicitud.contexto.solicitud_nino)));
    card.append(element("p", "sub", opts.realDemo
      ? "Es un pago real de prueba en COP a la tienda de prueba. Un adulto lo revisa antes de pagar."
      : "Las reglas de tu familia deciden. Si hace falta permiso, un adulto lo revisa."));
    const motivo = bloqueo(data, opts);
    if (motivo) card.append(element("p", "notice", S.escapeHtml(motivo)));
    const status = element("p", "pombo-proposal-status");
    status.setAttribute("role", "status");
    const actions = element("div", "pombo-proposal-actions");
    const send = element("button", "primary", "Enviar este pedido");
    send.type = "button";
    send.disabled = Boolean(motivo);
    const cancel = element("button", "text-btn", "No, así no");
    cancel.type = "button";
    actions.append(send, cancel);
    card.append(actions, status);

    // Una clave por tarjeta: reintentar el mismo pedido no lo duplica.
    const key = S.newIdempotencyKey("pombo");
    let sending = false, live = true;
    send.addEventListener("click", async () => {
      if (sending || send.disabled) return;
      // La billetera o la demo pudieron cambiar desde que se mostró la tarjeta.
      const ahora = bloqueo(data, { ...opts, ...(opts.current?.() ?? {}) });
      if (ahora) { status.innerHTML = S.escapeHtml(ahora); send.disabled = true; return; }
      sending = true; send.disabled = true; cancel.disabled = true;
      send.innerHTML = "Enviando…"; status.innerHTML = "";
      try {
        const res = await S.apiFetch("/solicitudes", { actorId: opts.actorId, method: "POST", idempotencyKey: key, body: solicitud });
        const result = S.describeProposalState(res.estado, "kids");
        live = false; actions.remove();
        status.innerHTML = `<strong>${S.escapeHtml(result.label)}</strong> ${S.escapeHtml(result.detail)}`;
        card.dataset.estado = res.estado || "";
        const view = element("button", "secondary", "Ver mi pedido");
        view.type = "button";
        view.addEventListener("click", () => opts.onView?.());
        card.append(view);
        retirarAnterior = null;
        // El pedido ya existe: un fallo al refrescar la vista no es un fallo del envío.
        Promise.resolve().then(() => opts.onSent?.(res)).catch(() => {});
      } catch (error) {
        status.innerHTML = S.escapeHtml(error?.message || "No pude enviar el pedido. Probá de nuevo.");
        send.innerHTML = "Enviar este pedido"; send.disabled = false; cancel.disabled = false;
      } finally { sending = false; }
    });
    cancel.addEventListener("click", () => {
      if (sending) return;
      live = false; actions.remove();
      status.innerHTML = "Listo, no envié nada. Contale de nuevo a Pombo qué querés pedir.";
    });
    retirarAnterior = () => {
      if (sending || !live) return;
      live = false; actions.remove();
      status.innerHTML = "Pombo armó una sugerencia nueva más abajo.";
    };
    container.append(card);
    container.scrollTop = container.scrollHeight;
    return card;
  }

  return { render, describir };
})();
