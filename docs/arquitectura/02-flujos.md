# 02. Flujos: diagramas de secuencia

Cada transición de estado de estos flujos escribe un evento de auditoría en la misma transacción (ver `04-contratos.md`). Para no repetirlo en cada flecha, los diagramas lo indican en una nota. Los estados citados están definidos en `03-estados-y-politicas.md`. Los ejemplos de datos son los de `contracts/v1/examples/` (escenario de Santi, 11 años, ARS, viernes 2026-11-27).

Participantes: `AK` app Kids, `AP` app Padre, `API` gateway, `ORQ` orquestador, `POM` Pombo, `LEC` pasarela de lectura, `MOT` motor de reglas, `RIE` detector de riesgo, `LED` libro mayor, `APR` servicio de aprobaciones, `NOT` notificaciones, `PLN` planificador, `ADP` adaptador, `BELO` Belo MCP o simulador.

## F1. Compra permitida (libro de 12.000)

```mermaid
sequenceDiagram
  autonumber
  actor Nino as Santi
  participant AK as App Kids
  participant API as API Gateway
  participant ORQ as Orquestador
  participant POM as Pombo
  participant MOT as Motor de reglas
  participant RIE as Detector de riesgo
  participant LED as Libro mayor
  participant ADP as Adaptador
  participant BELO as Belo o simulador

  Nino->>AK: Quiero comprar este libro
  AK->>API: POST /v1/solicitudes con Idempotency-Key
  API->>ORQ: solicitud validada
  ORQ->>POM: turno de conversación
  POM->>ORQ: Propuesta JSON (estado recibida)
  Note over ORQ: valida esquema y clave, guarda la propuesta
  ORQ->>LED: leer saldo, períodos y reglas vigentes
  LED-->>ORQ: saldo version 6
  ORQ->>MOT: evaluar
  MOT-->>ORQ: PERMITIR, cumple_reglas
  ORQ->>RIE: señales
  RIE-->>ORQ: score 8, nivel bajo
  Note over ORQ: resultado final PERMITIR, decisión guardada
  ORQ->>LED: reservar 12.000 si saldo version sigue en 6
  LED-->>ORQ: reserva creada (estado reservada)
  Note over ORQ: guardia de ejecución: estado, decisión y hash correctos
  ORQ->>ADP: solicitud_ejecucion pagar_comercio, fase cotizar, clave bk-exec-prop
  ADP->>BELO: cotizar (no debita)
  BELO-->>ADP: cotización con referencia_proveedor, monto, comisión y vencimiento
  ADP-->>ORQ: cotizacion (estado ejecutando)
  Note over ORQ: guarda referencia_proveedor y comprueba que el monto sea 12.000
  ORQ->>ADP: solicitud_ejecucion fase confirmar con referencia_proveedor
  ADP->>BELO: confirmar esa cotización
  alt simulador
    BELO-->>ADP: confirmado
    ADP-->>ORQ: resultado_ejecucion confirmado
  else Belo real (solo transferir por belotag)
    BELO-->>ADP: approval_required con enlace, awaiting_approval o pending
    ADP-->>ORQ: resultado_ejecucion pendiente_proveedor con expira_en
    Note over ORQ: estado pendiente_proveedor, la reserva se conserva
    ORQ-->>AK: Belo Kids ya decidió, falta que tu tutor lo apruebe en Belo
    ORQ->>ADP: consulta_referencia por referencia_proveedor hasta success o failed
    ADP-->>ORQ: encontrada_confirmada
  end
  ORQ->>LED: convertir reserva en débito
  Note over ORQ: estado ejecutada (terminal), comisión en auditoría
  ORQ->>POM: pedir explicación final
  POM-->>ORQ: texto para el niño y para el padre
  ORQ-->>AK: Gastaste 12.000 en libros. Te quedan 48.000 disponibles
  Note over ORQ,ADP: cada transición escribió su evento de auditoría
```

