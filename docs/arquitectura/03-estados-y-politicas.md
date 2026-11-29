# 03. Estados, precedencia, timeout, expiración e idempotencia

Parte de BK-6. Los valores numéricos marcados como "propuesto" son configurables y los valida BK-10 o el producto (ver `05-decisiones-y-preguntas-abiertas.md`).

## 1. Máquina de estados de la propuesta

```mermaid
stateDiagram-v2
  [*] --> recibida : propuesta válida con clave nueva
  recibida --> en_evaluacion : motor y detector
  en_evaluacion --> bloqueada : BLOQUEAR
  en_evaluacion --> pendiente_aprobacion : PEDIR_APROBACION
  en_evaluacion --> reservada : PERMITIR y reserva creada
  en_evaluacion --> bloqueada : PERMITIR pero la reserva falla por saldo
  en_evaluacion --> ejecutada : cobro con tarjeta ya debitado (solo simulador, OQ-6), con decisión y alertas registradas

  pendiente_aprobacion --> aprobada : aprobar con hash válido antes de expira_en
  pendiente_aprobacion --> rechazada : rechazar
  pendiente_aprobacion --> expirada : vence expira_en
  pendiente_aprobacion --> cancelada : billetera congelada o propuesta retirada

  aprobada --> reservada : reevaluación PERMITIR y reserva creada
  aprobada --> bloqueada : reevaluación BLOQUEAR o reserva fallida
  aprobada --> expirada : no se ejecutó dentro de la ventana de ejecución

  reservada --> ejecutando : guardia de ejecución correcta
  reservada --> bloqueada : guardia falla, reserva liberada

  ejecutando --> ejecutada : confirmado
  ejecutando --> fallida : rechazado, o la cotización trae otro monto
  ejecutando --> incierta : timeout, 5xx o respuesta ilegible
  ejecutando --> pendiente_proveedor : confirm aceptado, falta liquidar o que el titular apruebe en Belo

  pendiente_proveedor --> ejecutada : el proveedor informa success
  pendiente_proveedor --> fallida : failed, aprobación rechazada o vencida en Belo
  pendiente_proveedor --> requiere_revision : sigue sin final pasado expira_en más el margen

  incierta --> ejecutando : reintento del mismo confirm (misma referencia_proveedor)
  incierta --> ejecutada : conciliación encuentra la operación
  incierta --> fallida : conciliación encuentra rechazo
  incierta --> pendiente_proveedor : el reenvío del mismo confirm o la conciliación la confirman pendiente
  incierta --> requiere_revision : ventana de conciliación agotada

  requiere_revision --> ejecutada : resolución manual auditada
  requiere_revision --> fallida : resolución manual auditada

  bloqueada --> [*]
  rechazada --> [*]
  expirada --> [*]
  cancelada --> [*]
  ejecutada --> [*]
  fallida --> [*]
```

### Estados terminales

| Estado | Terminal | Reserva al llegar | Quién notifica | Significado |
|---|---|---|---|---|
| `bloqueada` | Sí | Se libera si existía | Pombo explica a niño y padre | Una regla, el riesgo, el saldo o la guardia lo impidieron. Un bloqueo configurable se resuelve cambiando la regla y enviando una **propuesta nueva** |
| `rechazada` | Sí | No había | Pombo al niño, sin culpar | El titular o cotutor dijo no |
| `expirada` | Sí | Se libera si existía | Pombo al niño y aviso al padre | Nadie decidió a tiempo, o la aprobación no se ejecutó en la ventana. Es el rechazo por defecto del spec |
| `cancelada` | Sí | No había | Aviso a ambos | La billetera se congeló o la propuesta se retiró mientras esperaba |
| `ejecutada` | Sí | Pasó a débito | Pombo a ambos | El proveedor confirmó (directo o por conciliación), o el simulador registró un cobro con tarjeta que ya había debitado (`cobro_registrado`, aunque la decisión sea `BLOQUEAR`; sin respaldo real en Belo) |
| `fallida` | Sí | Se libera | Pombo a ambos | El proveedor rechazó definitivamente (incluye aprobación rechazada o vencida en la app de Belo), o la cotización trajo otro monto y no se confirmó |
| `requiere_revision` | Terminal para la automatización | **Se conserva** | Aviso al titular: se está verificando | Sin transición automática. Solo sale con `resolucion_manual` auditada |

