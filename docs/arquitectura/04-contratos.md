# 04. Contratos internos, interacciones y errores

Parte de BK-6. Los esquemas viven en `contracts/v1/` (JSON Schema 2020-12) y todos los ejemplos son sintéticos. El comando `contracts/scripts/validar-contratos.mjs` los valida (ver `README.md`).

## 1. Índice de esquemas

| Esquema | Qué describe | Productor | Ejemplos |
|---|---|---|---|
| `comun.schema.json` | Tipos compartidos: `id`, `monto`, `timestamp_utc`, `hash_sha256`, `actor`, tokens de decisión, estados, categorías, códigos y clases de motivo | Todos | (usado por los demás) |
| `politica.schema.json` | Reglas de gasto que configura el titular (spec 7.6): límites por compra y por período, categorías y horario bloqueados, ahorro automático. Versionada; la decisión cita la versión en `version_reglas` | Titular o cotutor con permiso, vía API | `politica-santi` |
| `propuesta.schema.json` | Pedido de movimiento de dinero, inmutable una vez creada | Pombo (a partir del pedido del niño o por iniciativa propia), evento de cobro, planificador | `propuesta-compra-permitida`, `propuesta-compra-con-aprobacion`, `propuesta-cobro-sospechoso` |
| `decision.schema.json` | Resultado del motor y del detector, inicial o de reevaluación | Orquestador | `decision-permitir`, `decision-pedir-aprobacion`, `decision-reevaluacion-ok`, `decision-reevaluacion-saldo-cambio`, `decision-bloqueo-riesgo-alto` |
| `aprobacion.schema.json` | Solicitud al titular y su resultado | Servicio de aprobaciones | `aprobacion-pendiente`, `aprobacion-aprobada`, `aprobacion-expirada` |
| `saldo.schema.json` | Saldo, reservas y períodos con versión | Libro mayor | `saldo-antes-del-pase`, `saldo-con-reserva-del-pase`, `saldo-tras-cambio-externo` |
| `auditoria.schema.json` | Evento de auditoría encadenado | Registro de auditoría | `auditoria-recorrido-pase` (13 eventos) |
| `ejecucion.schema.json` | Contrato del adaptador al proveedor (lo consume BK-7): solicitud, resultado, consulta por referencia, tarjeta | Orquestador y adaptador | siete archivos `ejecucion-*` |

### Reglas de versión

- Todos los objetos llevan `schema_version` con valor fijo (`"1.0.0"`) y `additionalProperties: false`. Un campo desconocido se rechaza, no se ignora.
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

### Canonicalización y hash

- Forma canónica: JSON UTF-8 sin espacios, claves ordenadas alfabéticamente en todos los niveles, listas en su orden, enteros sin ceros a la izquierda.
- `hash_propuesta` = SHA-256 (hex) de la forma canónica del objeto con solo las claves presentes de: `billetera_id`, `tipo`, `monto`, `categoria`, `recurrente`, `comercio`, `contraparte`. Une la decisión y la aprobación a lo que el titular vio. Si cambia cualquiera de esos campos es otra propuesta.
- Hash de auditoría = SHA-256 de la forma canónica del evento sin el campo `hash`. `hash_previo` es el `hash` del evento anterior de la misma familia (`null` solo en el primero). La `secuencia` sube de uno en uno sin huecos.
- El validador recalcula ambos hashes sobre los ejemplos, así que un implementador puede usarlos como vectores de prueba.

### Catálogo de acciones de auditoría

| Grupo | Acciones |
|---|---|
| Propuesta | `propuesta_recibida`, `propuesta_rechazada_por_validacion` |
| Decisión | `evaluacion_motor`, `evaluacion_riesgo`, `decision_emitida`, `reevaluacion_emitida` |
| Aprobación | `aprobacion_solicitada`, `notificacion_encolada`, `aprobacion_decidida`, `aprobacion_expirada`, `aprobacion_cancelada` |
| Fondos | `reserva_creada`, `reserva_liberada` |
| Ejecución | `ejecucion_solicitada`, `ejecucion_confirmada`, `ejecucion_rechazada`, `ejecucion_incierta`, `conciliacion_resuelta`, `conciliacion_agotada`, `resolucion_manual` |
| Billetera y tarjeta | `billetera_congelada`, `billetera_descongelada`, `tarjeta_gestionada` |
| Otros | `explicacion_generada`, `regla_modificada` |

