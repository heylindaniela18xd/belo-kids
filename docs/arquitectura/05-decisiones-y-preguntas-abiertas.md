# 05. Decisiones tomadas, preguntas abiertas e inconsistencias del spec

Parte de BK-6. Fuente: `belo-kids.md` secciones 5 y 7 (solo lectura). Ninguna de las preguntas abiertas impide empezar BK-7, BK-9 y BK-10: cada una tiene un valor por defecto propuesto con el que se puede implementar, y un dueño que debe confirmarlo o cambiarlo.

## 1. Decisiones tomadas

| ID | Decisión | Motivo | Dónde se desarrolla |
|---|---|---|---|
| D1 | Un único orquestador es dueño de la máquina de estados de cada propuesta y es el único que llama al adaptador | Evita que dos componentes decidan a la vez y da un solo lugar para la guardia de ejecución | `01-arquitectura.md`, `03-estados-y-politicas.md` secciones 1 y 6 |
| D2 | Pombo (LLM) queda fuera de la frontera de confianza: su salida es una propuesta no confiable que se valida contra el esquema, y solo lee datos | El spec 7.2 dice que el LLM no mueve dinero. Esto lo vuelve una propiedad que se puede comprobar | `01-arquitectura.md` secciones 3 y 6 |
| D3 | El motor evalúa todas las reglas y guarda todos los motivos. Gana la mayor severidad: `BLOQUEAR` mayor que `PEDIR_APROBACION` mayor que `PERMITIR` | Explicaciones completas, y el padre no recibe un botón que no funcionaría | `03-estados-y-politicas.md` sección 3 |
| D4 | El riesgo solo sube la severidad: medio pasa a `PEDIR_APROBACION`, alto pasa a `BLOQUEAR` y congela | Spec 7.2 paso 4. Un fallo del detector nunca baja un bloqueo | `03-estados-y-politicas.md` sección 3 |
| D5 | Un bloqueo, duro o de regla, no se salta con aprobación. Se cambia la regla y se envía una propuesta nueva | Las reglas del titular son la autoridad. Aprobar es para lo que las reglas dejaron en "preguntar" | `03-estados-y-politicas.md` sección 3, OQ-9 |
| D6 | La aprobación está unida a `hash_propuesta` y a una propuesta inmutable | El titular aprueba exactamente lo que vio. Cualquier cambio es una propuesta nueva | `04-contratos.md` sección 1 |
| D7 | Después de aprobar siempre se **reevalúa** con el saldo, los límites y el riesgo de ese momento | La aprobación puede llegar minutos después. Los bloqueos y el saldo pueden haber cambiado | `02-flujos.md` F4 |
| D8 | Una aprobación pendiente **no reserva** fondos. Se reserva al terminar la reevaluación. Se debita cuando el proveedor confirma, se libera si rechaza, se retiene si es incierto | Reservar durante 30 minutos bloquea dinero que el niño podría usar y obliga a liberar en cada expiración. La reevaluación ya cubre el riesgo de que el saldo no alcance | `02-flujos.md` F4 y F5 |
| D9 | Un resultado incierto del proveedor no se reintenta a ciegas: se retiene la reserva, se concilia por referencia y se reintenta con la misma clave solo si el adaptador declara idempotencia. Si no se resuelve, `requiere_revision` | El peor error posible es pagar dos veces o liberar fondos de algo que sí se cobró | `02-flujos.md` F5, `04-contratos.md` sección 4 |
| D10 | Importes como enteros en unidades menores con `exponente` y `moneda`. Tiempos en UTC con `Z`. Períodos en la zona horaria IANA de la familia | Sin decimales flotantes ni ambigüedad de zona. Los ejemplos son vectores de prueba | `04-contratos.md` sección 1 |
| D11 | Idempotencia en tres niveles: clave del cliente, clave de ejecución `bk-exec-{propuesta_id}` y compare-and-set en cada transición | Reintentos y entregas repetidas sin duplicar dinero | `03-estados-y-politicas.md` sección 5 |
| D12 | La auditoría es de solo agregar, con secuencia por familia y hash encadenado. Si no se puede escribir, el cambio de estado no se confirma | Spec 5.4 "todo queda registrado". Permite detectar manipulación | `04-contratos.md` secciones 1 y 2 |
| D13 | Las explicaciones de Pombo son comentario, con plantilla de respaldo. La decisión nunca espera al LLM | La disponibilidad del dinero no puede depender de un modelo | `03-estados-y-politicas.md` sección 4 |
| D14 | Los esquemas son estrictos (`additionalProperties: false`, `schema_version` fijo) y versionados por carpeta mayor | Un campo desconocido es un error de integración, no algo que se ignora | `04-contratos.md` sección 1 |
| D15 | Ante una falla interna del motor o del detector, se bloquea o se pide aprobación, nunca se permite | Fallar cerrado | `04-contratos.md` sección 2 y 3 |
| D16 | En un cobro con tarjeta, Pombo revisa y puede escalar a los padres (`revision_padres`), pero no decide: nunca aprueba un cobro ni baja una alerta | Pombo aporta criterio sobre casos raros sin entrar en la decisión, que sigue siendo determinista. Decidido por el usuario el 2026-11-28 | `02-flujos.md` F3, `04-contratos.md` punto 20 |
| D17 | Se adopta la salida de Pombo decidida en BK-23 (`PomboOutput`, respaldo `MockFallbackAdapter` y un tiempo de espera inicial de 2500 ms, provisional según OQ-16) y se traduce en la frontera: monto a unidades menores, `decision_sugerida` solo como sugerencia auditada, `alerta_riesgo` solo para escalar | BK-23 ya está cerrado y su contrato es el que se implementa. Reemplaza los 8 s que se habían propuesto antes | `04-contratos.md` sección 2.1 |