**Proveedor real.** Una compra en un comercio (`pagar_comercio`) solo existe en el simulador: Belo no tiene pago a comercios ni tarjetas para cuentas personales (BK-8). El tramo `else` muestra lo que pasa con una operación que sí tiene respaldo real (`transferir` por belotag, por ejemplo un envío P2P): el confirm de Belo puede quedar en `awaiting_approval` hasta que el titular lo apruebe en la app de Belo o con el enlace por correo, que vence a los 15 minutos. Esa aprobación es del proveedor y no reemplaza la de Belo Kids: el motor y, si correspondía, el titular ya decidieron antes de cotizar. Si Belo responde `failed`, o la aprobación se rechaza o vence, la propuesta pasa a `fallida` con `aprobacion_proveedor_rechazada` o `aprobacion_proveedor_vencida` y se libera la reserva. Observado en dos operaciones del 2026-11-28 (OQ-18): el confirm esperó al titular por el enlace con código por correo y, tras aprobar, la operación terminó en `success` con `approval` nulo. El aviso en la app de Belo solo consta en la descripción de la herramienta (`04-contratos.md` §4).

Si el `Idempotency-Key` ya existe con el mismo contenido, el paso 2 devuelve el resultado guardado con `replayed: true` y no se repite nada. Si el modelo no responde en 2,5 s (BK-23), responde el respaldo de plantillas (`MockFallbackAdapter`) con la misma forma de salida; solo si también falla, el niño recibe `pombo_no_disponible` y no se crea ninguna propuesta. Si Pombo responde `PEDIR_DATOS`, `INFORMATIVA` o `RECHAZAR_FUERA_DE_ALCANCE`, tampoco se crea propuesta: es solo conversación.

## F2. Compra con aprobación (pase de 45.000)

```mermaid
sequenceDiagram
  autonumber
  actor Nino as Santi
  actor Padre as Mamá (titular)
  participant AK as App Kids
  participant AP as App Padre
  participant API as API Gateway
  participant ORQ as Orquestador
  participant POM as Pombo
  participant MOT as Motor de reglas
  participant RIE as Detector de riesgo
  participant APR as Aprobaciones
  participant NOT as Notificaciones
  participant LED as Libro mayor
  participant ADP as Adaptador
  participant BELO as Belo o simulador

  Nino->>AK: Quiero el pase de temporada
  AK->>API: POST /v1/solicitudes
  API->>ORQ: solicitud validada
  ORQ->>POM: turno de conversación
  POM->>ORQ: Propuesta JSON (recibida)
  ORQ->>MOT: evaluar con saldo version 7
  MOT-->>ORQ: PEDIR_APROBACION, umbral_aprobacion_superado
  ORQ->>RIE: señales
  RIE-->>ORQ: score 12, nivel bajo
  Note over ORQ: decisión PEDIR_APROBACION, estado pendiente_aprobacion
  ORQ->>APR: crear solicitud con vencimiento a 30 min
  ORQ->>POM: explicación para el padre
  POM-->>ORQ: Santi quiere el pase por 45.000. Le quedarían 3.000 disponibles
  APR->>NOT: notificar a la titular
  NOT->>AP: push con monto, comercio y explicación
  ORQ-->>AK: Le pedí permiso a tu mamá

  Padre->>AP: Aprobar
  AP->>API: POST /v1/aprobaciones/{id}/decision con hash_propuesta
  API->>APR: registrar decisión (compare-and-set sobre estado pendiente)
  APR-->>ORQ: aprobada
  Note over ORQ: estado aprobada. Reevalúa contra el estado actual
  ORQ->>LED: leer saldo, períodos, reglas, estado de billetera
  ORQ->>MOT: evaluar de nuevo
  MOT-->>ORQ: umbral cubierto por la aprobación, sin bloqueos
  ORQ->>RIE: señales
  RIE-->>ORQ: bajo
  ORQ->>LED: reservar 45.000 si el saldo sigue alcanzando
  LED-->>ORQ: reserva creada (reservada)
  ORQ->>ADP: solicitud_ejecucion pagar_comercio, cotizar y luego confirmar (como F1)
  ADP->>BELO: cotizar y confirmar en el simulador
  BELO-->>ADP: confirmado
  ADP-->>ORQ: confirmado
  ORQ->>LED: convertir reserva en débito
  Note over ORQ: estado ejecutada (terminal)
  ORQ->>POM: explicación final
  POM-->>ORQ: textos para niño y padre
  ORQ->>NOT: avisos finales
  NOT->>AK: ¡Listo! Tu mamá aprobó el pase
  NOT->>AP: Se ejecutó el pase. Santi gastó 57.000 de 100.000 esta semana
  Note over ORQ,ADP: cada transición escribió su evento de auditoría
```