Cada transición de estado escribe un evento con `de_estado` y `a_estado`. Los eventos de decisión guardan los `motivos` completos (código, clase, descripción) para poder explicar "por qué" sin releer reglas que pueden haber cambiado (`version_reglas` en la decisión).

## 2. Catálogo de interacciones

Columnas: **Productor** quien envía, **Consumidor** quien recibe, **Datos mínimos** lo que debe llevar, **Error**. Todas las llamadas síncronas devuelven el sobre de error de la sección 3. Las fronteras F1 a F4 son las de `01-arquitectura.md`.

| # | Interacción | Productor | Consumidor | Datos mínimos | Respuesta de error |
|---|---|---|---|---|---|
| 1 | Mensaje del niño a Pombo | App Kids (F1) | API (`POST /v1/solicitudes`) | Cabecera `Idempotency-Key`; `billetera_id`, `turno_id`, `texto` (máximo 280 caracteres). La app Kids nunca envía una propuesta armada: la arma Pombo (punto 3). El backend completa `familia_id`, `solicitada_por` y el rango de edad a partir de la sesión | 400 `idempotency_key_requerida`, 401 `no_autenticado`, 403 `sin_permiso`, 404 `billetera_no_encontrada`, 409 `propuesta_en_proceso`, 422 `validacion_esquema` o `idempotency_key_reuse`, 429 `rate_limited` |
| 2 | Resultado al niño | API | App Kids | `propuesta_id`, `estado`, `resultado_final`, `motivos` (códigos y clase), `explicacion` opcional. Nunca el puntaje de riesgo ni las señales | Si falla la entrega, el cliente reconsulta `GET /propuestas/{id}`. No hay estado perdido |
| 3 | Propuesta armada por Pombo | Orquestador envía a Pombo (F2) el turno y el rango de edad; Pombo responde al orquestador con la salida de BK-23 (`PomboOutput`) | Orquestador (vía API interna) | El orquestador valida `PomboOutput` contra su esquema y, si trae `propuesta`, la traduce a `propuesta.schema.json` según la sección 2.1: `billetera_id`, `tipo`, `monto` en unidades menores, `categoria`, `recurrente`, `comercio` o `contraparte`, `turno_id`. El backend completa `propuesta_id` y `creada_en`. `origen: nino` si responde a un pedido del niño, `origen: pombo` si es una sugerencia propia | Salida inválida: 422 `validacion_esquema` y Pombo pide los datos al niño. Timeout de 2,5 s o error de red: respaldo de plantillas (`MockFallbackAdapter`); si también falla, 503 `pombo_no_disponible` |
| 4 | Evento de cobro | Proveedor (F4) vía adaptador | Orquestador | `evento_id` del proveedor, `billetera_id`, `monto`, `comercio`, `ocurrido_en`, `referencia_proveedor`. Se transforma en propuesta con `origen: cobro` | Evento inválido: se guarda en cuarentena y se audita `propuesta_rechazada_por_validacion`. El proveedor recibe 2xx para que no reintente sin fin |
| 5 | Evaluar reglas | Orquestador | Motor de reglas | `propuesta`, `saldo` (con `version`), períodos, reglas vigentes (`version_reglas`), `momento` | Error interno `motor_no_disponible`: resultado `BLOQUEAR` por defecto seguro, propuesta `bloqueada` con motivo `error_interno`, alerta |
| 6 | Evaluar riesgo | Orquestador | Detector de riesgo | `propuesta`, historial resumido de la billetera, hora local | Si falla, se usa riesgo medio (sube a `PEDIR_APROBACION`) y se audita. Nunca se omite el detector |
| 7 | Pedir aprobación | Orquestador | Servicio de aprobaciones | `propuesta_id`, `hash_propuesta`, `ttl_aprobacion_segundos`, destinatarios (`notificada_a`), datos mostrables | 409 `billetera_congelada` si la billetera cambió de estado. Si falla la notificación, se reintenta (outbox) y la aprobación sigue vigente |
| 8 | Explicación para el padre | Orquestador | Pombo (F2) | Solo motivos y datos ya filtrados: monto, comercio, categoría, motivos, saldo disponible. Sin tokens ni identificadores internos | Timeout de 2,5 s (BK-23): se usa plantilla (`origen_texto: plantilla`). La decisión no se retrasa |
| 9 | Decisión del titular | App Padre (F1) | API | `aprobacion_id`, `resultado` (`aprobar` o `rechazar`), `hash_propuesta` que la app mostró, `canal`, `comentario` opcional. El actor sale de la sesión | 401, 403 `sin_permiso` (rol distinto de padre o cotutor), 404, 409 `ya_decidida`, 409 `hash_no_coincide`, 409 `billetera_congelada`, 410 `aprobacion_expirada` |
| 10 | Reevaluar tras aprobar | Orquestador | Motor y detector | Misma entrada que el punto 5 con `momento: reevaluacion_post_aprobacion`, `aprobacion_id`, saldo actual. Ver `02-flujos.md` F4 | Mismas reglas que 5 y 6 |
| 11 | Reservar fondos | Orquestador | Libro mayor | `billetera_id`, `propuesta_id`, `monto`, `saldo_version_esperada` | `saldo_cambiado` (reintento único con reevaluación), `saldo_insuficiente` (propuesta `bloqueada`, motivo `saldo_insuficiente`) |
| 12 | Ejecutar | Orquestador (tras la guardia) | Adaptador | `solicitud_ejecucion` con `clave_idempotencia` `bk-exec-{propuesta_id}`, `referencia_externa` (el `propuesta_id`), `propuesta_id`, `billetera_id`, `monto`, `comercio`, `intento`, `plazo_ms` | Resultado `rechazado` (definitivo), `incierto` (con `reintentable`) o error de transporte que se trata como `incierto` |
| 13 | Consultar por referencia | Orquestador | Adaptador | `consulta_referencia` con `referencia_externa`, `billetera_id`, `desde`, `plazo_ms` | `consulta_fallida`: la propuesta sigue `incierta` y se reintenta con espera creciente |
| 14 | Gestionar tarjeta | Orquestador | Adaptador | `solicitud_tarjeta`: `accion` (`emitir_virtual`, `congelar`, `descongelar`), `billetera_id`, `motivo`, `clave_idempotencia` `bk-card-{billetera_id}-{evento_id}` | `incierto`: se reintenta con la misma clave. Por dentro la billetera ya está `congelada` |
| 15 | Escribir auditoría | Orquestador y cada servicio | Registro de auditoría | Evento completo de `auditoria.schema.json` sin `secuencia`, `hash_previo` ni `hash` (los asigna el registro) en la misma transacción del cambio | Si no se puede escribir, el cambio de estado no se confirma (falla cerrado) |
| 16 | Consulta de Pombo | Pombo (F2) | API de lectura | Token de sesión del usuario que conversa, `billetera_id`, tipo de consulta (`saldo`, `historial`, `limites`, `estado_propuesta`). Solo lectura, filtrado por rol | 403 `sin_permiso`, 404 `billetera_no_encontrada`. Pombo responde que no puede ver ese dato, no inventa |
| 17 | Expiraciones y reanudación | Planificador | Orquestador | `propuesta_id` o `aprobacion_id` y `reloj_servidor` | Idempotente: repetir el trabajo no cambia nada (compare-and-set sobre el estado) |
| 18 | Notificaciones | Orquestador (outbox) | Servicio de notificaciones | `evento_id`, destinatario, plantilla, datos mostrables | Entrega al menos una vez. El cliente descarta duplicados por `evento_id` |
| 19 | Congelar billetera | Orquestador (alto riesgo) o API (pedido de titular o cotutor) | Orquestador y adaptador | `billetera_id`, `motivo`, `solicitado_por` | 403 `sin_permiso` para otros roles. Repetir es seguro (`ya_aplicado`) |
| 20 | Revisión de cobro por Pombo | Orquestador | Pombo (F2) | `propuesta_id`, monto, comercio, categoría, hora local, resumen de reglas vigentes y la decisión ya tomada. Respuesta: `PomboOutput` de BK-23; solo se usa `alerta_riesgo` (sección 2.1) | Timeout de 2,5 s: revisión con el respaldo de plantillas. Respuesta inválida o fallo del respaldo: no se escala y se audita. Pombo solo puede agregar `revision_padres`; si intenta otra cosa, se descarta |

