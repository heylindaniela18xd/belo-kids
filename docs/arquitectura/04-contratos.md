# 04. Contratos internos, interacciones y errores

Parte de BK-6. Los esquemas viven en `contracts/v1/` (JSON Schema 2020-12) y todos los ejemplos son sintéticos. El comando `contracts/scripts/validar-contratos.mjs` los valida (ver `README.md`).

## 1. Índice de esquemas

| Esquema | Qué describe | Productor | Ejemplos |
|---|---|---|---|
| `comun.schema.json` | Tipos compartidos: `id`, `monto`, `timestamp_utc`, `hash_sha256`, `actor`, tokens de decisión, estados, categorías, códigos y clases de motivo | Todos | (usado por los demás) |
| `politica.schema.json` | Reglas de gasto que configura el titular (spec 7.6): límites por compra y por período, categorías bloqueadas o permitidas, comercios bloqueados, contactos P2P aprobados, horario bloqueado, ahorro automático. Versionada; la decisión cita la versión en `version_reglas` | Titular o cotutor con permiso, vía API | `politica-santi` |
| `propuesta.schema.json` | Pedido de movimiento de dinero, inmutable una vez creada | Pombo (a partir del pedido del niño o por iniciativa propia), evento de cobro, planificador | `propuesta-compra-permitida`, `propuesta-compra-con-aprobacion`, `propuesta-cobro-sospechoso` |
| `decision.schema.json` | Resultado del motor y del detector, inicial o de reevaluación | Orquestador | `decision-permitir`, `decision-pedir-aprobacion`, `decision-reevaluacion-ok`, `decision-reevaluacion-saldo-cambio`, `decision-bloqueo-riesgo-alto` |
| `aprobacion.schema.json` | Solicitud al titular y su resultado | Servicio de aprobaciones | `aprobacion-pendiente`, `aprobacion-aprobada`, `aprobacion-expirada` |
| `saldo.schema.json` | Saldo, reservas y períodos con versión | Libro mayor | `saldo-antes-del-pase`, `saldo-con-reserva-del-pase`, `saldo-tras-cambio-externo` |
| `auditoria.schema.json` | Evento de auditoría encadenado | Registro de auditoría | `auditoria-recorrido-pase` (13 eventos) |
| `ejecucion.schema.json` | Contrato del adaptador al proveedor (lo consume BK-7): solicitud en dos fases (cotizar y confirmar), cotización, resultado (incluido `pendiente_proveedor`), consulta por `referencia_proveedor`, tarjeta (solo simulador) | Orquestador y adaptador | diez archivos `ejecucion-*` |
| `pombo-output.schema.json` | Salida única de Pombo (`PomboOutput`, BK-23 y D17) para interpretación, explicación y revisión de cobro | Pombo (F2) o su respaldo de plantillas | `pombo-propuesta-pase`, `pombo-propuesta-p2p`, `pombo-pedir-datos` |

### Reglas de versión

- Todos los objetos llevan `schema_version` con valor fijo (`"1.1.0"`) y `additionalProperties: false`. Política admite además `1.2.0` desde BK-43. Un campo desconocido se rechaza, no se ignora. Excepción: `PomboOutput` no lleva `schema_version` porque lo produce el modelo; su versión la fija el manifest del prompt y se registra en el payload de auditoría.
- BK-43 (autorizado por el usuario): `politica-1.2.schema.json` publica la revisión menor con `voz_pombo_habilitada?: boolean`. El validador canónico de política admite 1.1 sin ese campo y 1.2; el campo exige 1.2. Ausente significa apagado, sin migrar políticas históricas. Solo el titular cambia el permiso; se crea una nueva versión de política y se conserva el resto de las reglas. Motor, saldos, aprobaciones y libro mayor no consumen la opción.
- Historial: 1.0.0 es la primera versión. 1.1.0 (BK-8): mensaje `cotizacion` y fases en `solicitud_ejecucion`, operaciones internas en lugar de nombres del proveedor, resultado y estado `pendiente_proveedor`, consulta por `referencia_proveedor`, `comision` opcional en resultado y auditoría, motivos de rechazo del proveedor, y `pombo-output.schema.json`. Como los consumidores todavía no existen, se cambia en el lugar y no se publica un archivo paralelo.
- Cambio compatible (campo opcional nuevo, valor nuevo de enum que los consumidores toleran): sube el menor y se publica un archivo nuevo (`v1/` conserva la línea mayor, el `$id` incluye la versión mayor). Cambio incompatible: carpeta `v2/`.
- Los consumidores deben rechazar versiones mayores desconocidas y registrar el rechazo en auditoría.
- Todo ejemplo nuevo entra al validador y todo cambio de esquema se prueba con sus ejemplos y contraejemplos.

