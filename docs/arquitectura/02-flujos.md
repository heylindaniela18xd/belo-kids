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
  ORQ->>ADP: solicitud_ejecucion con clave bk-exec-prop
  ADP->>BELO: transaction.approve
  BELO-->>ADP: confirmado
  ADP-->>ORQ: resultado_ejecucion confirmado
  ORQ->>LED: convertir reserva en débito
  Note over ORQ: estado ejecutada (terminal)
  ORQ->>POM: pedir explicación final
  POM-->>ORQ: texto para el niño y para el padre
  ORQ-->>AK: Gastaste 12.000 en libros. Te quedan 88.000 disponibles
  Note over ORQ,ADP: cada transición escribió su evento de auditoría
```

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
  POM-->>ORQ: Santi quiere el pase por 45.000. Le quedarían 3.000 esta semana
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
  ORQ->>ADP: solicitud_ejecucion con clave bk-exec-prop
  ADP->>BELO: transaction.approve
  BELO-->>ADP: confirmado
  ADP-->>ORQ: confirmado
  ORQ->>LED: convertir reserva en débito
  Note over ORQ: estado ejecutada (terminal)
  ORQ->>POM: explicación final
  POM-->>ORQ: textos para niño y padre
  ORQ->>NOT: avisos finales
  NOT->>AK: ¡Listo! Tu mamá aprobó el pase
  NOT->>AP: Se ejecutó el pase. Santi gastó 57.000 de 60.000 esta semana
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
  alt Belo avisa después del cobro (supuesto de OQ-6)
    ORQ->>LED: registrar el débito del cobro (el dinero ya salió)
    Note over ORQ: propuesta ejecutada, auditoría cobro_registrado. El bloqueo frena los cobros siguientes
  else Belo pregunta antes de autorizar
    ORQ-->>ADP: rechazar el cobro
    ADP-->>BELO: cobro rechazado
    Note over ORQ: propuesta bloqueada (terminal), sin débito
  end
  ORQ->>LED: marcar billetera congelada (primero y de inmediato)
  LED-->>ORQ: estado_billetera congelada
  ORQ->>APR: cancelar aprobaciones pendientes de la billetera
  APR-->>ORQ: canceladas con motivo billetera_congelada
  ORQ->>ADP: solicitud_tarjeta congelar con clave bk-card
  ADP->>BELO: card.manage
  alt aplicado
    BELO-->>ADP: congelada
    ADP-->>ORQ: resultado_tarjeta aplicado
  else incierto o error
    ADP-->>ORQ: resultado_tarjeta incierto
    ORQ->>PLN: reintentar card.manage con la misma clave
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

- **La congelación interna va primero.** Una billetera `congelada` en el libro mayor bloquea cualquier propuesta nueva aunque `card.manage` aún no haya respondido. El núcleo falla cerrado.
- **`card.manage` es idempotente por clave** (`bk-card-{billetera_id}-{evento_id}`). Un reintento usa la misma clave. Si el proveedor ya la aplicó responde `ya_aplicado`.
- **Descongelar** solo lo puede ordenar el titular, desde la app Padre, y escribe `billetera_descongelada`. No reabre propuestas ya terminales.
- **Cobro ya ocurrido o por autorizar.** Si Belo avisa después (supuesto de OQ-6), el cobro no se puede deshacer: se debita en el libro, la propuesta queda `ejecutada` y el bloqueo congela la billetera para frenar los siguientes. Si Belo pregunta antes, se le responde rechazo y no hay débito.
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
  ADP->>BELO: card.manage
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
  ADP->>BELO: card.manage
  Note over ORQ: auditoría billetera_descongelada. Las propuestas canceladas no se reabren
```

Reglas: si la billetera ya está congelada, repetir el pedido responde lo mismo (`ya_aplicado`). Si `card.manage` queda incierto, se reintenta con la misma clave igual que en F3, y la billetera sigue congelada por dentro. Que esta acción tenga su botón y su confirmación en la app Padre es tarea de diseño (BK-14).