### 2.1 Salida de Pombo (BK-23) y cómo entra al backend

BK-23 decidió el contrato de salida del LLM (`PomboOutput`, documento de evaluación de BK-23, sección 6.3, todavía fuera del repo), el proveedor detrás de `PomboProvider` (`POMBO_PROVIDER`, `POMBO_MODEL`), un tiempo máximo inicial de 2500 ms (`POMBO_TIMEOUT_MS`, provisional: se ajusta al probar, OQ-16) y el respaldo `MockFallbackAdapter` (`POMBO_FORCE_MOCK`). BK-6 lo adopta tal cual en la frontera con Pombo (zona F2) y fija cómo se traduce a los contratos internos. La regla de fondo no cambia: Pombo sugiere, el motor decide.

| Campo de `PomboOutput` | Qué hace el backend |
|---|---|
| `decision_sugerida` = `PEDIR_DATOS` | No se crea propuesta. Pombo le pregunta al niño lo que falta (`datos_faltantes`) en el mismo turno |
| `decision_sugerida` = `INFORMATIVA` o `RECHAZAR_FUERA_DE_ALCANCE` | No se crea propuesta. Es una respuesta de conversación (saldo, consejo o pedido fuera de alcance) |
| `decision_sugerida` = `PERMITIR`, `PEDIR_APROBACION` o `BLOQUEAR` | Si trae `propuesta`, se crea la propuesta y se evalúa con el motor como cualquier otra. La sugerencia se audita para comparar, pero el motor no la lee y nunca baja ni sube el resultado |
| `propuesta.monto` (número en unidades mayores) | Se convierte a entero en unidades menores con el `exponente` y la `moneda` de la billetera (por ejemplo 15000 ARS pasa a 1500000). Si tiene más decimales que el exponente, es salida inválida |
| `propuesta.comercio`, `categoria`, `concepto` | `comercio.nombre`, `categoria` (debe estar en la lista de `comun.schema.json`; si no, salida inválida) y `contexto.solicitud_nino`. El tipo es `compra` salvo que el turno indique otro |
| `alerta_riesgo` (`es_sospechoso`, `score`, `motivo`) | Solo puede escalar: si `es_sospechoso` es verdadero, se agrega `revision_padres` (D16) y la señal entra al detector como un dato más. Nunca baja el riesgo ni cambia el resultado del motor |
| `mensaje_nino`, `mensaje_padre` | Textos de explicación (`origen_texto: llm`, o `plantilla` si respondió el respaldo). Se muestran escapados y no influyen en la decisión |

