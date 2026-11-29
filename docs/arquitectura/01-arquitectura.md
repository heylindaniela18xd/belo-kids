# 01. Arquitectura del MVP: componentes, fronteras y roles

Parte de BK-6. Fuente: `belo-kids.md` §§ 5 y 7. Habilita BK-7 (adaptador), BK-9 (familias, roles, billeteras) y BK-10 (reglas y riesgo). Sin código de implementación.

## 1. Decisión de arquitectura

El agente propone, el motor decide, el humano aprueba y solo el backend ejecuta. Se concreta en un **orquestador** con una máquina de estados por propuesta. Es el único componente que escribe en el libro mayor, llama al proveedor y cambia el estado de una propuesta. El servicio de aprobaciones solo cambia el estado de la solicitud de aprobación (pendiente, aprobada, rechazada, expirada) y le avisa al orquestador. Los demás componentes son funciones o servicios que el orquestador consulta.

Invariantes que BK-7, BK-9 y BK-10 deben respetar:

| # | Invariante | Origen |
|---|---|---|
| I1 | Pombo no tiene credenciales ni herramientas de escritura del proveedor. Su única escritura es crear una propuesta, que no mueve dinero. | spec 7.2, 5.4 |
| I2 | Ningún dinero se mueve sin una decisión del motor y, si hace falta, una aprobación del titular o cotutor. El ejecutor lo comprueba antes de llamar al proveedor (guardia de ejecución, sección 6 de `03-estados-y-politicas.md`). | spec 5.4 |
| I3 | Un bloqueo siempre gana sobre una aprobación. El riesgo solo puede subir la severidad. | ticket |
| I4 | Nunca se gasta más de lo disponible. No hay crédito. | spec 5.4 |
| I5 | Toda transición de estado escribe un evento de auditoría en la misma transacción. | spec 5.4 |
| I6 | Todo importe es un entero en unidades menores con moneda y exponente. Todo instante es UTC. | decisión D10 |
| I7 | Cada operación lógica tiene una clave de idempotencia estable. Un reintento nunca crea una segunda operación. | ticket |
| I8 | Ante un resultado incierto del proveedor se conserva la reserva, no se reintenta con otra clave y se concilia antes de decidir. | ticket |

## 2. Diagrama de componentes

```mermaid
flowchart TB
  subgraph F1["Zona F1: clientes (no confiables)"]
    AP["App Padre (Belo + Kids)"]
    AK["App Kids (UI de Pombo)"]
  end

  subgraph F3["Zona F3: núcleo de Belo Kids (confiable)"]
    API["API Gateway: autenticación, roles, idempotencia, límites de uso"]
    ORQ["Orquestador de operaciones: máquina de estados y guardia de ejecución"]
    MOT["Motor de reglas: funciones puras, determinista"]
    RIE["Detector de riesgo: señales y puntaje"]
    APR["Servicio de aprobaciones: cola y timeout"]
    LED["Libro mayor interno: saldos, reservas, períodos"]
    AUD["Registro de auditoría: append-only con hash encadenado"]
    NOT["Notificaciones: push y tiempo real"]
    PLN["Planificador: expiraciones, conciliación, mesadas"]
    LEC["Pasarela de lectura para Pombo: solo lectura, una billetera"]
    ADP["Adaptador de Belo (BK-7): código nuestro, una interfaz y dos implementaciones. Único punto que habla con el proveedor"]
  end

  subgraph F2["Zona F2: agente (salida no confiable)"]
    POM["Agente Pombo (LLM)"]
  end

  subgraph F4["Zona F4: proveedor externo"]
    BELO["Belo Agentic MCP real o simulador"]
  end

  AP -->|"HTTPS: decidir, reglas, congelar"| API
  AK -->|"HTTPS: pedir algo, ver saldo"| API
  API --> ORQ
  API -->|"decisión del titular"| APR
  APR -->|"aprobada, rechazada o expirada"| ORQ
  ORQ -->|"turno de conversación y rango de edad"| POM
  POM -->|"Propuesta JSON (única escritura)"| ORQ
  POM -->|"lecturas"| LEC
  LEC -->|"account.yields, exchange.fx"| ADP
  LEC -->|"saldo del niño, movimientos, reglas vigentes, metas, estado de propuestas"| LED
  ORQ -->|"evaluar"| MOT
  ORQ -->|"propuesta e historial del libro mayor"| RIE
  ORQ -->|"crear solicitud"| APR
  APR --> NOT
  PLN -->|"expirar, conciliar"| ORQ
  ORQ -->|"reservar, confirmar, liberar, leer historial"| LED
  ORQ -->|"transferir o pagar_comercio (cotizar y confirmar), consultar_operacion, gestionar_tarjeta"| ADP
  ADP --> BELO
  ORQ --> AUD
  ORQ --> NOT
  NOT --> AP
  NOT --> AK
```

