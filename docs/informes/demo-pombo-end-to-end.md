# Informe de demo: Pombo (IA) de punta a punta

Fecha: 2026-11-29
Entorno: backend local (`APP_ENV=local`), proveedor `POMBO_PROVIDER=gemini`.

## Objetivo

Verificar el sistema completo funcionando con el modelo real de Google AI Studio:
el niño escribe en lenguaje natural, Pombo interpreta y arma una propuesta, el
motor de reglas decide, y el flujo de aprobación del padre cierra el ciclo.

## Montaje

- Base de demo sembrada (`npm run demo:reset`): familia `fam_demo_01`, billetera
  `kid_santi` con $20.000 disponibles, $60.000 ahorrados en la meta bici y
  límite semanal de $100.000.
- Servidor levantado con `npm run start` cargando `backend/.env` (ignorado por
  git; la clave nunca va al repositorio).
- Autenticación de la demo por cabecera `x-actor-id`: `kid_santi` (hijo) y
  `usr_mama_demo` (tutora).

### Nota de configuración del modelo

El id de modelo se fija en `POMBO_MODEL`. Durante la demo:

| Modelo | Resultado |
|---|---|
| `gemini-2.0-flash` | 404, retirado por la API |
| `gemini-flash-latest` | 503, saturado ("high demand") de forma intermitente |
| **`gemini-flash-lite-latest`** | OK, ~1 s de latencia |

`POMBO_TIMEOUT_MS` quedó en 10.000 ms para la demo; el valor de producción
(2.500 ms) hace caer al respaldo determinista cuando el modelo tarda más.

## Resultados

Pombo interpreta el mensaje del niño y arma una propuesta estructurada; el
**motor de reglas es quien decide** (la sugerencia de Pombo solo se audita).

| Escenario | Pombo interpreta | Motor decide | Estado final |
|---|---|---|---|
| "un libro de 12.000" | `libros`, sugiere PEDIR_APROBACION | bajo umbral, saldo suficiente | **ejecutada** (disponible $8.000) |
| "cargar 5.000 en apuestas" | `apuestas`, sugiere BLOQUEAR | categoría prohibida | **bloqueada** |
| "zapatillas de 45.000" | `otros`, sugiere PEDIR_APROBACION | excede el saldo disponible | **bloqueada** |
| "suscripción de 3.000 a una app" | `juegos`, sugiere PEDIR_APROBACION | suscripción nueva + riesgo medio | **pendiente → aprobada por la tutora → ejecutada** (disponible $17.000) |

### Detalle del caso con aprobación

- Decisión inicial del motor: `PEDIR_APROBACION`, con motivos `suscripcion_nueva`
  y `riesgo_medio` (score 40: señales `comercio_nuevo` peso 30 y
  `cargo_recurrente_no_aprobado` peso 10).
- Explicación para el padre (plantilla): "Solicitud en App de juegos por 3.000
  ARS (suscripcion_nueva, riesgo_medio). Disponible tras aprobar: 17.000 ARS."
- La tutora aprueba; el motor **reevalúa** (`PERMITIR`) y la operación queda
  `ejecutada`. El disponible baja de $20.000 a $17.000, como anticipó la
  explicación.

## Observaciones

- La separación "Pombo sugiere, el motor decide" se ve en el caso de las
  zapatillas: Pombo sugirió pedir aprobación, pero el motor bloqueó por saldo
  insuficiente.
- El detector de riesgo suma señales deterministas y clasifica el nivel
  (bajo/medio/alto), coherente con lo validado en BK-10 y BK-37.
- El respaldo determinista (`POMBO_FORCE_MOCK=true` o fallo del proveedor)
  mantiene el sistema operativo sin red ni credenciales: entrega un
  `PomboOutput` válido de "no disponible" sin mover saldo.

## Cómo reproducir

```powershell
# 1. Sembrar la demo
npm run demo:reset

# 2. Configurar backend/.env (no se versiona)
#    POMBO_PROVIDER=gemini
#    POMBO_MODEL=gemini-flash-lite-latest
#    POMBO_FORCE_MOCK=false
#    POMBO_TIMEOUT_MS=10000
#    GEMINI_API_KEY=<tu clave de Google AI Studio>

# 3. Levantar el servidor
npm run start

# 4. Pedir a Pombo que interprete (como el niño)
#    POST http://127.0.0.1:3000/api/v1/pombo/interpretar
#    Header: x-actor-id: kid_santi
#    Body:   { "billetera_id": "kid_santi", "mensaje_nino": "Quiero un libro de 12000 pesos" }

# 5. Enviar la solicitud al motor
#    POST http://127.0.0.1:3000/api/v1/solicitudes  (x-actor-id: kid_santi)

# 6. Bandeja y decisión del tutor
#    GET  /api/v1/billeteras/kid_santi/bandeja-padre            (x-actor-id: usr_mama_demo)
#    POST /api/v1/aprobaciones/{aprobacionId}/decision          (x-actor-id: usr_mama_demo)
```

## Pendientes de seguridad

- Rotar/revocar la `GEMINI_API_KEY` usada en la demo (quedó fuera del repo, en
  `backend/.env`, pero conviene rotarla tras una sesión de prueba).