## 2. Preguntas abiertas

Cada pregunta trae el valor propuesto con el que se puede implementar hoy. "Dueño" es quien debe decidir. "Afecta" son los tickets de la etapa.

| ID | Pregunta | Propuesta por defecto | Dueño | Afecta |
|---|---|---|---|---|
| OQ-1 | ¿Qué moneda usa la billetera del niño y cómo se tratan los pagos en otra moneda? El spec menciona ARS, USD, BRL y cripto pero no fija la moneda de la billetera hija | Una moneda de cuenta por billetera. En el MVP, ARS con exponente 2. Un precio en otra moneda viaja informativo en `precio_original` y el monto evaluado es el convertido que cobra el proveedor. Sin conversión propia ni cripto | Producto | BK-7, BK-10 |
| OQ-2 | ¿Qué zona horaria define "hoy", "esta semana" y los horarios bloqueados? | La zona IANA de la familia (`America/Argentina/Buenos_Aires` en el demo). Día calendario, semana lunes a domingo, mes calendario. Los horarios bloqueados también usan esa zona | Producto | BK-10 |
| OQ-3 | ¿Qué cuenta en un límite por período? | Gastado confirmado más reservado. No cuentan los ahorros a metas ni las mesadas. Los períodos son calendario, no ventanas móviles | Producto | BK-10 |
| OQ-4 | ¿El proveedor real garantiza idempotencia por clave y consulta por referencia? El spec no lo dice | El simulador declara ambas. Con el proveedor real, mientras no esté confirmado, un resultado `no_encontrada` lleva a `requiere_revision` y no a un segundo envío | BK-7 con Belo | BK-7 |
| OQ-5 | Vigencia de la aprobación | 1800 s en producción, 120 s en demo, configurable por familia entre 60 s y 86400 s | Producto | BK-9 |
| OQ-6 | ¿Belo avisa de un cobro antes de confirmarlo o solo después? | Se asume que el aviso llega después de ocurrido: se debita el cobro, se evalúa el riesgo, se congela si es alto, Pombo lo revisa y se avisa. No se puede deshacer lo ya ocurrido. Si Belo pregunta antes, se le responde rechazo cuando la decisión es `BLOQUEAR` (ver `02-flujos.md` F3) | BK-7 con Belo | BK-7, BK-10 |
| OQ-7 | ¿Pueden existir varios cotutores y qué permisos tienen por defecto? | Un titular y hasta un cotutor. El cotutor aprueba y congela. Editar reglas solo con el permiso `reglas.editar` que da el titular | Producto | BK-9 |
| OQ-8 | ¿Puede el cotutor descongelar? | No. Solo el titular. Congelar es una acción segura, descongelar no | Producto | BK-9 |
| OQ-9 | ¿Se permite una excepción única del titular para saltar un bloqueo configurable? | No en el MVP. Se cambia la regla y se envía una propuesta nueva. Si se agrega, será una acción distinta, auditada, nunca sobre un `bloqueo_duro` | Producto | BK-10 |
| OQ-10 | ¿Qué hace el sistema si el saldo alcanza para la compra pero no para respetar una meta de ahorro con porcentaje automático? | El ahorro automático se aplica solo a ingresos, no a gastos. Una compra puede usar el saldo disponible y el ahorrado en metas no cuenta como disponible | Producto | BK-9, BK-10 |
| OQ-11 | ¿Quién resuelve un `requiere_revision`? | Fuera del producto en el MVP: el equipo con acceso a la base, con la acción `resolucion_manual` auditada y un motivo obligatorio. Se define un rol operador solo si el producto lo pide | Producto y operaciones | BK-7 |
| OQ-12 | Calibración del puntaje y de los umbrales de riesgo (bajo 0 a 39, medio 40 a 69, alto 70 a 100) y pesos por señal | Valores propuestos en `03-estados-y-politicas.md`. El detector expone el puntaje y las señales, y BK-10 los calibra con datos sintéticos | BK-10 | BK-10 |
| OQ-13 | Retención de auditoría, borrado de datos de menores y qué ve el niño de su propia auditoría | La auditoría de dinero no se borra. Los datos personales se separan de los eventos (el evento guarda identificadores). El niño solo ve explicaciones dirigidas a él. A confirmar con asesoría legal | Legal y producto | Etapas siguientes |
| OQ-14 | Edad mínima por país y requisitos del regulador para cuentas de menores (el spec lo deja abierto en la sección 12) | Fuera del alcance técnico del MVP. El contrato no depende de esto, pero la plantilla por edad sí | Legal | BK-9 |
| OQ-15 | ¿Cómo carga el padre las reglas: formulario o lenguaje natural? | Las dos entradas llegan al mismo lugar. El padre puede escribir "que no gaste más de 60.000 por semana" y Pombo lo traduce a un borrador de `politica.schema.json`, o usar el formulario. En ambos casos la app muestra la regla estructurada y el padre la confirma antes de guardarla. Pombo nunca guarda una política: el esquema solo acepta `padre` o `cotutor` en `editada_por` | Producto y diseño (BK-14) | BK-10, BK-14 |
| OQ-16 | ¿Cuál es el tiempo de espera definitivo de Pombo (propuesta, explicación y revisión de cobro)? | 2500 ms (BK-23), **provisional**. Se mide en las pruebas con el modelo real y la red de la demo, y se ajusta solo con `POMBO_TIMEOUT_MS`, sin tocar contratos. El respaldo de plantillas cubre cualquier valor | Equipo de Pombo, al probar BK-17 | BK-17, BK-18 |