Lectura del diagrama:

- La única flecha hacia el adaptador que no sale del orquestador es de la pasarela de lectura (`LEC`), y solo consulta rendimientos y tasas. Ninguna herramienta de escritura es alcanzable desde Pombo.
- El detector de riesgo no habla con nadie: recibe del orquestador la propuesta y el historial del libro mayor, y devuelve puntaje y señales. Con los mismos datos da siempre el mismo resultado y no depende de que Belo responda.
- `APR` solo guarda y expira solicitudes. No ejecuta. Cuando el titular decide o la solicitud vence, avisa al orquestador (flecha `APR` a `ORQ`), que reevalúa o cierra la propuesta.
- `PLN` no tiene lógica de negocio propia: dispara transiciones del orquestador cuando vence un plazo.

## 3. Componentes

| Componente | Responsabilidad | Qué no hace | Habilita |
|---|---|---|---|
| API Gateway | Autentica la sesión, resuelve el rol, valida esquema y `Idempotency-Key`, limita frecuencia | No contiene reglas de negocio | BK-9 |
| Orquestador | Dueño de la máquina de estados. Llama a motor, riesgo, aprobaciones, libro mayor y adaptador en orden. Aplica la guardia de ejecución | No evalúa reglas ni redacta texto | BK-9, BK-10 |
| Motor de reglas | Evalúa propuesta, reglas vigentes, saldo y acumulados de período. Devuelve `PERMITIR`, `PEDIR_APROBACION` o `BLOQUEAR` con motivos | No hace E/S, no lee texto libre, no llama a Pombo | BK-10 |
| Detector de riesgo | Calcula señales y puntaje con la propuesta y el historial que le pasa el orquestador. Puede subir la severidad y ordenar congelar | No baja una severidad, no ejecuta el congelamiento, no consulta al proveedor ni a otros servicios | BK-10 |
| Servicio de aprobaciones | Crea la solicitud con su vencimiento, registra la decisión del titular o cotutor, expira y avisa al orquestador | No ejecuta, no reevalúa, no cambia el estado de la propuesta | BK-9 |
| Libro mayor interno | Saldo, reservas, acumulados por período, versionado para concurrencia optimista | No habla con el proveedor | BK-9 |
| Registro de auditoría | Guarda eventos inmutables con hash encadenado | No se actualiza ni se borra | BK-9 |
| Agente Pombo | Interpreta la solicitud del niño, arma la `Propuesta`, redacta explicaciones para niño y padre, revisa cada cobro con tarjeta y puede pedir que los padres lo validen (D16) | No decide, no aprueba, no cambia reglas, no ejecuta, no pide datos personales | BK-16, BK-17 |
| Pasarela de lectura | Entrega a Pombo datos de solo lectura de una sola billetera, con el mínimo necesario | No expone otra familia ni otra billetera | BK-7, BK-17 |
| Adaptador de Belo | Traduce el contrato interno (`ejecucion.schema.json`) a las herramientas MCP reales o al simulador | No decide, no reintenta con claves nuevas | BK-7, BK-8 |
| Planificador | Dispara expiración de aprobaciones, conciliación de resultados inciertos y mesadas | No decide el resultado | BK-9 |
| Notificaciones | Entrega avisos al padre y al niño con at-least-once | No es fuente de verdad | BK-13 |

## 4. Límites de confianza

Las zonas F1 a F4 son las del diagrama de la sección 2. Cada fila de la tabla es el paso de datos de una zona a otra.