Un estado terminal no admite ninguna transición automática. Una operación nueva siempre es una propuesta nueva con otra clave.

### Estados no terminales (con límite de tiempo)

| Estado | Duración máxima | Qué ocurre al vencer |
|---|---|---|
| `recibida`, `en_evaluacion` | Segundos | Si el proceso cae, el planificador reanuda desde el último estado guardado |
| `pendiente_aprobacion` | `ttl_aprobacion_segundos` | `expirada` |
| `aprobada` | Ventana de ejecución (propuesto 600 s) | `expirada`. Se pide aprobar de nuevo con una propuesta nueva |
| `reservada`, `ejecutando` | Ventana de ejecución | Se reanuda. Si no es posible, `expirada` y se libera |
| `pendiente_proveedor` | `expira_en` del proveedor (15 min en Belo para la aprobación del titular) más el margen de conciliación; si el proveedor no informa `expira_en`, la ventana de conciliación | Se consulta por `referencia_proveedor`. Si sigue sin final, `requiere_revision`. La reserva se conserva mientras tanto |
| `incierta` | Ventana de conciliación (propuesto 600 s) | `requiere_revision` |

## 2. Estados de la aprobación y de la billetera

La aprobación (`aprobacion.estado`): `pendiente`, `aprobada`, `rechazada`, `expirada`, `cancelada`. Todos menos `pendiente` son terminales. Correspondencia con la propuesta: `aprobada` lleva a la reevaluación, `rechazada` a `rechazada`, `expirada` a `expirada`, `cancelada` a `cancelada`.

```mermaid
stateDiagram-v2
  [*] --> activa : alta de la billetera
  activa --> congelada : riesgo alto, o pedido del titular o cotutor
  congelada --> activa : descongelar, solo el titular
```

`congelada` no es terminal. Mientras dure, toda propuesta nueva se bloquea con `billetera_congelada`, y las aprobaciones pendientes se cancelan.

## 3. Precedencia entre bloqueo y aprobación

El motor evalúa todas las reglas y registra **todos** los motivos que coinciden, no solo el primero. El resultado es el de mayor severidad: `BLOQUEAR` mayor que `PEDIR_APROBACION` mayor que `PERMITIR`.

| Orden | Familia | Clase | Resultado | ¿Lo puede aprobar el titular? |
|---|---|---|---|---|
| 1 | Billetera congelada | `bloqueo_duro` | `BLOQUEAR` | No. Hay que descongelar |
| 2 | Reglas no desactivables (spec 5.4): categorías prohibidas, divisas y cripto menores de 16, saldo insuficiente (sin crédito) | `bloqueo_duro` | `BLOQUEAR` | No, nunca |
| 3 | Bloqueos configurables: límite diario, semanal o mensual, horario, comercio bloqueado, P2P a contacto no aprobado | `bloqueo_regla` | `BLOQUEAR` | No. El titular cambia la regla y el niño pide de nuevo |
| 4 | Requieren aprobación: umbral, límite por transacción, categoría fuera de la lista, suscripción nueva, plantilla 6 a 9 años | `requiere_aprobacion` | `PEDIR_APROBACION` | Sí |
| 5 | Ninguna coincide | `informativo` | `PERMITIR` | No hace falta |
| Riesgo | Detector: bajo (0 a 39), medio (40 a 69), alto (70 a 100). Propuesto, lo calibra BK-10 | `riesgo` | Bajo no cambia. Medio sube a `PEDIR_APROBACION`. Alto sube a `BLOQUEAR` y ordena congelar | Medio sí, alto no |

Tipos de regla de `politica.schema.json` que producen cada motivo configurable: `limite_diario`, `limite_semanal`, `limite_mensual` y `horario_bloqueado` (o `limite_transaccion` con `accion: bloquear`), `comercios_bloqueados` (`comercio_bloqueado`) y `contactos_p2p_aprobados` (`p2p_contacto_no_aprobado`) en la fila 3; `limite_transaccion` con `accion: pedir_aprobacion` (umbral) y `categorias_permitidas` (`categoria_no_permitida`) en la fila 4. `suscripcion_nueva` y la plantilla de 6 a 9 años son lógica fija del motor en v1, no reglas configurables.

