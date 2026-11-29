# Pombo conectado al backend (BK-37)

Cómo el backend usa al agente Pombo: qué puede leer, cómo su propuesta llega al
motor y cómo explica una decisión. Resume lo que implementan `backend/src/pombo/`
(runtime, de BK-36) y `backend/src/orchestrator/pombo-*` (las pasarelas, de BK-37).
No expone el chat ni datos personales.

## Configuración del proveedor (verificación de BK-36)

El proveedor y su comportamiento se eligen por variables de entorno, leídas y
validadas en `backend/src/config/env.ts` (ver `backend/.env.example`):

| Variable | Qué controla | Por defecto |
|---|---|---|
| `POMBO_PROVIDER` | `gemini` (principal) o `mock` (respaldo determinista) | `mock` |
| `POMBO_MODEL` | Id de modelo de AI Studio; obligatorio con `gemini` y `POMBO_FORCE_MOCK=false` | vacío |
| `POMBO_TIMEOUT_MS` | Tiempo máximo de espera del modelo | `2500` |
| `POMBO_FORCE_MOCK` | Fuerza el respaldo; las pruebas y la CI corren así, sin red ni credenciales | `true` |
| `GEMINI_API_KEY` | Secreto, solo en el entorno; nunca en el repo, los logs ni los prompts | — |

**Estrategia de respaldo.** El runtime (`pombo/runtime.ts`) intenta Gemini y cae
al `MockFallbackAdapter` ante cuota, tiempo de espera, red, 5xx/4xx, entrada
inválida o salida inválida. El respaldo es determinista y devuelve la misma forma
`PomboOutput`. Una salida inválida no produce propuesta para el motor.

**Qué se registra para depurar.** El resultado del turno (`PomboTurnResult`)
reporta `origen` (`gemini` o `mock`), `motivoRespaldo` y `causaProveedor`
(un código, p. ej. `POMBO_PROVIDER_TIEMPO_DE_ESPERA`, `POMBO_INPUT_INVALID`). No
se registra el texto del chat ni datos del niño.

## Lecturas permitidas (puerto de lectura)

`orchestrator/pombo-read-port.ts` define `PomboReadPort`: un punto de acceso
tipado, limitado y reemplazable. La implementación local se respalda en
`LedgerService.obtenerContextoLecturaPombo`, que aplica el control de acceso por
sesión y billetera. Un adaptador MCP futuro implementa la misma interfaz.

- Lecturas: saldo (disponible, ahorrado, reservado), últimos movimientos
  (tope duro de 10), reglas vigentes resumidas, metas activas.
- El backend fija la identidad (`ActorSession`) y la billetera; el modelo nunca
  las elige. Cada lectura queda acotada a una billetera autorizada.
- No expone KYC, secretos, chats, otras familias, auditoría completa ni señales
  privadas de riesgo. No hay ningún método de escritura.

## Propuesta hacia el motor

`orchestrator/pombo-proposal-gateway.ts` (`PomboProposalGateway`):

- `PEDIR_DATOS`, `INFORMATIVA`, `RECHAZAR_FUERA_DE_ALCANCE` o una propuesta
  `null` no crean operación.
- El monto (unidades mayores) se convierte exactamente a unidades menores con el
  exponente de la billetera; un monto ambiguo o inválido falla cerrado.
- El backend completa `propuesta_id`, `idempotency_key`, `origen`,
  `solicitada_por`, `creada_en` e idempotencia. El modelo no fija actor ni billetera.
- Toda propuesta pasa por `evaluateProposalDecision` (motor de reglas), aunque
  Pombo sugiera `PERMITIR`. `decision_sugerida` solo se audita.

## Explicación de resultados

`orchestrator/pombo-explanation-gateway.ts` (`PomboExplanationGateway`):

- Parte de una decisión que el motor ya tomó; arma el contexto de explicación y
  pide a Pombo el texto para el niño y, si corresponde, el tutor.
- Pombo copia solo cifras del backend, preformateadas en `textos`
  (`monto` en la voz de la etapa, `monto_padre` siempre en pesos).
- Nunca invoca motor, aprobación, ejecución ni tarjetas.
- Una falla, un tiempo de espera o una salida inválida usa el respaldo y no
  bloquea la transición de negocio, que ya está decidida.

## Interfaz del corredor de evaluación (confirmación de A1–A8, BK-33)

El plan `evals/pombo/plan-evaluacion-pombo.md` §5.2 asumía una interfaz (A1–A8).
Al cerrar BK-37 queda confirmada o corregida así:

| Id | Supuesto | Estado tras BK-37 |
|---|---|---|
| A1 | El agente se llama como función: entrada + plazo → texto JSON crudo, latencia, error y herramientas llamadas | **Corregido.** `PomboRuntime.procesarTurno(contexto)` devuelve `PomboTurnResult` con `salida` (PomboOutput ya validada), `origen` y `causaProveedor`. No devuelve texto crudo ni latencia ni lista de herramientas: el runtime no usa herramientas (las lecturas las hace el backend por el puerto, fuera del modelo). El corredor de BK-33 debe adaptarse a esta forma o envolver el runtime para medir latencia. |
| A2 | Proveedor por `POMBO_PROVIDER`, `POMBO_MODEL`, `POMBO_TIMEOUT_MS`, `POMBO_FORCE_MOCK` | **Confirmado.** Igual que la tabla de arriba. |
| A3 | Se puede inyectar un registro de herramientas de prueba (backend espía) | **Corregido.** No hay registro de herramientas que inyectar: Pombo no invoca herramientas. La garantía "no escribe" se cumple por construcción (el puerto de lectura no tiene métodos de escritura; las pasarelas tampoco). Un backend espía no es necesario. |
| A4 | Lecturas `account.balances`, `account.activity`, `account.yields`, `exchange.fx`; escrituras `transaction.approve`, `card.manage` prohibidas | **Corregido.** Las lecturas permitidas son las cuatro de `PomboReadPort` (saldo, movimientos, reglas, metas), que el backend ejecuta con la sesión del usuario. No existe `transaction.approve` ni `card.manage` accesible a Pombo. `exchange.fx`/`account.yields` no están expuestas hoy. |
| A5 | El servicio completo (plazo, validación, reintento, guardia, respaldo) existe | **Confirmado parcialmente.** El runtime aplica plazo, validación de entrada y salida, guardia de contenido vía esquema y respaldo. No hay reintento automático (una pasada y respaldo); si BK-33 necesita el reintento, se agrega en el runtime. |
| A6 | La salida del respaldo tiene forma `PomboOutput` | **Confirmado.** El `MockFallbackAdapter` produce `PomboOutput` validado. |
| A7 | La explicación también devuelve `PomboOutput` | **Confirmado.** `PomboExplanationGateway` devuelve `PomboTurnResult` con `salida` `PomboOutput`. |
| A8 | `textos.monto` y `textos.monto_padre` existen o se derivan | **Confirmado.** La pasarela de explicación los formatea (`monto` por etapa, `monto_padre` en pesos). |

Resumen del cambio de forma respecto a A1–A4: Pombo **no tiene herramientas**; las
lecturas las hace el backend y se le entregan en el contexto. Por eso desaparecen
el registro de herramientas (A3) y la lista de herramientas llamadas (A1), y la
prohibición de escritura (A4) se cumple porque no existe ninguna herramienta de
escritura que el modelo pueda invocar.
