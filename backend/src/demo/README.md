# Demo local de Belo: consulta y pagos COP

El modo predeterminado solo consulta dos cuentas adultas de prueba. El modo de
pagos conecta un pedido de la vista Niño a una transferencia entre esas cuentas,
con reglas y aprobación del titular. La cuenta adulta de origen representa al
niño; no se opera una cuenta real de un menor. Solo localhost, nunca despliegue
público. Decisión y alcance en `docs/decisiones/0003-demo-p2p-kids.md`.

## Configuración y arranque

`backend/.env.demo-real` es privado y está excluido de Git. Las variables vacías
están documentadas en `backend/.env.example`. No publicar cuentas, límites
particulares, tokens ni PIN. Se inicia con `npm run demo:belo:balances`.
El enlace con `?belo_demo=1` agrega el panel exterior al teléfono y conserva el
parámetro al cambiar entre Padre y Niño. Los ejemplos de edad son solo visuales.

En ambos modos: `APP_ENV=local`, `HOST=127.0.0.1`, un puerto local,
`BELO_DEMO_BALANCES_ENABLED=true`, dos belotags y dos archivos OAuth privados
diferentes fuera del repo. `BELO_REAL_ENABLED` permanece desactivado: esta demo
usa su pasarela limitada, sin conversiones ni tarjetas.

Con `BELO_DEMO_EXECUTION_ENABLED=false` (o ausente), los pagos reales están
bloqueados y Kids conserva los datos simulados ARS en memoria.

Para habilitar pagos se requiere `BELO_DEMO_EXECUTION_ENABLED=true`, topes
enteros COP por pago y para toda la demo, `DEMO_DB_PATH` absoluto y externo al
repo, y `BELO_DEMO_OPERATOR_PIN_HASH`. El PIN tiene entre 6 y 12 dígitos; se recibe
por archivo secreto y se deriva con `hashDemoOperatorPin`, nunca se escribe en
texto plano en configuración, navegador persistente, logs ni repositorio. Cinco
fallos bloquean nuevos intentos durante cinco minutos en el proceso actual.

La base tiene permisos 0600 y un bloqueo exclusivo junto a ella. Un segundo
proceso no puede operar. Tras un cierre abrupto, verificar el PID antes de
retirar solo `.lock`; **nunca borrar la base para recuperar presupuesto**. No
compartir ni publicar la base, sus archivos auxiliares ni los tokens. Se crea una
familia COP separada una sola vez; el presupuesto no es un ingreso bancario y no
se convierte el saldo de otra demo. Cambiar configuración financiera al
reiniciar es rechazado por la firma persistida.

## Conectar y comprobar cuentas

Cada cuenta tiene su callback `/belo/demo/callback/origen` o `/tienda` y su
archivo privado OAuth. PKCE y state los controla el SDK. La tienda solo pide
consulta; el origen pide operación exclusivamente cuando se habilitan pagos y
usa un archivo con sufijo `.operar`, separado del token de solo consulta.
No hay inicio de OAuth ni envío de dinero automático.

El panel consulta cada 15 segundos mientras está visible; backend conserva una
caché de 10 segundos. Una lectura fallida limpia el saldo. Se exigen saldos COP
recientes de ambas cuentas y confirmación expresa del titular para habilitar el
flujo. Si dejan de estar recientes, actualizar el panel antes de continuar.

**La identidad no está verificada por Belo en esta integración**
(`identity_verified=false`). Los belotags son configuración y el titular debe
comprobar las cuentas que autoriza y sus saldos antes de marcar la confirmación.
Conectar una cuenta no demuestra que su token corresponda al belotag escrito.
Los encabezados de rol son identidad de demo; elegir Padre no reemplaza el PIN.
Este control local no es autenticación para producción.

## Pedido y pago

1. Niño ingresa belotag, importe entero COP y motivo; revisa y envía el pedido.
   El motor bloquea destinos fuera del contacto permitido. Pombo solo explica,
   sin autorizar ni recibir identificadores financieros.
2. El adulto aprueba la solicitud; se reserva el principal en Kids y se obtiene
   una cotización, sin enviar todavía la transferencia.
3. El titular revisa origen, destino, principal, comisión, débito total y plazo
   efectivo (el menor entre vencimiento de aprobación y cotización). Marca el
   consentimiento e ingresa su PIN para esa referencia y hash exactos.
4. Se envía un solo confirm. Si Belo exige su propia aprobación, el titular
   revisa también el total en Belo. Un error de red no autoriza a repetirlo:
   solo se consulta la misma referencia.