### Convenciones de datos

| Tema | Regla |
|---|---|
| Dinero | Objeto `monto`: `unidades_menores` (entero), `exponente` (entero), `moneda` (ISO 4217). Nunca decimales ni flotantes. Ejemplo: 45.000 ARS es `{"unidades_menores": 4500000, "exponente": 2, "moneda": "ARS"}` |
| Moneda | Una sola moneda de cuenta por billetera. Comparar o sumar montos de monedas distintas es un error de validación. Un precio en otra moneda viaja en `precio_original` con `tipo_cambio`, informativo (pregunta abierta OQ-1) |
| Tiempo | UTC con `Z` y milisegundos (`2026-11-27T19:10:03.400Z`). Los períodos se calculan en la zona horaria IANA de la familia (pregunta abierta OQ-2) |
| Identificadores | Cadenas de 3 a 64 caracteres `[A-Za-z0-9_]`, con prefijo de tipo por legibilidad (`fam_`, `kid_`, `prop_`, `dec_`, `apr_`, `aud_`, `usr_`), que no es una garantía |
| Texto libre | `contexto` y comentarios son datos no confiables: no cambian ninguna decisión, no se interpretan como instrucciones y se escapan al mostrarlos |
| Textos de Pombo | `explicacion` y `explicacion_pombo` son comentario. La fuente de verdad es `accion`, `motivos` y los estados |
| Montos del proveedor real | Belo usa cadenas decimales (`"1500.00"`) con `decimals` por moneda, y `ARGt` para pesos. El adaptador las convierte a `monto` entero sin pasar por flotantes (D10) y mapea `ARGt` a `ARS`. Una cadena con más decimales que el exponente es respuesta inválida del proveedor |

### Canonicalización y hash

- Forma canónica: JSON UTF-8 sin espacios, claves ordenadas alfabéticamente en todos los niveles, listas en su orden, enteros sin ceros a la izquierda.
- `hash_propuesta` = SHA-256 (hex) de la forma canónica del objeto con solo las claves presentes de: `billetera_id`, `tipo`, `monto`, `categoria`, `recurrente`, `comercio`, `contraparte`. Une la decisión y la aprobación a lo que el titular vio. Si cambia cualquiera de esos campos es otra propuesta.
- Hash de auditoría = SHA-256 de la forma canónica del evento sin el campo `hash`. `hash_previo` es el `hash` del evento anterior de la misma familia (`null` solo en el primero). La `secuencia` sube de uno en uno sin huecos.
- El validador recalcula ambos hashes sobre los ejemplos, así que un implementador puede usarlos como vectores de prueba.

### Catálogo de acciones de auditoría

| Grupo | Acciones |
|---|---|
| Propuesta | `propuesta_recibida`, `propuesta_rechazada_por_validacion` |
| Decisión | `evaluacion_motor`, `evaluacion_riesgo`, `decision_emitida`, `reevaluacion_emitida`, `revision_padres_solicitada` |
| Aprobación | `aprobacion_solicitada`, `notificacion_encolada`, `aprobacion_decidida`, `aprobacion_expirada`, `aprobacion_cancelada` |
| Fondos | `reserva_creada`, `reserva_liberada` |
| Ejecución | `ejecucion_solicitada`, `cotizacion_recibida`, `ejecucion_pendiente`, `ejecucion_confirmada`, `ejecucion_rechazada`, `ejecucion_incierta`, `conciliacion_resuelta`, `conciliacion_agotada`, `resolucion_manual`, `cobro_registrado` |
| Billetera y tarjeta | `billetera_congelada`, `billetera_descongelada`, `tarjeta_gestionada` |
| Otros | `explicacion_generada`, `regla_modificada` |

Cada transición de estado escribe un evento con `de_estado` y `a_estado`. Los eventos de decisión guardan los `motivos` completos (código, clase, descripción) para poder explicar "por qué" sin releer reglas que pueden haber cambiado (`version_reglas` en la decisión).

## 2. Catálogo de interacciones

Columnas: **Productor** quien envía, **Consumidor** quien recibe, **Datos mínimos** lo que debe llevar, **Error**. Todas las llamadas síncronas devuelven el sobre de error de la sección 3. Las fronteras F1 a F4 son las de `01-arquitectura.md`.