### Preguntas del spec que este diseño no resuelve y no necesita resolver

- Sub-cuentas o usuarios autorizados en el MCP de Belo (spec 12). El contrato del adaptador es agnóstico: la billetera hija es una entidad interna, y se mapea a lo que Belo permita en BK-7.
- Atribución fiscal de rendimientos y moderación del chat con Pombo. No afectan los contratos de movimientos.

## 3. Inconsistencias encontradas en el spec

Ninguna contradice el ticket. Todas se resolvieron con una decisión explícita y el spec queda sin modificar.

| # | Dónde | Qué pasa | Cómo se resolvió |
|---|---|---|---|
| 1 | 7.2 paso 3 y 7.5 | Los resultados se llaman `PERMITIR`, `PEDIR_APROBACION`, `BLOQUEAR` en 7.2 pero el modelo de datos 7.5 dice `permitir`, `aprobar`, `bloquear`. Además `aprobar` confunde el resultado del motor con la acción del padre | Se usan los tokens de 7.2 (mayúsculas) como resultado de la decisión, y `aprobar` o `rechazar` solo para la decisión del titular. Es un cambio de nombre en el modelo de datos, no de comportamiento |
| 2 | 5.3 y 7.2 paso 4 | 5.3 describe una respuesta escalonada (avisar, pausar, congelar si es alto) mientras 7.2 habla de subir a `PEDIR_APROBACION` o `BLOQUEAR` y congelar. "Pausar" no es un estado del spec | "Pausar" es `pendiente_aprobacion` (riesgo medio). Riesgo alto es `BLOQUEAR` más la acción `congelar_billetera`, con aviso a ambos |
| 3 | 5.3 | Dice que "Pombo marca la operación", pero 7.2 pone el detector como un componente separado del LLM | El detector es determinista, separado y de confianza. Pombo solo explica |
| 4 | 7.5 | `decision` y `aprobacion` no tienen un identificador común con la propuesta que ate lo que el titular vio con lo que se ejecuta. `movimiento` no referencia la propuesta | Se agrega `hash_propuesta` y `propuesta_id`. El campo de enlace con el movimiento del proveedor es `referencia_proveedor` |
| 5 | 7.5 | `aprobacion.estado` no incluye `cancelada`, que hace falta cuando la billetera se congela mientras espera | Se agrega `cancelada` y se documenta la causa |
| 6 | 7.5 | `propuesta.tipo` no está definido, y el spec menciona suscripciones, P2P, mesada y ahorro | Enum cerrado: `compra`, `suscripcion`, `transferencia_p2p`, `ahorro_meta`, `mesada` |
| 7 | 8 (demo) | La aritmética no cierra: la mesada de 50.000 menos 10.000 a la meta menos el libro de 12.000 deja 28.000, y el pase de 45.000 no cabe sin deuda (prohibida por 5.4). Además, "le quedarían 3.000 esta semana" supone un límite semanal de 48.000 que el guion no declara | Es un tema de datos de demo, no de arquitectura. Los ejemplos de este diseño parten de un saldo coherente (disponible de 88.000 antes del pase, límite semanal de 60.000 con 12.000 ya gastados) y los valida el script. El guion de la demo debería ajustar sus números |
| 8 | 7.6 y 8 | El ejemplo de reglas de 7.6 pone un límite semanal de 100.000, pero el "le quedarían 3.000 esta semana" de la demo supone otro límite | `politica-santi.json` usa 60.000 semanales para cuadrar con los ejemplos de saldo. El script verifica que política, decisiones y saldo coincidan |

## 4. Por qué no se reserva mientras la aprobación está pendiente

Alternativa descartada: reservar el monto al emitir `PEDIR_APROBACION`.

- A favor: el padre aprobaría algo que seguro se puede pagar.
- En contra: la reserva retiene dinero del niño por hasta el TTL aunque el padre no responda, hay que liberarla en cada expiración, rechazo o cancelación, y complica los límites por período (¿cuenta lo reservado?).
- Lo que lo hace innecesario: la reevaluación posterior reevalúa el saldo y reserva con compare-and-set. Si el saldo cambió y ya no alcanza, la propuesta queda `bloqueada` con motivo `saldo_insuficiente` y se informa al niño y al padre. El riesgo residual es una experiencia peor (aprobó y no se pudo), no una pérdida de dinero.

Revisable si el producto prefiere la experiencia garantizada: implica un nuevo estado de reserva previa y un TTL de reserva. Queda registrado como alternativa, no como pregunta bloqueante.