5. Solo evidencia confirmada permite resolver el débito. Sin comisión conocida
   en un éxito directo se consulta la transacción. Si la consulta confirma
   referencia y principal pero omite comisión, se conserva la comisión conocida
   de la cotización aceptada; una comisión informada distinta mantiene revisión
   y bloquea capacidad (`estado='revision_comision'`). Para destrabar ese caso
   manualmente tras verificar el recibo real en Belo, inspeccionar la fila en
   `demo_p2p_pagos` en `DEMO_DB_PATH` antes de corregir el débito/estado. No
   existe devolución o conversión automática.

Una aprobación o cotización vencida antes del envío libera ambas reservas y
exige un pedido nuevo. Una operación enviada o incierta retiene capacidad hasta
su conciliación; no hay botón de confirmación manual ni liberación manual.
Mesadas y reset están bloqueados en este modo.

## Tres cantidades distintas

- **Saldo bancario:** lecturas reales del panel exterior, por cuenta.
- **Presupuesto de Kids:** asignación local COP y reservas de principal. El
  libro mantiene el principal; la comisión se registra en auditoría.
- **Capacidad global de la demo:** límite persistente que incluye principal y
  comisión. Se exige exactamente un débito COP igual a esa suma, sin FX.
  Cuenta todas las cotizaciones vigentes y los confirms enviados o inciertos. Un
  confirm rechazado definitivamente por Belo (`rechazado` o `encontrada_rechazada`)
  libera la capacidad comprometida porque no movió dinero.

La capacidad total nunca se reinicia al recargar, cambiar el día o reiniciar el
servidor. Las cotizaciones no enviadas vencen; las operaciones enviadas nunca se
reenvían ni liberan por antigüedad o por un `not_found` del proveedor.

## Verificación

Las pruebas `demo-p2p*.test.ts` y `demo-operator-pin.test.ts` usan cuentas
ficticias, SQLite temporal y proveedor simulado. No abren OAuth ni mueven dinero.
Las pruebas offline no sustituyen la verificación humana de cuentas y de una
cotización concreta antes de la demo real.

El límite por pago siempre incluye comisión. Antes de cotizar, la pantalla solo
puede comprobar el principal como cota mínima: Belo informa la comisión después.
El pedido y la aprobación inicial no garantizan que quepa el total. Si supera el
límite, no se envía dinero y se pide un importe menor.

En Windows no se interpretan bits POSIX como ACL; revisar los permisos NTFS del
directorio privado. No se afirma una prueba nativa Windows en esta entrega.


Los rechazos que prueban que el confirm nunca se envió devuelven HTTP409 con
mensaje «No se envió el pago a Belo»; no se presentan como ejecución ni como
incertidumbre. Se puede reconectar/actualizar saldos antes de volver a confirmar
la misma cotización si sigue vigente. Las aceptaciones sobre una cotización
cancelada o cambiada también se rechazan antes del envío, sin HTTP500.

Los vencimientos nuevos se guardan en UTC ISO; el presupuesto también compara
correctamente fechas antiguas con offset. Una tasa nula o exactamente unitaria
es admisible solo con destino/importe coincidentes y un único débito COP por
principal más comisión. Esto cubre respuestas equivalentes sin habilitar FX y
no afirma una nueva prueba con el proveedor real.


### Frontera y recuperación

El orquestador consulta la capacidad `requiresQuoteApproval`, no el modo real.
El adapter es dueño del consentimiento de cotización y sus estados persistidos;
no se crean ni consultan tablas de demo desde el orquestador genérico. Un
consentimiento que no llegó a comprometer un confirm se limpia al arrancar.

La composición de ejecución usa `HolderMcpOrchestratorGateway` para sesión del
titular adulto, destino permitido, máximo y bloqueo por transferencia incierta.
La asignación de Kids y el presupuesto de demo siguen sus propias guardias.
Una intención de confirm que falla antes del envío tiene una contrapartida
explícita `belo_no_enviado` en la auditoría. Un fallo de saldo borra el importe y
la frescura, pero conserva autorización/asociación: `ready` vuelve solo después
de una lectura válida. Nunca se reenvía un confirm como parte de esa recuperación.

La validación final del presupuesto usa una lectura sin barrido de vencimientos
para que una cotización lenta conserve su principal reservado dentro de esa
transacción. El puente compartido tolera débitos no representables en el contrato
fiat; la demo rechaza el preview completo si falta el conjunto válido de débitos.