| # | Interacción | Productor | Consumidor | Datos mínimos | Respuesta de error |
|---|---|---|---|---|---|
| 1 | Mensaje del niño a Pombo | App Kids (F1) | API (`POST /v1/solicitudes`) | Cabecera `Idempotency-Key`; `billetera_id`, `turno_id`, `texto` (máximo 280 caracteres) y pistas opcionales del formulario de la app Kids: `monto` (entero en unidades menores), `categoria` (lista de `comun.schema.json`) y `comercio` (máximo 80 caracteres). Las pistas se le pasan a Pombo junto al texto y no son una propuesta: la arma Pombo (punto 3) y el motor evalúa esa propuesta, no las pistas. Así sirven tanto el formulario de tres pasos del prototipo como un chat. El backend completa `familia_id`, `solicitada_por` y el rango de edad a partir de la sesión | 400 `idempotency_key_requerida`, 401 `no_autenticado`, 403 `sin_permiso`, 404 `billetera_no_encontrada`, 409 `propuesta_en_proceso`, 422 `validacion_esquema` o `idempotency_key_reuse`, 429 `rate_limited` |
| 2 | Resultado al niño | API | App Kids | `propuesta_id`, `estado`, `resultado_final`, `motivos` (códigos y clase), `explicacion` opcional. Nunca el puntaje de riesgo ni las señales | Si falla la entrega, el cliente reconsulta `GET /propuestas/{id}`. No hay estado perdido |
| 3 | Propuesta armada por Pombo | Orquestador envía a Pombo (F2) el turno, las pistas del formulario si las hay, la agenda de contactos y el rango de edad; Pombo responde al orquestador con `PomboOutput` (`contracts/v1/pombo-output.schema.json`) | Orquestador (vía API interna) | El orquestador valida `PomboOutput` contra su esquema y, si trae `propuesta`, la traduce a `propuesta.schema.json` según la sección 2.1: `billetera_id`, `tipo`, `monto` en unidades menores, `categoria`, `recurrente`, `comercio` o `contraparte`, `turno_id`. El backend completa `propuesta_id` y `creada_en`. `origen: nino` si responde a un pedido del niño, `origen: pombo` si es una sugerencia propia | Salida inválida: 422 `validacion_esquema` y Pombo pide los datos al niño. Timeout de 2,5 s o error de red: respaldo de plantillas (`MockFallbackAdapter`); si también falla, 503 `pombo_no_disponible` |
| 4 | Evento de cobro | Proveedor (F4) vía adaptador | Orquestador | `evento_id` del proveedor, `billetera_id`, `monto`, `comercio`, `ocurrido_en`, `referencia_proveedor`. Se transforma en propuesta con `origen: cobro` | Evento inválido: se guarda en cuarentena y se audita `propuesta_rechazada_por_validacion`. El proveedor recibe 2xx para que no reintente sin fin |
| 5 | Evaluar reglas | Orquestador | Motor de reglas | `propuesta`, `saldo` (con `version`), períodos, reglas vigentes (`version_reglas`), `momento` | Error interno `motor_no_disponible`: resultado `BLOQUEAR` por defecto seguro, propuesta `bloqueada` con motivo `error_interno`, alerta |
| 6 | Evaluar riesgo | Orquestador | Detector de riesgo | `propuesta`, historial resumido de la billetera, hora local | Si falla, se usa riesgo medio (sube a `PEDIR_APROBACION`) y se audita. Nunca se omite el detector |
| 7 | Pedir aprobación | Orquestador | Servicio de aprobaciones | `propuesta_id`, `hash_propuesta`, `ttl_aprobacion_segundos`, destinatarios (`notificada_a`), datos mostrables | 409 `billetera_congelada` si la billetera cambió de estado. Si falla la notificación, se reintenta (outbox) y la aprobación sigue vigente |
| 8 | Explicación para el padre o el niño | Orquestador | Pombo (F2) | Solo motivos y datos ya filtrados: monto, comercio, categoría, motivos, saldo disponible. Sin tokens ni identificadores internos. Respuesta: `PomboOutput`; se usan `mensaje_padre` o `mensaje_nino` (sección 2.1) | Timeout de 2,5 s (BK-23): se usa plantilla (`origen_texto: plantilla`). La decisión no se retrasa |
| 9 | Decisión del titular | App Padre (F1) | API | `aprobacion_id`, `resultado` (`aprobar` o `rechazar`), `hash_propuesta` que la app mostró, `canal`, `comentario` opcional. El actor sale de la sesión | 401, 403 `sin_permiso` (rol distinto de padre o cotutor), 404, 409 `ya_decidida`, 409 `hash_no_coincide`, 409 `billetera_congelada`, 410 `aprobacion_expirada` |
| 10 | Reevaluar tras aprobar | Orquestador | Motor y detector | Misma entrada que el punto 5 con `momento: reevaluacion_post_aprobacion`, `aprobacion_id`, saldo actual. Ver `02-flujos.md` F4 | Mismas reglas que 5 y 6 |
| 11 | Reservar fondos | Orquestador | Libro mayor | `billetera_id`, `propuesta_id`, `monto`, `saldo_version_esperada` | `saldo_cambiado` (reintento único con reevaluación), `saldo_insuficiente` (propuesta `bloqueada`, motivo `saldo_insuficiente`) |
| 12 | Ejecutar | Orquestador (tras la guardia) | Adaptador | `solicitud_ejecucion` con `operacion` interna (`transferir` o `pagar_comercio`), `fase`, `clave_idempotencia` `bk-exec-{propuesta_id}`, `referencia_externa` (el `propuesta_id`), `propuesta_id`, `billetera_id`, `monto`, `comercio` o `contraparte` (obligatoria con `transferir`), `intento`, `plazo_ms`. Primero `fase: cotizar`, que responde un mensaje `cotizacion` (`referencia_proveedor`, `monto`, `comision`, `debits`, `expira_en`); el orquestador la guarda y, si el monto coincide, envía `fase: confirmar` con esa `referencia_proveedor` | Resultado `rechazado` (definitivo), `pendiente_proveedor` (con `causa_pendiente` y `expira_en`), `incierto` (con `reintentable`) o error de transporte que se trata como `incierto`. Cotización con otro monto: no se confirma y la propuesta pasa a `fallida` |
| 13 | Consultar operación | Orquestador | Adaptador | `consulta_referencia` con `operacion: consultar_operacion`, `referencia_proveedor` (obligatoria con el adaptador real), `referencia_externa`, `billetera_id`, `desde`, `plazo_ms` | `consulta_fallida`: la propuesta sigue en su estado y se reintenta con espera creciente |
| 14 | Gestionar tarjeta (solo simulador) | Orquestador | Adaptador | `solicitud_tarjeta`: `operacion: gestionar_tarjeta`, `accion` (`emitir_virtual`, `congelar`, `descongelar`), `billetera_id`, `motivo`, `clave_idempotencia` `bk-card-{billetera_id}-{evento_id}`. Sin respaldo real: una cuenta personal de Belo no tiene tarjetas | `incierto`: se reintenta con la misma clave. Por dentro la billetera ya está `congelada`. Con el adaptador real no se llama |
| 15 | Escribir auditoría | Orquestador y cada servicio | Registro de auditoría | Evento completo de `auditoria.schema.json` sin `secuencia`, `hash_previo` ni `hash` (los asigna el registro) en la misma transacción del cambio | Si no se puede escribir, el cambio de estado no se confirma (falla cerrado) |
| 16 | Consulta de Pombo | Pombo (F2) | API de lectura | Token de sesión del usuario que conversa, `billetera_id`, tipo de consulta (`saldo`, `historial`, `limites`, `estado_propuesta`). Solo lectura, filtrado por rol | 403 `sin_permiso`, 404 `billetera_no_encontrada`. Pombo responde que no puede ver ese dato, no inventa |
| 17 | Expiraciones y reanudación | Planificador | Orquestador | `propuesta_id` o `aprobacion_id` y `reloj_servidor` | Idempotente: repetir el trabajo no cambia nada (compare-and-set sobre el estado) |
| 18 | Notificaciones | Orquestador (outbox) | Servicio de notificaciones | `evento_id`, destinatario, plantilla, datos mostrables | Entrega al menos una vez. El cliente descarta duplicados por `evento_id` |
| 19 | Congelar billetera | Orquestador (alto riesgo) o API (pedido de titular o cotutor) | Orquestador y adaptador | `billetera_id`, `motivo`, `solicitado_por` | 403 `sin_permiso` para otros roles. Repetir es seguro (`ya_aplicado`) |
| 20 | Revisión de cobro por Pombo | Orquestador | Pombo (F2) | `propuesta_id`, monto, comercio, categoría, hora local, resumen de reglas vigentes y la decisión ya tomada. Respuesta: `PomboOutput` de BK-23; solo se usa `alerta_riesgo` (sección 2.1) | Timeout de 2,5 s: revisión con el respaldo de plantillas. Respuesta inválida o fallo del respaldo: no se escala y se audita. Pombo solo puede agregar `revision_padres`; si intenta otra cosa, se descarta |

