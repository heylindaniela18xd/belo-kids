# BK-8 · Conversión de moneda del titular con Belo real

**Estado:** propuesta de decisión, 2026-11-28. Amplía `0001-stack-backend.md` §8, que limitaba el puente real a saldo y transferencia por belotag. **Alcance:** solo la cuenta real del adulto en la demo local. No cambia el recorrido infantil simulado.

## Contexto

El producto quiere mostrar las conversiones de moneda que ofrece Belo. La prueba real del 2026-11-28 con el MCP de Belo convirtió 1 COLt a 0,000284 USDT (`USDT/COLt`, `BUY`) con el mismo ciclo que la transferencia: preview, aprobación del titular, confirm, aprobación en Belo por enlace y código por correo, y `success` al consultar `belo_get_transaction`. No hubo comisión visible (`fee: null`) ni mínimo aparente. [Fuente: `.ai/spikes/belo-mcp-estudio.md` §§11 a 13, artefacto local fuera del repo.]

## Decisión

La conversión es una **operación directa del titular**, con las mismas garantías que la transferencia del titular (`0001-stack-backend.md` §8; `04-contratos.md` §4):

1. La inicia el titular autenticado. No nace de una `propuesta`, no pasa por motor, aprobación de propuesta, reserva ni guardia, no usa `solicitud_ejecucion` y no toca la billetera del niño. Pombo no puede invocarla.
2. El orquestador es el único llamador de `BeloMcpBridge`. Antes de cotizar valida la sesión, el par contra una lista permitida (`BELO_ALLOWED_SWAP_PAIRS`, por ejemplo `USDT/COLt,USDT/ARGt`), el sentido (`BUY` o `SELL`) y un tope por operación (`BELO_MAX_SWAP_MINOR_UNITS`, en unidades menores de la moneda del monto).
3. `belo_preview_swap` devuelve `id`, `price`, `baseAmount`, `quoteAmount` y `expiresAt`, a unos 60 s. El orquestador guarda `id` como `referencia_proveedor` **antes** del confirm y muestra al titular el par, los dos montos, el precio y el vencimiento.
4. **Primera aprobación:** el titular aprueba esa cotización exacta en Belo Kids dentro del plazo; si no, se cotiza de nuevo. **Segunda aprobación:** `belo_confirm_swap` pide la aprobación en Belo (`awaiting_approval` en la app o `approval_required` con enlace). Belo recotiza en el enlace, así que el resultado final se informa tal como lo devuelve `belo_get_transaction`, con `receipt.conversion`.
5. La conciliación, los estados y el tratamiento de incertidumbre son los de `04-contratos.md` §4. Un resultado incierto se concilia por `transactionId` sin otra preview.
6. La auditoría registra la conversión como acción propia del titular. Su forma la fija el ticket de implementación, igual que en la transferencia.

## Fuera de alcance

Conversiones automáticas o recurrentes, conversiones desde la billetera del niño, retiro pix y envíos on-chain.

## Consecuencias

- `BeloMcpBridge` suma `cotizarConversionTitular`, `confirmarConversionTitular` y reutiliza `conciliarTransferenciaTitular`, que en rigor consulta cualquier transacción por id.
- La conexión OAuth del backend pide también el permiso "Operar → convertir" (`swaps:execute`).
- La lista permitida de `04-contratos.md` §4 incluye la conversión del titular.