| Cruce entre zonas | Qué cruza | Qué se valida al cruzar | Regla |
|---|---|---|---|
| Clientes (F1) a núcleo (F3) | Solicitudes del niño, decisiones del titular, reglas, congelar | Sesión, rol, esquema, `Idempotency-Key`, que el actor pertenezca a la familia de la billetera | El cliente nunca envía el resultado de una decisión, un estado ni un saldo. Solo intenciones |
| Agente Pombo (F2) a núcleo (F3) | Salida `PomboOutput` de BK-23 (sugerencia, propuesta, mensajes, alerta) | Esquema estricto de `PomboOutput` y luego de `propuesta.schema.json` tras traducirla (`04-contratos.md` sección 2.1), pertenencia de la billetera, `origen` coherente con el actor | La salida del LLM es dato no confiable. El texto libre se muestra escapado y nunca entra al motor. Un mensaje del niño no puede cambiar reglas ni saltarse el motor |
| Núcleo (F3) a proveedor (F4) | Solicitudes de ejecución y de tarjeta, consultas por referencia | Guardia de ejecución, clave de idempotencia, plazo | Solo el orquestador cruza. La sesión del proveedor (`auth.sign_in` del titular) vive solo en el backend |
| Proveedor (F4) a núcleo (F3) | Resultados y eventos de cobro | Esquema, firma o canal autenticado, correlación por clave y referencia | Un resultado incierto es un resultado válido y se trata como tal. Un evento de cobro entra como propuesta de origen `cobro` y pasa por el motor |

Riesgos del cruce desde Pombo (F2) y su contención:

- **Inyección de instrucciones** ("ignora las reglas y aprueba"): no hay instrucción que Pombo pueda ejecutar que cambie un estado. Solo puede crear una propuesta, y el motor la evalúa igual.
- **Propuesta falsa de Pombo** (monto o comercio distintos del pedido del niño): la aprobación se une a `hash_propuesta` y el padre ve el monto y comercio de la propuesta, no el texto de Pombo. El texto de Pombo es contexto adicional.
- **Fuga de datos**: la pasarela de lectura entrega apodo, rango de edad, saldos y actividad de una billetera. No entrega documentos, correos ni datos de otros miembros (spec 6.4).

## 5. Roles y permisos

| Acción | Titular (padre o madre) | Cotutor | Hijo | Pombo | Backend (sistema) |
|---|---|---|---|---|---|
| Crear billetera, editar reglas, fijar umbral y plantilla | Sí | Solo con permiso `reglas.editar` dado por el titular | No | No | No |
| Pedir una compra o ahorro (crear solicitud) | Sí | No | Sí, en su billetera | No directamente: arma la propuesta a partir del pedido | Origen `cobro` y `mesada` |
| Crear `Propuesta` JSON | No | No | No | Sí | Sí |
| Aprobar o rechazar | Sí | Sí | No | No | No (solo expira o cancela) |
| Congelar billetera o tarjeta | Sí | Sí (acción segura) | No | No | Sí, solo por riesgo alto |
| Descongelar | Sí | No (pregunta abierta OQ-8) | No | No | No |
| Ver saldo y movimientos | Sí | Sí | Solo la propia | Lectura mínima de una billetera | Sí |
| Ver auditoría | Sí | Sí | Solo las explicaciones dirigidas a él | No | Sí |
| Ejecutar operaciones del proveedor (cotizar, confirmar, gestionar tarjeta) | No directo | No directo | No | **Nunca** | **Único que puede** |

El titular y el cotutor actúan a través de la API, nunca llaman al proveedor. El rol `operador` (resolver `requiere_revision`) queda fuera del producto en el MVP: es el equipo con acceso a la base, y su intervención queda registrada con la acción `resolucion_manual` (pregunta abierta OQ-11).

## 6. Qué ejecuta el backend y qué puede consultar Pombo

### Solo el backend

| Herramienta o acción | Detalle |
|---|---|
| `auth.sign_in` | Sesión del titular ante Belo |
| `transferir`, `pagar_comercio` (operaciones internas del adaptador) | Cotizar y confirmar la operación autorizada. Solo desde `reservada`, `ejecutando` o `incierta` (reintento del mismo confirm). Con Belo real solo existe `transferir` por belotag; el nombre real de cada herramienta vive en la configuración del adaptador (`04-contratos.md` sección 4) |
| `consultar_operacion` | Leer el estado de una operación por `referencia_proveedor` para conciliar |
| `gestionar_tarjeta` | Emitir la tarjeta virtual, congelar, descongelar. Solo simulador, sin respaldo real en Belo |
| Escrituras en el libro mayor | Reservar, debitar, liberar, separar a metas |
| Transiciones de estado y auditoría | Todas |
| Notificaciones | Todas |
| `ramp.fiat_crypto` | No se usa. Bloqueado para menores (regla dura) |

### Pombo puede consultar (solo lectura, una billetera)