### 2.1 Salida de Pombo (`PomboOutput`) y cómo entra al backend

BK-23 decidió el contrato de salida del LLM (`PomboOutput`), el proveedor detrás de `PomboProvider` (`POMBO_PROVIDER`, `POMBO_MODEL`), un tiempo máximo inicial de 2500 ms (`POMBO_TIMEOUT_MS`, provisional: se ajusta al probar, OQ-16) y el respaldo `MockFallbackAdapter` (`POMBO_FORCE_MOCK`). BK-6 lo adopta como **único contrato de frontera** con Pombo (zona F2, D17) y lo versiona en `contracts/v1/pombo-output.schema.json`, que cubre el validador. Las copias de `evals/pombo` (BK-18) y `prompts/pombo` (BK-22) se reemplazan por esta cuando cambia. La regla de fondo no cambia: Pombo sugiere, el motor decide.

Las tres tareas de Pombo devuelven la misma forma y el backend usa partes distintas de cada una:

| Tarea | Interacción | Qué usa el backend |
|---|---|---|
| Interpretación del pedido | 3 | `decision_sugerida` (solo para auditar y para saber si hay propuesta), `propuesta`, `datos_faltantes`, `alerta_riesgo`. `mensaje_nino` es solo el acuse del turno ("anoté tu pedido"): todavía no hay decisión y no puede anticiparla |
| Explicación de la decisión | 8 | `mensaje_nino` o `mensaje_padre`, que van a `explicacion.para_nino` y `explicacion.para_padre` de la auditoría. Son los textos finales de F1 y F2 |
| Revisión de cobro | 20 | Solo `alerta_riesgo` |

