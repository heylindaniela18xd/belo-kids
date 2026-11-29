# Evidencia · Prueba real del MCP de Belo (2026-11-28)

Registro de lo observado al usar el MCP real de Belo (`https://b2b.belo.app/mcp`) desde Claude Code, con la cuenta personal del titular. El titular conectó el MCP y aprobó explícitamente cada operación. **Datos enmascarados:** ids recortados a 8 caracteres; no se incluyen saldos, nombres, direcciones de depósito ni el belotag de destino, que pertenece a un integrante del equipo y es el valor de `BELO_ALLOWED_BELOTAGS` en el ensayo.

Alcance: **dos operaciones de 1 COLt**. Todo lo que sigue es observación de esas dos operaciones, no una garantía de Belo. Cuando algo viene solo de la descripción de una herramienta (texto publicado por el servidor MCP), se indica.

## 1. Operaciones

| # | Operación | Preview | Confirm | Aprobación en Belo | Resultado |
|---|---|---|---|---|---|
| 1 | Transferencia `1` COLt por `BELOTAG` | `belo_preview_transfer` → `id fb914af5…`, `status: "pending"`, `amount: "1.000000000000000000"`, `fee: "0"`, `exchangeRate: null`, `debits: [{COLt, "1"}]`, `expiresAt` unos 60 s después | `belo_confirm_transfer` → error `approval_required` con enlace | El titular abrió el enlace, pidió el código por correo y confirmó | `belo_get_transaction` → `status: "success"`, `approval: null`, `receipt.fee: "0"` |
| 2 | Conversión `USDT/COLt`, `BUY`, `quoteAmount: "1"` COLt | `belo_preview_swap` → `id 9f40c480…`, `price: "3519.535595105672969800"`, `baseAmount: "0.000284"`, `quoteAmount: "1"`, `expiresAt` unos 60 s después | `belo_confirm_swap` → error `approval_required` con enlace | Igual que la operación 1, con su propio código | `belo_get_transaction` → `status: "success"`, `approval: null`, `receipt.fee: null`, `receipt.conversion` con el mismo precio y montos |

## 2. Respuesta del confirm que pide aprobación por enlace

Llega como resultado de herramienta con `isError` y este texto (id de consentimiento recortado):

```
The transfer needs the person's confirmation in belo before it runs. Nothing has been executed.
Give the person this link ... Do not open it yourself:
https://bifrost.belo.app/oauth/consent/transactions/5b76b5b9-…
The link expires at 2026-11-29T00:07:32.756Z.
Right after showing it, call belo_confirm_transfer again with the same transactionId (…) and waitForApproval: true ...
code: approval_required
```

- El vencimiento **viene en el texto** y fue unos 15 minutos después de la llamada al confirm.
- El id de la URL de consentimiento (`5b76b5b9…`) **no** es el `transactionId` (`fb914af5…`).
- Mientras la persona no decide, llamar al confirm con `waitForApproval: true` devuelve otro error `approval_required` ("Still waiting…"). Cuando aprueba, devuelve `{"id":…, "status":"pending"}`, y `belo_get_transaction` informa `success` segundos después.
- **No se observó** qué devuelve `belo_get_transaction` mientras el enlace está pendiente: no se consultó en ese intervalo.

## 3. Lo que no se observó (solo descripción de herramienta)

- **Canal (a), notificación en la app de Belo.** La descripción de `belo_confirm_transfer` y `belo_confirm_swap` dice: "On their own account it answers `awaiting_approval` with `approvalExpiresAt`: they approve or reject it in the belo app, where they get a notification. Otherwise it answers with a belo link…". En las dos operaciones Belo usó el enlace.
- **Qué significa `approval: null`.** Se observó `null` después de aprobar por enlace. Que ese campo describa solo el canal (a) es una inferencia.
- **Mínimos y comisión de la conversión.** Una sola conversión de 1 COLt no muestra si hay mínimo ni cómo se cobra la comisión (`fee: null`).

## 4. Errores observados

Formato: `belo call failed: <mensaje>` / `hint: …` / `code: <código>`.

| Llamada | `code` | Mensaje |
|---|---|---|
| `belo_preview_transfer` sin saldo | `insufficient_funds` | "Insufficient balance for this operation" |
| `belo_preview_transfer` a un belotag inexistente | `invalid_address` | "The destination address is invalid for this rail" (se valida antes que el saldo) |
| `belo_get_transaction` con un UUID inexistente | `not_found` | "Transaction not found" |
| `belo_get_deposit_addresses` (primer intento) | `upstream_unavailable` | "belo failed to answer." (transitorio; el segundo intento respondió) |

Después de las dos cotizaciones fallidas, `belo_list_transactions` seguía vacío: una cotización fallida no deja rastro.

## 4b. Consulta de una cotización sin confirmar

Una primera cotización de transferencia de `1` COLt (`id 1a70fab3…`) no se confirmó. `belo_get_transaction` sobre ese id, antes de que venciera, devolvió `type: "transfer"`, `status: "pending"`, `approval: null`, y un `receipt` con el destinatario, `debits [{COLt, "1"}]` y `fee: "0"`. O sea: una cotización sin confirmar se lee `pending` también en `belo_get_transaction`, no solo en el preview. No se volvió a consultar después del vencimiento.

## 5. Forma de las herramientas de conversión (esquema publicado por el servidor)

- `belo_preview_swap`. Entrada: `pairCode` (`^[^/]+\/[^/]+$`, por ejemplo `USDT/ARGt`), `type` (`BUY` o `SELL`, relativo a la moneda base del par), `quoteAmount` (`^\d+(\.\d+)?$`) y `quoteCurrency`. Salida: `id`, `price`, los dos montos y `expiresAt`. Requiere `swaps:execute`.
- `belo_confirm_swap`. Entrada: `transactionId` (UUID) y `waitForApproval?`. Mismo ciclo de aprobación que `belo_confirm_transfer`. Requiere `swaps:execute`.