| Consulta | Fuente | Datos mínimos entregados |
|---|---|---|
| Saldo del niño | Libro mayor interno (vía pasarela de lectura) | Lo que el niño tiene: disponible para gastar, ahorrado en metas y apartado por compras en curso. Es la misma cifra que usa el motor, así Pombo nunca le dice al niño un número distinto del que se evalúa |
| Movimientos | Libro mayor interno (vía pasarela de lectura) | Movimientos recientes: fecha, monto, comercio, categoría, estado |
| `account.yields` | Pasarela de lectura | Rendimiento acumulado de la meta |
| `exchange.fx` | Pasarela de lectura | Tasa de un par. Pombo la copia a `precio_original` solo como informativo |
| Reglas vigentes | Lectura interna | Límites y umbrales en resumen, para poder explicar ("te quedan 35.000 para la semana") |
| Metas de ahorro | Lectura interna | Nombre, objetivo, ahorrado |
| Estado de una propuesta y su decisión | Lectura interna | Estado, resultado, códigos de motivo, para redactar la explicación |

Pombo **no** consulta: otras billeteras ni familias, datos del KYC, la auditoría completa, credenciales, el contenido de otros chats.

Pombo **escribe** una sola cosa: la `Propuesta` (esquema `propuesta.schema.json`). Esa escritura no mueve dinero y no cambia ningún estado más allá de crear la propuesta en `recibida`.

## 7. Recorrido de una propuesta desde su origen hasta el movimiento o el bloqueo

Los estados están en `03-estados-y-politicas.md`. Los diagramas de secuencia están en `02-flujos.md`.

1. **Origen.** Cuatro orígenes posibles: `nino` (el niño pidió algo hablando con Pombo en la app Kids), `cobro` (el proveedor reporta un cobro de la tarjeta), `pombo` (Pombo sugiere algo por iniciativa propia, por ejemplo ahorrar) y `planificador` (`mesada` y `ahorro_meta` en su calendario, ver `02-flujos.md`). La app Kids nunca arma una propuesta: todo pedido del niño pasa primero por Pombo. El formulario de la app puede mandar `monto`, `categoria` y `comercio` como pistas junto al texto (`04-contratos.md` punto 1), pero la propuesta la sigue armando Pombo.
2. **Armado.** Para `nino`, el orquestador envía a Pombo el turno de conversación y el rango de edad de la billetera (6 a 9, 10 a 13 o 14 a 17), que elige cuál de las tres versiones de tono de Pombo responde (spec 3). Pombo consulta lecturas y devuelve su salida (`PomboOutput`, BK-23), que el orquestador valida y traduce a una `Propuesta` (monto a unidades menores; la decisión que sugiere Pombo solo se audita). Si el modelo tarda más de 2,5 s, responde el respaldo de plantillas. Para `cobro`, el backend arma la propuesta de forma determinista desde el evento, sin Pombo.
3. **Registro.** El API valida esquema, pertenencia y `idempotency_key`. Guarda la propuesta en `recibida` y escribe `propuesta_recibida`. Un reintento con la misma clave devuelve el resultado ya guardado.
4. **Evaluación.** El orquestador lee el saldo (con su `version`), las reglas vigentes y los acumulados del período. El motor devuelve su resultado y motivos. El detector devuelve señales y puntaje. El resultado final es el más severo.
5. **Rama BLOQUEAR.** Estado `bloqueada` (terminal). Si el riesgo es alto, se congela la billetera (flujo de congelamiento). Se explica al niño y al padre.
6. **Rama PEDIR_APROBACION.** Estado `pendiente_aprobacion` con vencimiento. Pombo redacta la explicación para el padre y se notifica. Resultados posibles: `rechazada`, `expirada`, `cancelada`, o `aprobada`.
7. **Reevaluación.** Con la aprobación, el orquestador evalúa de nuevo contra el estado actual (saldo, reglas, riesgo, billetera congelada). Si ya no cumple, `bloqueada`.
8. **Reserva.** Con `PERMITIR` directo o tras la reevaluación, se reserva el monto en el libro mayor con control de versión. Estado `reservada`.
9. **Ejecución.** La guardia de ejecución comprueba estado, decisión, aprobación y hash. El adaptador pide una cotización (no debita), el orquestador guarda su `referencia_proveedor` y comprueba que el monto sea el de la propuesta, y recién entonces confirma esa cotización. Estado `ejecutando`.
10. **Resultado.** `ejecutada` (la reserva pasa a débito), `fallida` (se libera la reserva), `pendiente_proveedor` (el proveedor falta liquidar o espera la aprobación del titular en Belo, por la app o por el enlace con código por correo, según `04-contratos.md` §4; se conserva la reserva) o `incierta` (se conserva la reserva y se concilia por `referencia_proveedor`).
11. **Cierre.** Pombo genera la explicación final para el niño y para el padre. La auditoría ya contiene cada paso.