| Campo de `PomboOutput` | Qué hace el backend |
|---|---|
| `decision_sugerida` = `PEDIR_DATOS` | No se crea propuesta. Pombo le pregunta al niño lo que falta (`datos_faltantes`) en el mismo turno |
| `decision_sugerida` = `INFORMATIVA` o `RECHAZAR_FUERA_DE_ALCANCE` | No se crea propuesta. Es una respuesta de conversación (saldo, consejo o pedido fuera de alcance) |
| `decision_sugerida` = `PERMITIR`, `PEDIR_APROBACION` o `BLOQUEAR` | Si trae `propuesta`, se crea la propuesta y se evalúa con el motor como cualquier otra. La sugerencia se audita para comparar, pero el motor no la lee y nunca baja ni sube el resultado |
| `propuesta.monto` (número en unidades mayores) | Se convierte a entero en unidades menores con el `exponente` y la `moneda` de la billetera (por ejemplo 45000 ARS pasa a 4500000; el validador lo comprueba contra `propuesta-compra-con-aprobacion`). Si tiene más decimales que el exponente, es salida inválida |
| `propuesta.comercio`, `categoria`, `concepto` | `comercio.nombre`, `categoria` (lista de `comun.schema.json`) y `contexto.solicitud_nino` |
| `propuesta.tipo`, `recurrente`, `contraparte` (opcionales, agregados por BK-6) | `tipo` (sin él, `compra`; Pombo nunca propone `mesada` ni `ahorro_meta`), `recurrente` (sin él, `false`) y `contraparte`, obligatoria con `transferencia_p2p`. Sin estos campos la forma de BK-23 no puede expresar un envío P2P ni una suscripción. `contacto_id` sale de la agenda que el backend le pasa a Pombo |
| `alerta_riesgo` (`es_sospechoso`, `score`, `motivo`) | Solo puede escalar: si `es_sospechoso` es verdadero, se agrega `revision_padres` (D16) y la señal entra al detector como un dato más. Nunca baja el riesgo ni cambia el resultado del motor |
| `mensaje_nino`, `mensaje_padre` | Textos (`origen_texto: llm`, o `plantilla` si respondió el respaldo). Se muestran escapados y no influyen en la decisión |

Un `PomboOutput` que no valida contra su esquema se trata como respuesta inválida (punto 3). El respaldo de plantillas devuelve la misma forma, así que el backend no distingue el camino salvo por `origen_texto`.

**Salidas del PR #1 (`prompts/pombo/v1`).** Los prompts ya devuelven `PomboOutput`, pero con la forma de BK-23: sin `tipo`, `recurrente` ni `contraparte`, y sin recibir la agenda de contactos. Hasta que BK-22 adopte esta copia y reciba la agenda, Pombo no puede expresar un envío P2P ni una suscripción: el orquestador no ofrece envíos P2P desde Pombo y un pedido P2P se responde con `PEDIR_DATOS` o `RECHAZAR_FUERA_DE_ALCANCE`, nunca como `compra`. Cuando BK-22 reemplace su copia por esta, la regla desaparece.

### Qué puede consultar Pombo (punto 16) y qué ejecuta el backend