Un `PomboOutput` que no valida contra su esquema se trata como respuesta inválida (punto 3). El respaldo de plantillas devuelve la misma forma, así que el backend no distingue el camino salvo por `origen_texto`.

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

## 4. Capacidades del adaptador

El contrato `ejecucion.schema.json` no asume nada sobre el proveedor real. Las capacidades no son campos de los mensajes: el adaptador las declara en su configuración de despliegue (formato a definir en BK-7) y el orquestador se comporta según ellas:

| Capacidad | Si es `true` | Si es `false` o desconocida |
|---|---|---|
| `idempotencia_ejecucion` | Un `incierto` se reintenta con la misma clave sin riesgo de pagar dos veces | No se reintenta. Se concilia y, si no aparece, la propuesta va a `requiere_revision` |
| `consulta_por_referencia` | `account.activity` permite buscar la operación por `referencia_externa` | La conciliación solo puede comparar movimientos por monto, fecha y comercio y exige revisión humana ante dudas |

El simulador del MVP (BK-7) debe declarar ambas en `true` y poder simular cada resultado: `confirmado`, `rechazado`, `incierto` y consulta fallida. Si el proveedor real no puede dar estas garantías, se abre la pregunta OQ-4 y el diseño sigue siendo seguro porque el caso dudoso termina en `requiere_revision` y no en un segundo envío.

## 5. Cómo lo usan BK-7, BK-9 y BK-10

| Ticket | Qué consume | Qué debe respetar |
|---|---|---|
| BK-7 (proveedor y adaptador) | `ejecucion.schema.json`, sección 4 y las interacciones 12 a 14 | Claves de idempotencia, los tres resultados, cada uno con su evento de auditoría |
| BK-9 (familias, roles y billeteras) | `saldo.schema.json`, `auditoria.schema.json`, roles de `01-arquitectura.md`, `03-estados-y-politicas.md` secciones 2 y 7 | Permisos por rol, libro mayor con compare-and-set de saldo, auditoría encadenada |
| BK-10 (reglas y riesgo) | `decision.schema.json` (incluye `riesgo` y `acciones`), sección 3 de `03-estados-y-politicas.md` | Evaluar todas las reglas y registrar todos los motivos. Precedencia de severidad. El riesgo solo sube la severidad. Umbrales propuestos, a calibrar |