El puntaje es `min(100, suma de pesos de las señales)`. El riesgo solo sube la severidad.

En un cobro con tarjeta, la revisión de Pombo puede agregar la acción `revision_padres`. No cambia el resultado ni la precedencia (D16).

Consecuencias y casos:

| Caso | Resultado |
|---|---|
| La compra supera el umbral y además cae en horario bloqueado | `BLOQUEAR`. No se crea solicitud de aprobación. El padre no recibe un botón que no funcionaría |
| Hay una solicitud pendiente y la billetera se congela | La solicitud pasa a `cancelada`. Un "aprobar" posterior responde 409 `billetera_congelada` |
| El titular aprueba y en la reevaluación aparece un bloqueo (saldo, límite, horario, congelada) | `bloqueada`. La aprobación no se ejecuta |
| El titular aprueba y el riesgo pasó de medio a alto | `bloqueada` y se congela. Alto nunca se cubre con aprobación |
| El titular quiere saltarse un bloqueo configurable de una vez | No existe en el MVP. Cambia la regla y se envía una propuesta nueva (pregunta abierta OQ-9, excepción única) |
| Aprobación y bloqueo llegan "a la vez" | Gana el que haga primero el compare-and-set de estado. Si gana la aprobación, la reevaluación aplica el bloqueo de todos modos |

## 4. Timeout y expiración

| Plazo | Valor propuesto | Qué hace al vencer |
|---|---|---|
| Vigencia de la aprobación (`ttl_aprobacion_segundos`) | 1800 s en producción, 120 s en demo. Configurable por familia, entre 60 s y 86400 s | `expirada`, rechazo por defecto |
| Ventana de ejecución tras aprobar | 600 s | `expirada`, se libera la reserva |
| Llamada al adaptador para `transferir` o `pagar_comercio` (cada fase) | 10 s | Resultado `incierto` con causa `timeout` |
| Llamada a `gestionar_tarjeta` (solo simulador) | 10 s | Resultado `incierto`. Se reintenta con la misma clave. La billetera sigue congelada por dentro |
| Consulta de conciliación | 5 s por consulta | `consulta_fallida`, la propuesta sigue en su estado |
| Ventana de conciliación | 600 s con espera creciente (5 s, 15 s, 45 s, 2 min, 5 min) | `requiere_revision` |
| Espera de `pendiente_proveedor` | Hasta `expira_en` más 120 s de margen (propuesto), consultando cada 30 s | Consulta final; si sigue pendiente, `requiere_revision` |
| Pombo arma la propuesta | 2,5 s (2500 ms, valor inicial de BK-23, **provisional**: se ajusta en pruebas con `POMBO_TIMEOUT_MS`, OQ-16), contados desde que el backend le envía el turno al modelo hasta que responde. No incluye lo que tarda el niño en escribir ni su conexión | Pombo cambia al respaldo de plantillas (`MockFallbackAdapter`, BK-23), que devuelve la misma salida validada. Si también falla, error `pombo_no_disponible` al niño y no se crea propuesta |
| Pombo redacta una explicación | 2,5 s (BK-23) | Se usa una **plantilla** (`origen_texto: plantilla`). La decisión nunca espera al LLM |
| Retención de claves de idempotencia | 72 h | Después, una clave repetida se trata como nueva (y el riesgo `posible_duplicado` la vigila) |

Reglas de expiración:

- `expira_en = solicitada_en + ttl`. Se fija al crear la solicitud, en UTC, y no se extiende. Quien necesita más tiempo envía una propuesta nueva.
- El reloj válido es el del servidor. Los contadores de las apps son solo visuales.
- El límite es exclusivo: una decisión recibida en `expira_en` o después está vencida.
- **Expiración perezosa:** además del planificador, cada lectura o decisión sobre una aprobación comprueba el vencimiento y aplica la transición antes de responder. Así no depende de que el planificador haya corrido.
- Una aprobación llegada después de expirar responde 410 `aprobacion_expirada` y no cambia nada.

## 5. Idempotencia