| Pombo puede | Pombo no puede |
|---|---|
| Leer saldo, historial, límites y estado de una propuesta, con el rol de quien conversa | Crear, aprobar, rechazar, cancelar o ejecutar nada por sí mismo. Una propuesta armada por Pombo pasa por el punto 3 como cualquier otra |
| Redactar explicaciones y consejos de ahorro | Cambiar reglas, límites, umbrales o el estado de la billetera |
| Armar una propuesta con los datos que dijo el niño | Ver el puntaje o las señales de riesgo, las claves, ni datos de otras familias |

Solo el backend (orquestador, adaptador y libro mayor) reserva, debita, libera, congela, llama al proveedor y escribe auditoría.

## 3. Sobre de error

Toda respuesta de error HTTP usa el mismo cuerpo. El `codigo` es estable y es el que usan clientes y pruebas; el `mensaje` es para personas y puede cambiar.

```json
{
  "error": {
    "codigo": "aprobacion_expirada",
    "mensaje": "La solicitud venció y no se puede aprobar. Pedí una nueva.",
    "reintentable": false,
    "detalle": { "aprobacion_id": "apr_pase_santi_exp", "expira_en": "2026-11-27T19:40:00.400Z" }
  }
}
```

Para entregas asíncronas (adaptador, notificaciones) el mismo objeto `error` viaja dentro del mensaje.

| Código | HTTP | Cuándo | ¿Reintentable? |
|---|---|---|---|
| `validacion_esquema` | 422 | El cuerpo no cumple el esquema. `detalle` lista las rutas inválidas | No, hay que corregir |
| `no_autenticado` | 401 | Sesión ausente o vencida | Tras iniciar sesión |
| `sin_permiso` | 403 | El rol no puede hacer la acción (por ejemplo niño intentando aprobar) | No |
| `billetera_no_encontrada` | 404 | No existe o no es de la familia del usuario (no se distingue) | No |
| `idempotency_key_requerida` | 400 | Falta la cabecera o no coincide con el cuerpo | No, hay que corregir |
| `idempotency_key_reuse` | 422 | Misma clave con contenido distinto | No, hay que usar otra clave |
| `propuesta_en_proceso` | 409 | Misma clave y contenido, todavía procesándose. Lleva `Retry-After` | Sí, esperando |
| `ya_decidida` | 409 | La aprobación ya tiene otra decisión | No |
| `aprobacion_expirada` | 410 | Pasó `expira_en` | No, hay que crear otra propuesta |
| `billetera_congelada` | 409 | La billetera está congelada | Tras descongelar |
| `hash_no_coincide` | 409 | La decisión se refiere a datos distintos de los de la propuesta | No, se vuelve a cargar la solicitud |
| `saldo_cambiado` | 409 (interno) | `saldo.version` cambió entre lectura y reserva | Sí, una vez con reevaluación |
| `saldo_insuficiente` | 409 (interno) | La reserva no cabe | No |
| `proveedor_no_disponible` | 503 | El adaptador no pudo hablar con el proveedor | Sí, con la misma clave |
| `pombo_no_disponible` | 503 | Pombo no respondió a tiempo | Sí |
| `rate_limited` | 429 | Demasiadas solicitudes. Lleva `Retry-After` | Sí, esperando |
| `error_interno` | 500 | Falla inesperada. No se muestra detalle al cliente | Sí, con la misma clave |

`error_interno` y los fallos de motor o detector nunca producen `PERMITIR`: el comportamiento por defecto ante una falla es bloquear o pedir aprobación, y siempre se audita.

## 4. Adaptador: operaciones internas y su mapeo al proveedor

El contrato `ejecucion.schema.json` usa nombres internos. El nombre real de cada herramienta del proveedor vive en la configuración del adaptador (formato a definir en BK-7), nunca en los mensajes. Mapeo verificado en BK-8 (Fase B, solo lectura):

| Operación interna | Simulador | Belo real |
|---|---|---|
| `transferir`, fase `cotizar` | Cotización con comisión cero y vencimiento | `belo_preview_transfer` con `addressType: BELOTAG` hacia el belotag del contacto. No debita |
| `transferir`, fase `confirmar` | Confirma directo o, en modo opcional, simula la espera de aprobación de 15 min | `belo_confirm_transfer` sobre esa cotización. Devuelve `awaiting_approval`, `pending`, `success` o `failed`, o el error `approval_required` con un enlace de Belo |
| `pagar_comercio` | Cotizar y confirmar | Sin equivalente. Solo simulador, sin respaldo real |
| `consultar_operacion` | Busca por `referencia_proveedor` o por `referencia_externa` | `belo_get_transaction` con el transactionId guardado al cotizar |
| `gestionar_tarjeta` | Emitir, congelar, descongelar | Sin equivalente para una cuenta personal. Solo simulador, sin respaldo real |