Variantes de la misma secuencia:

| Variante | Qué pasa | Estado final |
|---|---|---|
| El titular rechaza | `APR` registra `rechazar`. No hay reevaluación ni reserva. Pombo explica al niño sin culpar | `rechazada` |
| Nadie responde antes de `expira_en` | `PLN` dispara la expiración. Es el rechazo por defecto del spec 4 | `expirada` |
| Aprobación y expiración casi a la vez | Ambas hacen compare-and-set sobre el estado `pendiente`. Gana la primera. La segunda recibe 409 `ya_decidida` o 410 `aprobacion_expirada` | El de la que ganó |
| La billetera se congela mientras está pendiente | El orquestador cancela la aprobación con motivo `billetera_congelada` | `cancelada` |
| El titular cambia las reglas mientras está pendiente | No se cancela. Siempre manda la regla vigente: la reevaluación aplica las reglas que rigen en ese momento, no las de cuando se pidió. Si ahora hay un bloqueo, `bloqueada` | `bloqueada` o sigue |

## F3. Congelamiento por riesgo alto (5 cargos de 2.000 en 3 minutos)

**Solo simulador, sin respaldo real.** Belo no emite eventos de cobro y una cuenta personal no tiene tarjetas (BK-8, OQ-6 cerrada). Este flujo y F3b corren contra el simulador para la demo. Con el proveedor real, lo que sigue valiendo es el congelamiento interno de la billetera, que frena toda propuesta nueva.

```mermaid
sequenceDiagram
  autonumber
  participant BELO as Belo o simulador
  participant ADP as Adaptador
  participant ORQ as Orquestador
  participant MOT as Motor de reglas
  participant RIE as Detector de riesgo
  participant LED as Libro mayor
  participant APR as Aprobaciones
  participant POM as Pombo
  participant NOT as Notificaciones
  participant PLN as Planificador

  BELO->>ADP: cobro de 2.000 en Tienda Nueva Demo
  ADP->>ORQ: evento de cobro
  Note over ORQ: arma Propuesta con origen cobro, sin Pombo
  ORQ->>MOT: evaluar
  MOT-->>ORQ: PERMITIR, cumple_reglas
  ORQ->>RIE: señales (cinco cobros en tres minutos, comercio nuevo)
  RIE-->>ORQ: score 85, nivel alto, ordena congelar
  Note over ORQ: resultado final BLOQUEAR, acciones congelar_billetera y revision_padres
  alt el simulador avisa después del cobro
    ORQ->>LED: registrar el débito del cobro (el dinero ya salió)
    Note over ORQ: propuesta ejecutada, auditoría cobro_registrado. El bloqueo frena los cobros siguientes
  else el simulador pregunta antes de autorizar
    ORQ-->>ADP: rechazar el cobro
    ADP-->>BELO: cobro rechazado
    Note over ORQ: propuesta bloqueada (terminal), sin débito
  end
  ORQ->>LED: marcar billetera congelada (primero y de inmediato)
  LED-->>ORQ: estado_billetera congelada
  ORQ->>APR: cancelar aprobaciones pendientes de la billetera
  APR-->>ORQ: canceladas con motivo billetera_congelada
  ORQ->>ADP: solicitud_tarjeta congelar con clave bk-card
  ADP->>BELO: gestionar_tarjeta (solo simulador)
  alt aplicado
    BELO-->>ADP: congelada
    ADP-->>ORQ: resultado_tarjeta aplicado
  else incierto o error
    ADP-->>ORQ: resultado_tarjeta incierto
    ORQ->>PLN: reintentar gestionar_tarjeta con la misma clave
    Note over ORQ: la billetera sigue congelada por dentro, el núcleo falla cerrado
  end
  ORQ->>POM: revisar el cobro (monto, comercio, categoría, hora local, resumen de reglas, decisión)
  POM-->>ORQ: escalar sí o no, con motivo
  Note over ORQ: Pombo solo puede agregar revision_padres. Nunca cambia el resultado ni baja una alerta
  ORQ->>POM: explicación del bloqueo
  POM-->>ORQ: textos para niño y padre
  ORQ->>NOT: avisar a ambos y dejar el cobro en revisión de los padres
  Note over ORQ,PLN: cada paso escribió su evento de auditoría
```

Reglas del congelamiento:

- **La congelación interna va primero.** Una billetera `congelada` en el libro mayor bloquea cualquier propuesta nueva aunque `gestionar_tarjeta` aún no haya respondido. Con Belo real es el único congelamiento que existe. El núcleo falla cerrado.
- **`gestionar_tarjeta` (solo simulador) es idempotente por clave** (`bk-card-{billetera_id}-{evento_id}`). Un reintento usa la misma clave. Si el proveedor ya la aplicó responde `ya_aplicado`.
- **Descongelar** solo lo puede ordenar el titular, desde la app Padre, y escribe `billetera_descongelada`. No reabre propuestas ya terminales.
- **Cobro ya ocurrido o por autorizar (simulador).** Si el simulador avisa después, el cobro no se puede deshacer: se debita en el libro, la propuesta queda `ejecutada` y el bloqueo congela la billetera para frenar los siguientes. Si Belo pregunta antes, se le responde rechazo y no hay débito.
- **Revisión de Pombo en todo cobro.** Aunque el motor y el detector permitan el cobro, Pombo lo revisa contra las reglas en resumen y puede pedir que los padres lo validen (`revision_padres`). Solo escala: nunca aprueba un cobro, nunca baja una alerta y nunca cambia `resultado_final`. Si Pombo no responde a tiempo, no escala y queda auditado; las capas deterministas ya decidieron.
- **Qué ven los padres.** Un cobro en revisión aparece en su bandeja con monto, comercio y el motivo. Pueden darlo por bueno o congelar la billetera. No hay botón de "aprobar" porque el dinero ya se movió.

## F3b. Congelamiento manual desde la app Padre

La titular o el cotutor congelan la billetera con un botón, sin que haya riesgo detectado. Descongelar solo lo puede hacer la titular (OQ-8).

```mermaid
sequenceDiagram
  autonumber
  actor Padre as Titular o cotutor
  participant AP as App Padre
  participant API as API Gateway
  participant ORQ as Orquestador
  participant LED as Libro mayor
  participant APR as Aprobaciones
  participant ADP as Adaptador
  participant BELO as Belo o simulador
  participant NOT as Notificaciones

  Padre->>AP: Congelar billetera de Santi
  AP->>API: POST /v1/billeteras/{id}/congelar con Idempotency-Key
  Note over API: valida sesión y rol (titular o cotutor de esa familia)
  API->>ORQ: congelar, motivo pedido_titular
  ORQ->>LED: marcar billetera congelada (primero)
  LED-->>ORQ: estado_billetera congelada
  ORQ->>APR: cancelar aprobaciones pendientes de la billetera
  APR-->>ORQ: canceladas con motivo billetera_congelada
  ORQ->>ADP: solicitud_tarjeta congelar, motivo pedido_titular, clave bk-card
  ADP->>BELO: gestionar_tarjeta (solo simulador)
  BELO-->>ADP: congelada o ya_aplicado
  ADP-->>ORQ: resultado_tarjeta
  ORQ->>NOT: avisar al niño y al otro tutor
  ORQ-->>API: billetera congelada
  API-->>AP: confirmación
  Note over ORQ: auditoría billetera_congelada con el actor que la pidió

  Padre->>AP: Descongelar (solo la titular)
  AP->>API: POST /v1/billeteras/{id}/descongelar con Idempotency-Key
  Note over API: si lo pide el cotutor, 403 sin_permiso
  API->>ORQ: descongelar
  ORQ->>LED: marcar billetera activa
  ORQ->>ADP: solicitud_tarjeta descongelar, clave bk-card
  ADP->>BELO: gestionar_tarjeta (solo simulador)
  Note over ORQ: auditoría billetera_descongelada. Las propuestas canceladas no se reabren
```

Reglas: si la billetera ya está congelada, repetir el pedido responde lo mismo (`ya_aplicado`). Con Belo real no hay llamada al proveedor: solo cambia el estado interno. En el simulador, si `gestionar_tarjeta` queda incierto, se reintenta con la misma clave igual que en F3, y la billetera sigue congelada por dentro. Que esta acción tenga su botón y su confirmación en la app Padre es tarea de diseño (BK-14).

## F4. El titular aprueba pero el saldo cambió