| Nivel | Clave | Alcance | Comportamiento |
|---|---|---|---|
| Crear propuesta (API) | Cabecera `Idempotency-Key`, igual a `idempotency_key` del cuerpo. 16 a 64 caracteres | `(billetera_id, clave)` | Misma clave y mismo contenido: devuelve el resultado guardado con `replayed: true`. Misma clave y contenido distinto: 422 `idempotency_key_reuse`. Misma clave en curso: 409 `propuesta_en_proceso` con `Retry-After` |
| Propuesta de Pombo | Derivada por el backend del identificador del turno de conversación | El turno | Un reintento del LLM no duplica la propuesta |
| Propuesta de cobro | `cobro_` más el identificador del evento del proveedor | El evento | Un evento entregado dos veces crea una sola propuesta |
| Decisión del titular | `aprobacion_id` | La aprobación | La primera decisión gana. La misma decisión repetida por el mismo actor devuelve 200 con `replayed`. Una decisión contraria devuelve 409 `ya_decidida` |
| Ejecución | `bk-exec-{propuesta_id}` | La propuesta | Una sola operación lógica por propuesta. Los reintentos suben `intento` y **reusan la clave**. La clave es interna y no viaja a Belo: Belo deriva su idempotencia de la transacción cotizada, así que el adaptador guarda `referencia_proveedor` (el transactionId de la cotización) **antes** de confirmar y un reintento solo repite el confirm de esa misma cotización |
| Tarjeta | `bk-card-{billetera_id}-{evento_id}` | El evento de riesgo o pedido | Congelar dos veces es seguro (`ya_aplicado`) |
| Transiciones del orquestador y planificador | Compare-and-set sobre `estado` | La propuesta | Ejecutar un trabajo dos veces no cambia nada la segunda vez |
| Notificaciones | `evento_id` de auditoría | El evento | Entrega al menos una vez. El cliente descarta duplicados |

`hash_solicitud` (para detectar contenido distinto con la misma clave) es el SHA-256 del cuerpo canónico (claves ordenadas, UTF-8, sin espacios). `hash_propuesta` es distinto: cubre solo lo que el titular ve y aprueba (billetera, tipo, monto, categoría, recurrente, comercio, contraparte).

Duplicado semántico: mismo monto y comercio en la misma billetera dentro de 60 s con claves distintas suma la señal `posible_duplicado`. No bloquea por sí sola.

## 6. Guardia de ejecución

Antes de cada solicitud de ejecución (cotizar o confirmar), el orquestador comprueba **todo** lo siguiente. Si algo falla, la propuesta pasa a `bloqueada`, se libera la reserva y se escribe un evento de alerta. Es la defensa que impide que un fallo de otro componente mueva dinero.

1. Estado de la propuesta en `reservada` (cotizar), `ejecutando` (confirmar la cotización recién recibida), o `incierta` para un reintento del mismo confirm.
2. Existe una decisión con `resultado_final = PERMITIR`. Si la propuesta pasó por aprobación, es la decisión de reevaluación, con `aprobacion_id` de una aprobación `aprobada`.
3. `hash_propuesta` de la decisión y de la aprobación coincide con el recalculado de la propuesta guardada.
4. La reserva existe y su monto es igual al de la propuesta.
5. La billetera está `activa`.
6. La clave a enviar es `bk-exec-{propuesta_id}` y no hay otra ejecución `ejecutada` para esa propuesta.
7. Para confirmar: la cotización guardada tiene el mismo `monto` que la propuesta, no venció (`expira_en`) y su `referencia_proveedor` es la que se envía. Si el monto difiere, no se confirma: la propuesta pasa a `fallida`, se libera la reserva y hace falta una propuesta nueva (cambia `hash_propuesta`, así que vuelve a pasar por el motor y, si corresponde, por el titular).
8. Con el proveedor real, la operación está en la lista permitida del adaptador (`04-contratos.md` sección 4): solo `transferir` por belotag.
9. El origen de la llamada es el orquestador (no un componente de la frontera F1 o F2).

## 7. Concurrencia

- El libro mayor usa versión optimista: una reserva falla si `saldo.version` cambió y el saldo ya no alcanza. Se reevalúa una vez.
- Cada cambio de estado escribe su evento de auditoría en la misma transacción (patrón outbox para notificaciones).
- La auditoría usa `secuencia` por familia sin huecos y un hash encadenado para detectar manipulación.