**Lista permitida del adaptador real.** Transferencia por belotag (`belo_preview_transfer` con `BELOTAG` y su confirm) y, solo como operación directa del titular y con `BELO_SWAP_ENABLED=true`, conversión de moneda entre los pares de `BELO_ALLOWED_SWAPS` (`belo_preview_swap` y `belo_confirm_swap`). Esta conversión la decidió el 2026-11-28 el titular de la cuenta Belo de prueba, autor de este PR (cuenta de GitHub `SrGasho`), con los controles de `docs/decisiones/0002-conversion-moneda-titular.md`; su pasarela todavía no está implementada. Nada on-chain ni retiro pix: el adaptador rechaza cualquier otra operación con `operacion_invalida` antes de llamar al proveedor. Tarjeta y cobros con tarjeta (F3) quedan solo en el simulador.

**Momentos de Belo real en la demo (PR #3, BK-32), fuera de la máquina de estados del niño.**

- *Saldo del titular.* Es una consulta de solo lectura de la cuenta real del adulto (`belo_get_balances`) que el backend hace para la app Padre, fuera del adaptador de ejecución, y se muestra separada de la billetera de Santi. No pasa por la pasarela de lectura de Pombo (`LEC`, que solo ve la billetera del niño), no entra en el libro mayor y no es una fila de la tabla de arriba.
- *Transferencia del titular.* Es una operación del titular, no del niño: él elige destinatario y monto. No nace de una propuesta, no pasa por motor, aprobación, reserva ni guardia, no usa `solicitud_ejecucion` y no toca la billetera del niño. La llama el orquestador, que sigue siendo el único que habla con el adaptador (D1), con la misma configuración y lista permitida del adaptador real: cotiza con `belo_preview_transfer` (`BELOTAG`), el titular aprueba esa cotización en la app, se guarda el transactionId antes del confirm, se confirma y se concilia con `belo_get_transaction`, con las mismas reglas de `pendiente_proveedor`, OQ-17 y OQ-18. Una cotización o un confirm enviado no equivale a dinero movido. Su registro de auditoría (acciones y forma) lo fija BK-7 junto con BK-32.
- *Conversión del titular.* Operación directa del titular, con las mismas garantías que la transferencia y los controles de la ADR 0002: lista de pares y topes, una por día, fallo cerrado y comparación del precio final con el aprobado.

**Cómo se traducen los estados de Belo.**

| Belo | `resultado_ejecucion` o `hallazgo` |
|---|---|
| `success` | `confirmado` o `encontrada_confirmada` |
| `pending` **tras un confirm enviado** | `pendiente_proveedor`, `causa_pendiente: liquidacion`, o `encontrada_pendiente`. Antes del confirm, `pending` es una cotización sin confirmar (ver más abajo) |
| `awaiting_approval` (`approval: awaiting`) | `pendiente_proveedor`, `causa_pendiente: aprobacion_titular`, `expira_en` de `approvalExpiresAt`, o `encontrada_pendiente` |
| Error `approval_required` del confirm, con enlace de Belo | `pendiente_proveedor`, `causa_pendiente: aprobacion_titular`, `expira_en` tomado del texto del error ("The link expires at …"; se observaron unos 15 min desde el confirm). No es un fallo: no se ejecutó nada y se espera la decisión del titular. Mientras tanto, el adaptador guarda su propio estado de enlace pendiente: no se observó qué devuelve `belo_get_transaction` en ese intervalo |
| `failed` con `approval: rejected` | `rechazado`, `aprobacion_proveedor_rechazada` |
| `failed` con `approval: expired` | `rechazado`, `aprobacion_proveedor_vencida` |
| `failed` por otra causa | `rechazado` con el motivo que corresponda (`fondos_insuficientes_proveedor`, `limite_proveedor`, `sin_permiso_proveedor`, `operacion_invalida`) |
| Sin respuesta, corte o error 5xx tras confirmar | `incierto` con la `referencia_proveedor` ya guardada |

**Canales de aprobación en Belo (observado en dos operaciones el 2026-11-28; OQ-18).** En las dos operaciones el confirm no ejecutó nada por sí solo: pidió la aprobación del titular. La descripción de las herramientas `belo_confirm_*` anuncia dos canales: (a) `awaiting_approval` con `approvalExpiresAt`, con aprobación desde la notificación en la app de Belo; o (b) el error `approval_required` con un enlace de Belo, donde el titular revisa la operación con precio actualizado, pide un código por correo y confirma. **Solo se observó el canal (b);** el (a) se conoce por la descripción y queda por verificar (PB-6). El adaptador reconoce `approval_required`, toma la URL y el vencimiento del texto y no lo trata como fallo. **`approval: null` no prueba que faltó la aprobación:** después de aprobar por enlace, `belo_get_transaction` devolvió `success` con `approval: null`. Que ese campo describa solo el canal (a) es una inferencia. El backend sabe que hubo aprobación porque recibió `awaiting_approval` o `approval_required`, no por ese campo.

**Manejo del enlace de aprobación.** Es el vehículo de una aprobación de dinero y llega como texto libre de un error, así que se trata como dato no confiable:
- Se acepta solo si hay exactamente una línea con `https://bifrost.belo.app/oauth/consent/transactions/<uuid>`; si no, el resultado es `incierto` y no se muestra ningún enlace.
- Se muestra solo al titular autenticado, en la app Padre.
- No se guarda completo en auditoría, registros ni respuestas de API que no sean la del titular; basta con su vencimiento y el `transactionId`.
- Nunca llega a Pombo (I1).

**Cotización sin confirmar.** El preview y `belo_get_transaction` sobre una cotización que nunca se confirmó devolvieron `status: pending`, igual que una operación en liquidación. El adaptador distingue los casos con su propio estado:
- **Sin confirm enviado:** no consulta a Belo. Una `consultar_operacion` sobre esa referencia responde `no_encontrada`, que el contrato ya define como cotización nunca confirmada (`ejecucion.schema.json`, `respuesta_consulta.hallazgo`).
- **Tras un confirm incierto:** un `pending` es ambiguo, porque puede ser la cotización sin confirmar o el confirm aceptado en liquidación. Para desambiguar se reenvía **ese mismo** confirm antes de `expira_en`; es seguro porque Belo lo deriva de la transacción. Su respuesta (`approval_required`, `awaiting_approval`, `pending` o `success`) resuelve el caso. Pasado `expira_en`, sigue `incierta` y se concilia.

La cotización vence unos 60 segundos después del preview: la aprobación del titular en Belo Kids ocurre dentro de ese plazo o se cotiza de nuevo (OQ-17). [Fuente: observación de dos operaciones de 1 COLt el 2026-11-28, `docs/decisiones/evidencia-belo-mcp-2026-11-28.md`.]

**Idempotencia y conciliación.** La clave `bk-exec-{propuesta_id}` es interna y no viaja a Belo. Belo deriva su idempotencia de la transacción: repetir el confirm de la misma cotización es seguro, pero devuelve la respuesta original, así que el estado se lee siempre con `consultar_operacion`. Por eso el adaptador guarda `referencia_proveedor` junto a la clave antes de confirmar, reintenta solo ese confirm y nunca pide otra cotización para la misma propuesta sin conciliar antes. Belo no permite buscar por una referencia nuestra; la búsqueda por `referencia_externa` solo existe en el simulador.

**Montos y comisión.** El adaptador convierte las cadenas decimales de Belo con `decimals` y mapea `ARGt` a `ARS` (sección 1, convenciones). La comisión viaja en `cotizacion.comision`, en `resultado_ejecucion.comision` y en el campo `comision` del evento de auditoría. No se descuenta de la billetera del niño (OQ-17).

El simulador del MVP (BK-7) debe poder simular cada resultado: `confirmado`, `rechazado`, `pendiente_proveedor` (al menos como modo opcional, con vencimiento de 15 min), `incierto` y consulta fallida, con cotización y confirmación como Belo.

## 5. Cómo lo usan BK-7, BK-9 y BK-10

| Ticket | Qué consume | Qué debe respetar |
|---|---|---|
| BK-7 (proveedor y adaptador) | `ejecucion.schema.json`, sección 4 y las interacciones 12 a 14 | Cotizar y confirmar, `referencia_proveedor` guardada antes de confirmar, lista permitida del adaptador real, los cuatro resultados, cada uno con su evento de auditoría |
| BK-9 (familias, roles y billeteras) | `saldo.schema.json`, `auditoria.schema.json`, roles de `01-arquitectura.md`, `03-estados-y-politicas.md` secciones 2 y 7 | Permisos por rol, libro mayor con compare-and-set de saldo, auditoría encadenada |
| BK-10 (reglas y riesgo) | `decision.schema.json` (incluye `riesgo` y `acciones`), sección 3 de `03-estados-y-politicas.md` | Evaluar todas las reglas y registrar todos los motivos. Precedencia de severidad. El riesgo solo sube la severidad. Umbrales propuestos, a calibrar |