Escenario: la aprobación de 45.000 llega, pero entre la solicitud y la aprobación el saldo bajó (por ejemplo, otro movimiento o un ajuste del titular). `contracts/v1/examples/saldo-tras-cambio-externo.json` muestra `disponible` en 30.000.

```mermaid
sequenceDiagram
  autonumber
  actor Padre as Mamá (titular)
  participant AP as App Padre
  participant API as API Gateway
  participant APR as Aprobaciones
  participant ORQ as Orquestador
  participant LED as Libro mayor
  participant MOT as Motor de reglas
  participant POM as Pombo
  participant NOT as Notificaciones

  Padre->>AP: Aprobar (hace 8 minutos pidió Santi)
  AP->>API: POST decisión con hash_propuesta
  API->>APR: registrar aprobar
  APR-->>ORQ: aprobada
  Note over ORQ: estado aprobada. Nada reservado todavía
  ORQ->>LED: leer saldo actual
  LED-->>ORQ: disponible 30.000, version 8 (era 7)
  ORQ->>MOT: reevaluar
  MOT-->>ORQ: BLOQUEAR, saldo_insuficiente (bloqueo duro)
  Note over ORQ: la aprobación cubre el umbral, no cubre un bloqueo
  Note over ORQ: estado bloqueada (terminal). No se reserva ni se llama al proveedor
  ORQ->>POM: explicación del bloqueo
  POM-->>ORQ: textos
  ORQ->>NOT: avisar a la titular y a Santi
  NOT->>AP: Aprobaste, pero el saldo ya no alcanza. No se hizo la compra
```

### Qué se reevalúa, cuándo se reserva y cuándo se debita

Se reevalúa siempre, sin excepción, apenas llega una aprobación. Se evalúa el **estado actual**, no el de la solicitud.

| Qué se reevalúa | Cómo |
|---|---|
| Estado de la billetera | `congelada` produce `BLOQUEAR` con `billetera_congelada` |
| Saldo disponible | `disponible` actual mayor o igual al monto. Si no, `BLOQUEAR` con `saldo_insuficiente` |
| Límites por período | Acumulados actuales más reservas activas e inciertas |
| Horario | Se evalúa en la hora local de la familia al momento de reevaluar, que es el de la ejecución real |
| Reglas vigentes | Se usa la `version_reglas` actual, no la de la solicitud |
| Riesgo | Señales recalculadas. Alto: `BLOQUEAR` y congelar. Medio: lo cubre la aprobación |
| Vínculo de la aprobación | `hash_propuesta` coincide y la decisión ocurrió antes de `expira_en` |

Lo que **no** se reevalúa: los motivos de clase `requiere_aprobacion` (umbral, categoría fuera de la lista, suscripción nueva, edad). La aprobación del titular los satisface.

| Momento | Qué ocurre con el dinero |
|---|---|
| Solicitud pendiente | No se reserva nada. Evita bloquear fondos del niño hasta 30 minutos y que una solicitud abandonada deje saldo inutilizable |
| Reevaluación aprobada | Se **reserva** en el libro mayor con compare-and-set sobre `saldo.version`. Si otra operación se coló, la reserva falla y se reevalúa una vez. Si ya no alcanza, `bloqueada` |
| Mientras `ejecutando`, `pendiente_proveedor` o `incierta` | La reserva se mantiene. Cuenta contra `disponible` y contra el límite del período |
| Proveedor confirma | La reserva se convierte en **débito** |
| Proveedor rechaza | La reserva se **libera** |
| Resultado incierto | La reserva **no se libera ni se convierte** hasta conciliar |

Una aprobación no se reutiliza. Aprueba exactamente esa propuesta (por `hash_propuesta`) y una sola ejecución.

### Mesada y ahorro a meta (origen `planificador`)

El planificador arma estas propuestas en su calendario con `origen: planificador` y `solicitada_por` de tipo `sistema`. Pasan por el motor y quedan auditadas como cualquier otra, pero no cuentan en los límites de gasto (OQ-3). En el MVP se liquidan solo en el libro mayor interno, sin llamar al adaptador: `ahorro_meta` mueve saldo de `disponible` a `ahorrado_en_metas` dentro de la misma billetera, y `mesada` acredita la billetera hija con el monto que fijó el titular. Cómo se fondea la mesada desde la cuenta Belo del titular con el proveedor real queda para BK-7: con Belo real solo podría ser una transferencia por belotag (D18).

