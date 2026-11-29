# ADR 0003: demo local P2P desde la vista Niño

Estado: autorizado por el usuario de BK-43 el 2026-11-29 mediante «Sí, integrar
el pago real con el flujo Niño». Implementación local pendiente de activación,
OAuth y verificación de una cotización real. No autoriza publicación del PR.

## Alcance

Amplía para esta demo local la separación establecida en ADR 0001 entre el
recorrido infantil y las operaciones reales. Una cuenta **adulta de prueba**
representa al niño y otra a una tienda, ambas autorizadas por sus titulares.
El motor decide y el adulto aprueba. Pombo explica, sin facultades financieras.
ADR 0002 sobre conversiones directas del titular no cambia: esta pasarela no
convierte monedas. No modifica los contratos JSON de pagos ni añade un tipo de
operación; usa la solicitud P2P existente en COP con exponente cero.

## Decisión

La activación exige una bandera propia apagada por defecto, localhost, base
externa persistente y privada, un solo proceso y PIN privado del titular. El
origen pide OAuth de operación separado del permiso de consulta de la tienda.
Cada solicitud pasa por reglas, aprobación parental y reserva del principal.
La cotización detiene la ejecución hasta una segunda aceptación explícita del
titular con PIN, referencia y hash exactos. Se revalidan política vigente,
congelamiento, reserva y los vencimientos. Nunca se renueva una aprobación
caducada implícitamente: se libera lo no enviado y se pide otra solicitud.

La pasarela aplica el máximo por pago y el presupuesto de toda la demo a la
suma de principal y comisión. Solo admite un débito COP por esa suma y tipo de
cambio nulo o exactamente unitario, siempre con un solo débito en la misma
moneda COP por principal más comisión. Se conserva la respuesta original de la cotización. Se reclama de
forma persistente el confirm antes de enviarlo y jamás se reenvía, ni tras un
reinicio o `not_found`. Los rechazos posteriores al envío también consumen
capacidad para evitar recuperaciones ambiguas del presupuesto.

El ledger de Kids mantiene el principal y audita comisiones; la capacidad global
controla el gasto real completo. Se presentan por separado capacidad, asignación
Kids y saldos bancarios. Un éxito directo sin comisión requiere consulta de la transacción. Si esa
consulta confirma referencia y principal pero omite comisión, se conserva la
comisión conocida de la cotización aceptada; una diferencia de comisión retiene capacidad para revisión.
Reset, mesadas y resolución manual de pagos están bloqueados en modo real.

## Límites verificables

La API integrada de saldos no prueba la correspondencia entre token OAuth y
belotag. La pantalla declara `identity_verified=false` y requiere comprobación
humana de ambas autorizaciones y saldos recientes. No afirmar identidad
verificada por el proveedor. Los roles por cabecera son propios de demo y no
son autenticación adulta; el PIN protege el envío real en el mismo dispositivo.
Este diseño no es apropiado para un servicio público ni cuentas reales de menores.

La prueba offline usa proveedores simulados y no mueve fondos. Activar OAuth y
confirmar un pago requiere al titular frente a la cotización concreta. Documentar
el resultado real solo después de obtener evidencia del proveedor.


La integración reutiliza la pasarela `HolderMcpOrchestratorGateway` del titular,
incluido su registro de operaciones y bloqueo por incertidumbre. La capacidad
interna `requiresQuoteApproval` explicita el segundo consentimiento; el modo
real no cambia por sí solo el flujo genérico. El adapter conserva el estado de
ese consentimiento. Un cambio solo de voz permite confirmar borradores si toda
la historia financiera intermedia sigue igual; no elimina versiones ni auditoría.
