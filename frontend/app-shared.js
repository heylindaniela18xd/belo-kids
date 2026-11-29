// Shared API client, formatters, BK-8 status copy, and BK-21 Pombo asset resolver.
window.BeloKidsShared = (() => {
  const API_BASE = "/api/v1";

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatArs(minorUnits, exponent = 2) {
    const val = Number(minorUnits || 0) / 10 ** exponent;
    const isInt = Number.isInteger(val);
    const formatted = new Intl.NumberFormat("es-AR", {
      minimumFractionDigits: isInt ? 0 : exponent,
      maximumFractionDigits: exponent,
    }).format(val);
    return `$${formatted}`;
  }

  function formatHormiguitas(minorUnits, exponent = 2) {
    const ars = Number(minorUnits || 0) / 10 ** exponent;
    const hormigas = ars / 1000;
    const label = Number.isInteger(hormigas) ? String(hormigas) : hormigas.toFixed(1);
    return `${label} hormiguitas 🐜`;
  }

  function formatDateTime(iso) {
    if (!iso) return "—";
    try {
      return new Intl.DateTimeFormat("es-AR", {
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(iso));
    } catch {
      return iso;
    }
  }

  function newIdempotencyKey(prefix) {
    const cleanPrefix = String(prefix || "req").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 12);
    const rand =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID().replace(/-/g, "").slice(0, 20)
        : String(Date.now()) + Math.random().toString(16).slice(2, 12);
    return `${cleanPrefix}_${rand}`;
  }

  async function apiFetch(path, { actorId, method = "GET", body, idempotencyKey } = {}) {
    if (window.BeloKidsStagePreview && method !== "GET") {
      throw new Error("Esta vista de ejemplo no envía operaciones. Salí del ejemplo para usar la billetera de tu sesión.");
    }
    const headers = { Accept: "application/json" };
    if (actorId) headers["x-actor-id"] = actorId;
    if(path.startsWith("/demo/belo/"))headers["x-belo-demo"]="1";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const contentType = response.headers.get("content-type") || "";
    const payload = contentType.includes("application/json")
      ? await response.json()
      : await response.text();

    if (!response.ok) {
      const errObj = payload && payload.error ? payload.error : null;
      const err = new Error(errObj ? errObj.mensaje : `Error HTTP ${response.status}`);
      err.status = response.status;
      err.codigo = errObj ? errObj.codigo : "error_http";
      throw err;
    }
    return payload;
  }

  async function downloadWithActor(path, actorId, filename) {
    const response = await fetch(`${API_BASE}${path}`, {
      headers: { "x-actor-id": actorId },
    });
    if (!response.ok) {
      let msg = `Error HTTP ${response.status}`;
      try {
        const json = await response.json();
        if (json?.error?.mensaje) msg = json.error.mensaje;
      } catch {
        // ignore
      }
      const err = new Error(msg);
      err.status = response.status;
      throw err;
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /**
   * Mapeo de recursos oficiales de Pombo BK-21 por plantilla de edad y estado.
   */
  function getPomboAsset(plantillaEdad, mood = "base") {
    const folder =
      plantillaEdad === "6_9"
        ? "bebe"
        : plantillaEdad === "14_17"
          ? "adolescente"
          : "nino";

    let fileMood = mood;
    if (folder === "bebe" && mood === "feliz") fileMood = "celebrando";
    if (folder !== "bebe" && mood === "celebrando") fileMood = "feliz";
    const allowed = new Set([
      "base",
      "feliz",
      "celebrando",
      "protegiendo",
      "husmeando",
      "triste",
      "saludando",
      "durmiendo",
    ]);
    if (!allowed.has(fileMood)) fileMood = "base";
    return `/app/assets/pombo/${folder}/pombo-${folder}-${fileMood}.png`;
  }

  /**
   * Etiquetas y clases de estado alineadas con contracts/v1 (EstadoPropuesta), BK-8 y BK-13.
   */
  function describeProposalState(estado, role = "padre", extra = {}) {
    const exp = extra.expiraEn ? ` (vence ${formatDateTime(extra.expiraEn)})` : "";
    const motivoRechazo = extra.motivoRechazo || null;

    if (estado === "fallida" && motivoRechazo === "aprobacion_proveedor_rechazada") {
      return {
        label: "Aprobación rechazada en Belo",
        pillClass: "danger",
        mood: "triste",
        detail: "Aprobación rechazada en Belo, sin débito.",
      };
    }
    if (estado === "fallida" && motivoRechazo === "aprobacion_proveedor_vencida") {
      return {
        label: "Aprobación vencida en Belo",
        pillClass: "danger",
        mood: "triste",
        detail: "Aprobación vencida en Belo (15 min), sin débito.",
      };
    }

    switch (estado) {
      case "ejecutada":
        return {
          label: "Confirmada (success)",
          pillClass: "ok",
          mood: "feliz",
          detail: "Operación confirmada con débito registrado.",
        };
      case "pendiente_aprobacion":
        return {
          label: "Pendiente en Belo Kids",
          pillClass: "warn",
          mood: "husmeando",
          detail:
            role === "padre"
              ? `Esperando tu decisión en Belo Kids${exp}.`
              : `Esperando la decisión en Belo Kids${exp}. Sin cobro todavía.`,
        };
      case "aprobada":
      case "reservada":
      case "ejecutando":
        return {
          label: "Procesando en Belo Kids",
          pillClass: "warn",
          mood: "husmeando",
          detail: "Aprobada en Belo Kids; esperando confirmación final.",
        };
      case "pendiente_proveedor":
        return {
          label: "Falta tu aprobación en Belo",
          pillClass: "warn",
          mood: "husmeando",
          detail:
            role === "padre"
              ? `Belo Kids ya decidió; falta tu aprobación en Belo${exp}.`
              : `Aprobado en Belo Kids; esperando confirmación final en Belo${exp}.`,
        };
      case "incierta":
      case "requiere_revision":
        return {
          label: estado === "incierta" ? "Resultado incierto (conciliar)" : "Requiere revisión manual",
          pillClass: "warn",
          mood: "protegiendo",
          detail: "Aún no hay confirmación final (solo success confirma movimiento de dinero).",
        };
      case "rechazada":
        return {
          label: "Rechazada en Belo Kids",
          pillClass: "danger",
          mood: "triste",
          detail: "Sin débito. Podés conversar y hacer otro pedido.",
        };
      case "expirada":
        return {
          label: "Vencida en Belo Kids",
          pillClass: "danger",
          mood: "triste",
          detail: "Venció el plazo de aprobación en Belo Kids. Sin débito.",
        };
      case "cancelada":
        return {
          label: "Cancelada (billetera congelada)",
          pillClass: "danger",
          mood: "protegiendo",
          detail: "Cancelada por seguridad al congelar la billetera, sin débito.",
        };
      case "fallida":
        return {
          label: "Rechazada por el proveedor",
          pillClass: "danger",
          mood: "triste",
          detail: "La operación no se completó y no hubo débito.",
        };
      case "bloqueada":
        return {
          label: "Bloqueada por seguridad",
          pillClass: "danger",
          mood: "protegiendo",
          detail: "Protegimos la billetera y no se realizó ningún cobro.",
        };
      default:
        return {
          label: estado || "En proceso",
          pillClass: "",
          mood: "base",
          detail: "",
        };
    }
  }

  function formatMotivos(motivos) {
    if (!Array.isArray(motivos) || motivos.length === 0) return "Sin motivos registrados";
    const labels = {
      umbral_aprobacion_superado: "Supera umbral de aprobación",
      limite_transaccion_excedido: "Supera límite por operación",
      limite_periodo_excedido: "Supera límite de período",
      categoria_prohibida: "Categoría prohibida",
      categoria_no_permitida: "Categoría requiere permiso",
      divisas_cripto_menor_16: "Divisas/cripto bloqueado para menores de 16",
      saldo_insuficiente: "Saldo insuficiente",
      billetera_congelada: "Billetera congelada",
      horario_bloqueado: "Horario nocturno bloqueado",
      comercio_bloqueado: "Comercio bloqueado",
      p2p_contacto_no_aprobado: "Contacto P2P fuera de agenda",
      suscripcion_nueva: "Suscripción nueva requiere permiso",
      aprobacion_obligatoria_por_edad: "Requiere permiso por etapa de edad",
      riesgo_medio: "Riesgo medio (requiere permiso)",
      riesgo_alto: "Señal de fraude / riesgo alto",
      tipo_no_soportado: "Operación no soportada",
      error_interno: "Error interno de evaluación",
      cumple_reglas: "Dentro de las reglas",
    };
    return motivos
      .map((m) => {
        const code = typeof m === "string" ? m : m.codigo;
        return labels[code] || code;
      })
      .join(" · ");
  }

  // Refresco de datos: no reinicia las animaciones ni la posición de lectura.
  function refreshView(main, render) {
    const top = main.scrollTop, left = main.scrollLeft;
    const pageX = window.scrollX, pageY = window.scrollY;
    const focusedId = main.contains(document.activeElement) ? document.activeElement.id : null;
    render();
    for (const child of main.children) child.style.animation = "none";
    main.scrollTop = top; main.scrollLeft = left;
    if (focusedId) document.getElementById(focusedId)?.focus({ preventScroll: true });
    window.scrollTo({ left: pageX, top: pageY, behavior: "instant" });
  }

  return {
    escapeHtml,
    refreshView,
    formatArs,
    formatHormiguitas,
    formatDateTime,
    newIdempotencyKey,
    apiFetch,
    downloadWithActor,
    getPomboAsset,
    describeProposalState,
    formatMotivos,
  };
})();