## F5. Resultado incierto o pendiente del proveedor y conciliación

```mermaid
sequenceDiagram
  autonumber
  participant ORQ as Orquestador
  participant LED as Libro mayor
  participant ADP as Adaptador
  participant BELO as Belo o simulador
  participant PLN as Planificador
  participant NOT as Notificaciones

  Note over ORQ,LED: la propuesta está ejecutando y ya tiene su cotización
  Note over ORQ,ADP: referencia_proveedor (transactionId de la cotización) guardada antes de confirmar
  ORQ->>ADP: solicitud_ejecucion fase confirmar, referencia_proveedor, intento 1, plazo 10 s
  ADP->>BELO: confirmar esa cotización
  BELO--xADP: sin respuesta (timeout)
  ADP-->>ORQ: resultado_ejecucion incierto, causa timeout, con referencia_proveedor
  Note over ORQ: estado incierta. La reserva se mantiene
  Note over ORQ: auditoría: ejecucion_incierta con clave, referencia, intento y causa
  ORQ->>NOT: aviso al niño: estamos confirmando tu operación
  loop conciliación con espera creciente, hasta 10 minutos
    PLN->>ORQ: conciliar
    ORQ->>ADP: consulta_referencia por referencia_proveedor
    ADP->>BELO: leer la transacción por su transactionId
    BELO-->>ADP: estado de la transacción
    ADP-->>ORQ: respuesta_consulta
  end
  alt encontrada_confirmada
    ORQ->>LED: convertir reserva en débito
    Note over ORQ: estado ejecutada (terminal), auditoría conciliacion_resuelta con comisión
  else encontrada_rechazada
    ORQ->>LED: liberar reserva
    Note over ORQ: estado fallida (terminal), auditoría conciliacion_resuelta
  else encontrada_pendiente
    Note over ORQ: estado pendiente_proveedor, espera hasta expira_en más el margen
  else no_encontrada (la cotización nunca se confirmó)
    ORQ->>ADP: el mismo confirm con la misma referencia_proveedor, intento 2
    Note over ORQ: nunca una cotización nueva. Si la cotización venció, el proveedor la rechaza y la propuesta queda fallida
  else ventana agotada o consulta fallida
    Note over ORQ: estado requiere_revision. La reserva se conserva, auditoría conciliacion_agotada
    ORQ->>NOT: avisar a la titular que se está verificando
  end
```

Reglas del resultado incierto y pendiente:

- **Qué cuenta como incierto:** timeout, conexión cortada, respuesta ilegible o error 5xx después de enviar la solicitud. Un rechazo explícito del proveedor no es incierto, y tampoco lo es `pendiente_proveedor`: ahí el proveedor sí respondió, pero todavía no terminó.
- **Qué se registra:** evento `ejecucion_incierta` o `ejecucion_pendiente` con `clave_idempotencia`, `referencia_proveedor`, `intento` y la causa. Cada consulta de conciliación deja un evento. El cierre deja `conciliacion_resuelta` o `conciliacion_agotada`. La comisión, si la hay, va en el campo `comision` del evento.
- **Conciliación por `referencia_proveedor`.** Belo no permite buscar por una referencia nuestra: el adaptador guarda el transactionId de la cotización antes de confirmar y concilia leyendo esa transacción. La búsqueda por `referencia_externa` solo existe en el simulador. Si un incierto llega sin `referencia_proveedor` (falló la cotización misma), no hubo confirm y la propuesta puede volver a cotizar desde `reservada`.
- **Prohibido:** liberar la reserva por timeout, pedir una cotización nueva sin haber conciliado la anterior, o reintentar con otra clave. Eso puede duplicar un movimiento.
- **Reintento:** solo del mismo confirm (misma `referencia_proveedor`). Belo deriva su idempotencia de la transacción: repetir el confirm devuelve la respuesta original, que puede estar desactualizada, así que la verdad siempre se lee con la consulta. La clave `bk-exec-{propuesta_id}` nunca viaja a Belo (OQ-4 cerrada).
- **Pendiente del proveedor:** se consulta cada 30 s hasta `success` o `failed`, o hasta `expira_en` más el margen. La reserva se conserva. Si sigue sin final, `requiere_revision`.
- **`requiere_revision`** conserva la reserva, descuenta del disponible y no cambia solo. Solo sale con una `resolucion_manual` auditada.
