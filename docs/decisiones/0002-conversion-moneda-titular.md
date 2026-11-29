# BK-8 · Conversión de moneda del titular con Belo real

**Estado:** aceptada. Decidida por el titular de la cuenta Belo de prueba, autor de este PR (cuenta de GitHub `SrGasho`), el 2026-11-28, durante la prueba real del MCP de Belo ("la gracia es que, de ser posible, pueda trabajar con los cambios de moneda que ofrece la aplicación"), con las condiciones de este documento. Amplía `0001-stack-backend.md` §8, que limitaba el puente real a saldo y transferencia por belotag. Para la conversión del titular reemplaza los puntos de la matriz de BK-8 que la excluían (C10, C21 y el límite de una sola transferencia de PB-8); para todo lo demás, la matriz sigue vigente. **Alcance:** solo la cuenta real del adulto, en la demo local. Con `BELO_REAL_ENABLED=false` la conversión, como todo Belo, sigue 100 % simulada, y el recorrido infantil no cambia.

## Contexto

El 2026-11-28 se observó una conversión real de 1 COLt a 0,000284 USDT (`USDT/COLt`, `BUY`) con el mismo ciclo que la transferencia: preview, confirm, aprobación en Belo por enlace y código por correo, y `success` al consultar `belo_get_transaction` (`evidencia-belo-mcp-2026-11-28.md` §§1 y 5). Es **una sola** operación: no prueba mínimos, comisión ni otros pares.

## Decisión

La conversión es una **operación directa del titular**, con las garantías de la transferencia del titular (`0001-stack-backend.md` §8; `04-contratos.md` §4) y estos controles concretos:

1. **Quién.** La inicia el titular autenticado. No nace de una `propuesta`, no pasa por motor, aprobación de propuesta, reserva ni guardia, no usa `solicitud_ejecucion` y no toca la billetera del niño. Pombo no puede invocarla (I1). El orquestador es el único llamador de `BeloMcpBridge`.
2. **Habilitación.** Exige `BELO_REAL_ENABLED=true` y `BELO_SWAP_ENABLED=true`. Con `BELO_SWAP_ENABLED` ausente o en `false`, la conversión no existe en el backend y la conexión OAuth no pide `swaps:execute`.
3. **Pares y tope por operación.** `BELO_ALLOWED_SWAPS` es una lista separada por comas de entradas `PAR:TIPO:TOPE`, por ejemplo `USDT/COLt:BUY:5000`:
   - `PAR` y `TIPO` se comparan exactamente, distinguiendo mayúsculas, contra `pairCode` y `type`.
   - El titular indica el monto en la **moneda cotizada** del par (la segunda: `COLt` en `USDT/COLt`), que es la `quoteCurrency` enviada a Belo.
   - `TOPE` es una cadena decimal en esa moneda. Se compara como entero (`bigint`) con los `decimals` de la moneda, nunca con `Number` ni `parseFloat` (D10).
   - Solo se admite `USDT/COLt:BUY`, el único par probado. Otro par se agrega después de un ensayo real con monto mínimo.
4. **Tope de cantidad.** Una conversión confirmada por titular y por día (`BELO_MAX_SWAPS_PER_DAY`, por defecto `1`). Una cotización no cuenta; un confirm enviado sí, aunque termine rechazado o incierto.
   - **Día:** el día calendario en la zona IANA de la familia, la misma que usa el motor de reglas para `horario_bloqueado` (`docs/reglas/motor-reglas-y-riesgo.md`).
   - **Contador:** se deriva de la tabla SQLite de conversiones del titular, contando las filas de ese titular cuyo confirm se envió en ese día. No hay contador aparte que pueda desincronizarse, y se cuenta dentro de la misma transacción que marca la fila como `confirmando`.
5. **Arranque.** Con `BELO_SWAP_ENABLED=true`, el backend **no arranca** si:
   - falta `BELO_ALLOWED_SWAPS`, o una entrada no tiene el formato, el tope no es positivo o el tipo no es `BUY` ni `SELL`;
   - `BELO_MAX_SWAPS_PER_DAY` no es un entero entre 1 y 5;
   - `BELO_SWAP_PRICE_TOLERANCE_BPS` no es un entero entre 0 y 1000 (de 0 % a 10 %). Si falta, vale `200`.

   Es la misma regla que `BELO_REAL_MISSING_MAX_TRANSFER` (`backend/src/config/env.ts`).
6. **Fallo cerrado.** Se rechaza sin llamar a Belo, con `operacion_invalida`, igual que la lista permitida de `04-contratos.md` §4, cuando:
   - el par o el tipo no están en la lista;
   - el monto supera el tope o el cupo diario está agotado;
   - el monto no es una cadena decimal válida;
   - hay otra conversión del titular incierta o en confirmación.

   Después de llamar a Belo:
   - una cotización que no repite par, tipo, monto y moneda pedidos se descarta y no se muestra;
   - un error desconocido tras el confirm queda `incierto` y se concilia;
   - un `approval_required` sin un enlace válido (`04-contratos.md` §4, manejo del enlace) queda `incierto`, y no se muestra ningún enlace.
7. **Primera aprobación (Belo Kids).** El orquestador guarda `id` como `referencia_proveedor` **antes** del confirm. Muestra al titular el par, los dos montos, el precio y el vencimiento (unos 60 s). El titular aprueba esa cotización exacta; si vence, se cotiza de nuevo.
8. **Segunda aprobación (Belo) y precio.** Según la descripción de `belo_confirm_swap` ("the person reviews the exact operation, with a fresh price"), Belo recotiza en el enlace. **No está observado:** en la única conversión, el recibo trajo el mismo precio que la cotización (`evidencia-belo-mcp-2026-11-28.md` §1).
   - **La protección real es la pantalla de Belo:** el titular aprueba ahí el precio que Belo le muestra, y esa es la aprobación vinculante del precio final. Antes del confirm, Belo Kids le avisa que debe leer el precio en esa pantalla antes de aprobar.
   - **La tolerancia solo avisa después de ejecutar:** al conciliar, el orquestador compara `receipt.conversion.price` con el precio aprobado en Belo Kids. Si la diferencia supera `BELO_SWAP_PRICE_TOLERANCE_BPS` (por defecto `200`, es decir 2 %), registra la diferencia en la auditoría y la muestra al titular como aviso.
   - No se puede deshacer: una conversión confirmada es irreversible.
9. **Estados y conciliación.** Los de `04-contratos.md` §4. Un resultado incierto se concilia por `transactionId` sin otra preview.
10. **Auditoría.** Registra la conversión como acción propia del titular, con par, tipo, montos, precio aprobado, precio final y diferencia. La forma exacta la fija el ticket de implementación, igual que en la transferencia.

## Fuera de alcance

Conversiones automáticas o recurrentes, conversiones desde la billetera del niño, retiro pix y envíos on-chain.

## Consecuencias

- `BeloMcpBridge` suma `cotizarConversionTitular` y `confirmarConversionTitular` (PR del puente real, BK-7). La conciliación reutiliza `belo_get_transaction`.
- Quedan para el ticket de implementación: las variables `BELO_SWAP_ENABLED`, `BELO_ALLOWED_SWAPS`, `BELO_MAX_SWAPS_PER_DAY` y `BELO_SWAP_PRICE_TOLERANCE_BPS` con su validación de arranque; la pasarela del orquestador con los controles 3 a 8; la auditoría, y pedir `swaps:execute` solo si la conversión está habilitada.
- La lista permitida de `04-contratos.md` §4 incluye la conversión del titular con estas condiciones.