## F4. El titular aprueba pero el saldo cambió

Escenario: la aprobación de 45.000 llega, pero entre la solicitud y la aprobación el saldo bajó (por ejemplo, otro movimiento o un ajuste del titular). `contracts/v1/examples/saldo-tras-cambio-externo.json` muestra `disponible` en 28.000.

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
  LED-->>ORQ: disponible 28.000, version 8 (era 7)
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
| Mientras `ejecutando` o `incierta` | La reserva se mantiene. Cuenta contra `disponible` y contra el límite del período |
| Proveedor confirma | La reserva se convierte en **débito** |
| Proveedor rechaza | La reserva se **libera** |
| Resultado incierto | La reserva **no se libera ni se convierte** hasta conciliar |

Una aprobación no se reutiliza. Aprueba exactamente esa propuesta (por `hash_propuesta`) y una sola ejecución.

## F5. Resultado incierto del proveedor y conciliación

```mermaid
sequenceDiagram
  autonumber
  participant ORQ as Orquestador
  participant LED as Libro mayor
  participant ADP as Adaptador
  participant BELO as Belo o simulador
  participant PLN as Planificador
  participant NOT as Notificaciones

  Note over ORQ,LED: la propuesta está reservada y se llama al proveedor
  ORQ->>ADP: solicitud_ejecucion clave bk-exec-prop, intento 1, plazo 10 s
  ADP->>BELO: transaction.approve
  BELO--xADP: sin respuesta (timeout)
  ADP-->>ORQ: resultado_ejecucion incierto, causa timeout
  Note over ORQ: estado incierta. La reserva se mantiene
  Note over ORQ: auditoría: ejecucion_incierta con clave, intento y causa
  ORQ->>NOT: aviso al niño: estamos confirmando tu compra
  loop reintentos de conciliación con espera creciente, hasta 10 minutos
    PLN->>ORQ: conciliar
    ORQ->>ADP: consulta_referencia por propuesta_id
    ADP->>BELO: account.activity
    BELO-->>ADP: movimientos
    ADP-->>ORQ: respuesta_consulta
  end
  alt encontrada_confirmada
    ORQ->>LED: convertir reserva en débito
    Note over ORQ: estado ejecutada (terminal), auditoría conciliacion_resuelta
  else encontrada_rechazada
    ORQ->>LED: liberar reserva
    Note over ORQ: estado fallida (terminal), auditoría conciliacion_resuelta
  else no_encontrada y el adaptador declara idempotencia
    ORQ->>ADP: mismo mensaje con la misma clave, intento 2
    Note over ORQ: si vuelve a ser incierto, sigue el ciclo hasta agotar la ventana
  else ventana agotada o consulta fallida
    Note over ORQ: estado requiere_revision. La reserva se conserva, auditoría conciliacion_agotada
    ORQ->>NOT: avisar a la titular que se está verificando
  end
```

Reglas del resultado incierto:

- **Qué cuenta como incierto:** timeout, conexión cortada, respuesta ilegible o error 5xx después de enviar la solicitud. Un rechazo explícito del proveedor no es incierto.
- **Qué se registra:** evento `ejecucion_incierta` con `clave_idempotencia`, `intento`, `causa_incertidumbre` y la versión del saldo. Cada consulta de conciliación deja un evento. El cierre deja `conciliacion_resuelta` o `conciliacion_agotada`.
- **Prohibido:** liberar la reserva por timeout, o reintentar con una clave nueva. Eso puede duplicar un cobro.
- **Reintento con la misma clave** solo si el adaptador declara `idempotencia_ejecucion: true` (pregunta abierta OQ-4). El simulador del MVP debe declararla. Con el proveedor real, mientras no esté confirmada, `no_encontrada` lleva a `requiere_revision`, no a un segundo envío.
- **`requiere_revision`** conserva la reserva, descuenta del disponible y no cambia solo. Solo sale con una `resolucion_manual` auditada.
