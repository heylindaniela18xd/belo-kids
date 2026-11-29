# Belo Kids 🐜 con Pombo

> **Reto:** Belo · Banca agéntica, Hackathon 30X (26 nov al 2 dic 2026)
> **Equipo:** Pantalones y Camisteas
> **Una frase:** una extensión de Belo donde los padres crean billeteras para sus hijos y Pombo, un oso hormiguero con IA, acompaña cada movimiento del niño dentro de las reglas que los padres definen.

---

## 1. El problema

- Los niños y adolescentes ya compran en línea: juegos, apps, suscripciones, tiendas. Hoy lo hacen con la tarjeta de los papás o con efectivo, sin control ni aprendizaje.
- Los padres solo tienen dos opciones: dar acceso total, que es riesgoso, o ninguno, con lo que el niño no aprende. No hay un punto medio que enseñe.
- Las billeteras para menores que existen tienen controles fijos (un tope y ya). No explican nada, no se adaptan a la edad y no avisan de forma inteligente.
- Belo está abriendo su banca a agentes de IA, pero todavía no tiene un producto para la familia.

## 2. La solución

**Belo Kids** cuelga de la cuenta Belo del padre o la madre:

1. El padre crea una **billetera hija** para cada niño desde su app Belo.
2. Define las **reglas**: cuánto se puede gastar, en qué, cuándo y qué necesita su aprobación.
3. **Pombo**, el agente de IA, acompaña al niño:
   - le explica cada movimiento en su idioma;
   - propone ahorrar;
   - frena lo que no cumple las reglas;
   - pide aprobación al padre cuando hace falta.
4. El padre recibe **avisos claros**, aprueba o rechaza con un toque y ve un resumen semanal.

### Encaje con lo que pide el reto

| Requisito del reto | Cómo lo cumple Belo Kids |
|---|---|
| **Reglas claras** | El padre configura límites, categorías, horarios y presupuestos por hijo. Las reglas viven en un motor determinista, no en el prompt. |
| **Control humano** | Toda operación fuera de las reglas o por encima del umbral queda en pausa hasta que el padre la aprueba (`transaction.approve`). |
| **Transparencia** | Pombo explica cada movimiento en lenguaje simple: al niño en su nivel y al padre con detalle. Además todo queda en un registro auditable. |

---

## 3. Personajes

### Pombo, el oso hormiguero

- **Personalidad:** curioso, paciente y ahorrador. Junta "hormiguitas", es decir, monedas, de a poco. Nunca regaña: explica.
- **Metáfora central:** *"Las hormigas juntan de a poquito y por eso tienen para el invierno."* Pombo enseña ahorro, paciencia y a preguntar antes de gastar.
- **Tono según la edad:**
  - **6 a 9 años:** frases cortas, emojis y hormiguitas como unidad visual del ahorro.
  - **10 a 13 años:** explica porcentajes, metas y "¿lo quieres o lo necesitas?".
  - **14 a 17 años:** habla de presupuesto, rendimientos y cómo detectar estafas.
- **Lo que Pombo no hace nunca:**
  - cambiar una regla;
  - aprobar algo por su cuenta;
  - presionar a comprar;
  - recomendar inversiones;
  - pedir datos personales.

### Usuarios

- **Padre o madre (titular):** tiene cuenta Belo verificada (KYC). Es el dueño legal y fiscal del dinero.
- **Hijo o hija (beneficiario):** usa la app Kids con un perfil limitado, sin KYC propio.
- **Co-tutor (opcional):** el otro padre o un abuelo. Puede aprobar, pero no cambiar las reglas, a menos que el titular le dé ese permiso. Ve los movimientos y descarga los extractos mensuales, pero no el reporte fiscal anual, que es del titular.

---

## 4. Funcionalidades

### Para el padre (dentro de la app Belo)

- Crear la billetera hija: nombre, edad, avatar, y elegir la plantilla de reglas por edad. Antes, el padre pasa por la **pestaña de términos y condiciones de su país** (ver la sección 6.4); sin una aceptación guardada no se crea la billetera.
- **Mesada automática:** transferencia recurrente (semanal o mensual) desde su cuenta.
- **Panel de reglas:** límites, categorías, comercios, horarios y umbral de aprobación.
- **Bandeja de aprobaciones:** aprobar o rechazar con una explicación de Pombo. Si nadie responde en X minutos, se rechaza por defecto.
- **Alertas** de actividad sospechosa.
- **Congelar la tarjeta o la billetera** con un toque (`card.manage`).
- **Resumen semanal:** en qué gastó, cuánto ahorró y qué aprendió.
- **Movimientos y extractos de cada hijo:** lista de todo lo que pasó en la billetera (incluidos rechazos y bloqueos) y descarga de extractos en PDF o CSV, por mes, rango o año, de un hijo o de todos.
- **Reporte fiscal anual:** consolidado de todo lo transferido a cada hijo, generado desde los movimientos guardados (ver la sección 6).

### Para el niño (app Kids)

- Saldo visible como dinero y como "hormiguitas".
- **Metas de ahorro** con foto ("la bici"). Pombo calcula cuántas semanas faltan.
- **Pombo ahorra por mí:** separa automáticamente un % de cada mesada a la meta.
- **Pedir algo:** el niño solicita una compra, Pombo arma la solicitud con el contexto y la envía al padre.
- **Tarjeta virtual** con los límites aplicados, para comprar en línea.
- **Pombo explica:** cada movimiento con una línea simple ("Gastaste 15.000 en Roblox. Te quedan 35.000 para la semana").
- Mini lecciones según la edad, por ejemplo qué es un rendimiento o cómo reconocer una estafa.

---

## 5. Reglas (moderación)

Las reglas las define el padre y las aplica un **motor de políticas determinista**. El LLM nunca decide si algo está permitido: solo explica y propone.

### 5.1 Tipos de regla

| Regla | Ejemplo | Acción si se incumple |
|---|---|---|
| Límite por transacción | Máx. 30.000 por compra | Pedir aprobación |
| Límite diario, semanal o mensual | Máx. 100.000 por semana | Bloquear y avisar |
| Categorías permitidas | Juegos, comida, transporte, libros | Pedir aprobación |
| Categorías prohibidas | Apuestas, cripto, contenido +18, préstamos | Bloquear siempre, sin excepción |
| Lista de comercios | Permitir Steam; bloquear X | Según la lista |
| Horario | No hay compras de 10 p. m. a 7 a. m. | Bloquear y avisar |
| Umbral de aprobación | Toda compra mayor a 20.000 | Pedir aprobación |
| Ahorro obligatorio | 20% de cada mesada va a la meta | Automático |
| Suscripciones | Ninguna suscripción nueva sin aprobación | Pedir aprobación |
| Transferencias P2P | Solo a contactos aprobados por el padre | Bloquear y avisar |
| Divisas y cripto | Desactivado para menores de 16 | Bloquear siempre |

### 5.2 Plantillas por edad (editables)

| Edad | Tarjeta | Límite por compra | Aprobación | P2P | Rendimientos |
|---|---|---|---|---|---|
| 6 a 9 | No, solo "pedir" | Todo pide aprobación | Siempre | No | Visible, no editable |
| 10 a 13 | Virtual | Bajo | Por encima del umbral | Contactos aprobados | Visible |
| 14 a 17 | Virtual o física | Medio | Por encima del umbral y en categorías nuevas | Contactos aprobados | Puede mover a su meta |

### 5.3 Detección de movimientos sospechosos

Pombo marca la operación, la pone en pausa y avisa al padre cuando detecta:

- muchas compras pequeñas seguidas en el mismo comercio (por ejemplo micropagos en un juego);
- un comercio nuevo nunca visto;
- un monto atípico respecto al historial del niño;
- un cargo recurrente que no fue aprobado;
- una transferencia a un desconocido, o un mensaje tipo "te regalo skins si me mandas…" (patrones de estafa);
- intentos repetidos de saltarse un bloqueo;
- uso en un horario prohibido o desde un dispositivo nuevo.

**Respuesta escalonada:**
1. Avisar al padre.
2. Pausar la operación.
3. Si el riesgo es alto, congelar la tarjeta automáticamente y avisar a ambos.

### 5.4 Reglas que no se pueden desactivar

- No hay crédito ni deuda: el niño nunca gasta más de lo que tiene.
- No hay apuestas ni contenido para adultos.
- No hay cripto ni trading con el dinero del menor.
- Pombo no puede ejecutar ninguna operación sin pasar por el motor de reglas.
- Todo queda registrado.

---

## 6. Regulación y vida fiscal del padre

> ⚠️ Esto es una propuesta de diseño para el hackathon, no asesoría legal ni tributaria. Para producción, Belo tendría que validarlo con abogados y contadores en cada país (Argentina, Brasil, México, Colombia).

### 6.1 Principio: el dinero es del padre

- Un menor no puede contratar por sí mismo; actúa por medio de su representante legal. Por eso la billetera del niño es una **sub-cuenta de la cuenta del padre**, no una cuenta independiente.
- El **titular legal y fiscal es el padre**, con KYC completo. El niño es un *usuario autorizado* o beneficiario, como una tarjeta adicional.
- **Consecuencias:**
  - el dinero en la billetera hija sigue contando como patrimonio del padre;
  - los rendimientos que genere se atribuyen al padre;
  - los límites regulatorios de la cuenta (montos, reportes) se calculan **sumando** la cuenta del padre y las de sus hijos. Así se evita fraccionar el dinero en cuentas de niños para no superar umbrales.

### 6.2 Funcionalidades fiscales

- **Etiquetado de movimientos:** cada transferencia padre → hijo queda como "mesada", "regalo" o "meta de ahorro". Sirve para el reporte y para justificar el origen de los fondos.
- **Reporte anual consolidado** descargable (PDF o CSV), generado desde los movimientos guardados: total transferido por hijo, rendimientos generados y saldo al cierre. Está pensado para la declaración del padre ante la autoridad de su país (ARCA en Argentina, Receita Federal en Brasil, SAT en México, DIAN en Colombia).
- **Tope de saldo por hijo** configurable por Belo según el país, para que la billetera no se use para mover grandes sumas.
- **Regalos de terceros**, como un abuelo que manda plata: entran a la cuenta del padre y luego a la hija, quedan etiquetados con el remitente y, por encima de cierto monto, piden confirmación del padre.
- **Al cumplir 18 años:** se ofrece migrar a una cuenta Belo propia con su KYC. El saldo se transfiere con un registro claro, por ejemplo como donación o traspaso según la ley del país.

### 6.3 Prevención de lavado (AML)

- El KYC lo hace solo el padre. No se le piden documentos al niño.
- La billetera hija no recibe fondos de terceros directamente; todo pasa por el padre.
- Las alertas de AML de la cuenta del padre consideran la actividad de las sub-cuentas.

### 6.4 Datos personales de menores

- **Minimización:** solo se guardan el nombre o apodo, la edad (año de nacimiento) y el avatar.
- **Consentimiento explícito** del padre, siguiendo las leyes de datos de cada país: Ley 25.326 (Argentina), LGPD y ECA Digital (Brasil; Lei 15.211/2025, vigente desde el 17/03/2026), la nueva LFPDPPP de 2025 (México) y Ley 1581 (Colombia). Varias de ellas exigen protección reforzada para los datos de menores.
- **Pestaña de términos y condiciones por país:** antes de crear la billetera hija, el padre declara ser su representante legal, acepta los términos del producto, da un consentimiento separado para los datos del menor (sin casillas premarcadas), lee el aviso fiscal y las reglas que no se pueden desactivar. Cada país agrega lo suyo (por ejemplo, en Brasil un consentimiento destacado en pantalla propia y en Colombia la constancia de que se escuchó al menor).
- **Registro de la aceptación:** versión del texto, país, fecha y hora y dispositivo. Si el texto cambia, se pide aceptar de nuevo.
- No hay publicidad, no se perfila al niño con fines comerciales y sus datos no se usan para entrenar modelos.
- Las conversaciones con Pombo se resumen y se borran pasado un tiempo. El padre ve un resumen, no un chat espía, para mantener la confianza.

---

## 7. Arquitectura

### 7.1 Vista general

```
┌───────────────┐        ┌────────────────┐
│  App Padre    │        │   App Kids     │
│ (Belo + Kids) │        │  (Pombo UI)    │
└──────┬────────┘        └───────┬────────┘
       │  HTTPS / WebSocket      │
       ▼                         ▼
┌─────────────────────────────────────────────┐
│             API Gateway / Backend           │
│  auth · perfiles · familias · notificaciones│
└──┬──────────────┬───────────────┬───────────┘
   │              │               │
   ▼              ▼               ▼
┌──────────┐ ┌──────────────┐ ┌──────────────────┐
│ Agente   │ │ Motor de     │ │ Servicio de      │
│ Pombo    │─▶ reglas       │─▶ aprobaciones     │
│ (LLM)    │ │ (determinista)│ │ (cola + timeout) │
└────┬─────┘ └──────┬───────┘ └────────┬─────────┘
     │              │                  │
     │              ▼                  ▼
     │       ┌──────────────┐   ┌──────────────┐
     │       │ Detector de  │   │ Registro de  │
     │       │ riesgo       │   │ auditoría    │
     │       └──────────────┘   └──────────────┘
     ▼
┌─────────────────────────────────────────────┐
│     Cliente MCP  →  Belo Agentic MCP        │
│  (o mock con las mismas herramientas)       │
└─────────────────────────────────────────────┘
```

### 7.2 Principio clave: el agente propone, el motor decide y el humano aprueba

1. El niño pide algo o llega un cobro.
2. **Pombo (LLM)** interpreta la solicitud a partir del contexto que el backend le entrega (saldos, actividad y reglas ya leídos) y arma una **propuesta de operación** en JSON estructurado. Pombo no invoca herramientas: las lecturas las hace el backend (BK-37).
3. El **motor de reglas** evalúa la propuesta contra las reglas del padre y devuelve `PERMITIR`, `PEDIR_APROBACION` o `BLOQUEAR`, con el motivo.
4. El **detector de riesgo** suma señales y puede subir el nivel: de `PERMITIR` a `PEDIR_APROBACION`, o a `BLOQUEAR` y congelar.
5. Si requiere aprobación, la operación entra a la cola, el padre recibe la notificación con la explicación de Pombo y aprueba o rechaza.
6. Solo con `PERMITIR` o con la aprobación del padre, el backend llama a `transaction.approve` en Belo.
7. Pombo genera la explicación final para el niño y para el padre. Todo queda en el registro de auditoría.

> El LLM **no tiene acceso directo** a las herramientas que mueven dinero ni invoca herramientas de lectura. Desde BK-37, las lecturas de solo lectura (saldo, actividad, reglas y metas) las ejecuta el **backend** con la sesión del usuario a través de `PomboReadPort`, y le entrega el resultado a Pombo en el contexto; el modelo no llama a `account.balances`, `account.activity`, `account.yields` ni `exchange.fx`. Las de escritura (`transaction.approve`, `card.manage`) solo las invoca el backend después de pasar por el motor de reglas. Ver `docs/reglas/pombo-backend.md` (A1–A4).

### 7.3 Herramientas de Belo que usaríamos

Según lo publicado del *belo Agentic Banking MCP V1.0*:

| Herramienta | Uso en Belo Kids | Quién la llama |
|---|---|---|
| `auth.sign_in` | Sesión del padre titular | Backend |
| `account.balances` | Saldo de la billetera hija | Pombo (lectura) |
| `account.activity` | Historial para explicaciones y detección de riesgo | Pombo y detector |
| `account.yields` | Mostrar cuánto creció el ahorro | Pombo (lectura) |
| `exchange.fx` | Convertir precios en dólares de tiendas o juegos | Pombo (lectura) |
| `card.manage` | Emitir la tarjeta virtual del niño y congelarla | Backend (tras regla o padre) |
| `transaction.approve` | Ejecutar la operación aprobada | Backend (tras regla o padre) |
| `ramp.fiat_crypto` | **No se usa** (bloqueado para menores) | — |

Como el MCP de Belo está en acceso anticipado, el MVP usa un **mock de Belo** con exactamente esas herramientas y datos simulados, que el reto permite. Así el cambio a la API real es solo de configuración.

### 7.4 Stack sugerido para el hackathon

| Capa | Opción |
|---|---|
| Frontend | Next.js + Tailwind. Dos vistas, Padre y Kids (puede ser una PWA que se vea bien en el celular). |
| Backend | Node.js con TypeScript (Fastify o Express) o Python con FastAPI. |
| Base de datos | Postgres (Supabase sirve: auth, base de datos y realtime para las aprobaciones). |
| Agente | LLM con *tool calling* y cliente MCP (por ejemplo Claude con el MCP SDK). |
| Motor de reglas | Funciones puras en TypeScript con reglas en JSON, testeables. Alternativa: json-rules-engine. |
| Mock de Belo | Servidor MCP propio (MCP SDK) que expone las 8 herramientas sobre la base de datos. |
| Notificaciones | WebSocket o Supabase Realtime. Opcional: WhatsApp o push. |
| Despliegue | Vercel para el frontend; Railway, Render o Fly para el backend y el mock. |

### 7.5 Modelo de datos mínimo

```
familia(id, titular_id)
usuario(id, rol[padre|hijo|cotutor], nombre, anio_nacimiento, familia_id)
billetera(id, usuario_id, saldo, moneda, estado[activa|congelada])
regla(id, billetera_id, tipo, parametros_json, activa)
meta_ahorro(id, billetera_id, nombre, monto_objetivo, foto_url, porcentaje_auto)
propuesta(id, billetera_id, tipo, monto, comercio, categoria, origen[nino|cobro|pombo])
decision(id, propuesta_id, resultado[permitir|aprobar|bloquear], motivo, riesgo_score)
aprobacion(id, propuesta_id, estado[pendiente|aprobada|rechazada|expirada], decidido_por, ts)
movimiento(id, billetera_id, monto, tipo, etiqueta[mesada|regalo|compra|ahorro], ts)
aceptacion_tyc(id, familia_id, usuario_id, pais, version, dispositivo, ts)
auditoria(id, actor[pombo|motor|padre|sistema], accion, payload_json, explicacion, ts)
```

### 7.6 Ejemplo de regla en JSON

```json
{
  "billetera_id": "kid_santi",
  "reglas": [
    { "tipo": "limite_transaccion", "max": 30000, "accion": "pedir_aprobacion" },
    { "tipo": "limite_semanal", "max": 100000, "accion": "bloquear" },
    { "tipo": "categorias_bloqueadas", "valores": ["apuestas", "cripto", "adultos"], "accion": "bloquear" },
    { "tipo": "horario_bloqueado", "desde": "22:00", "hasta": "07:00", "accion": "bloquear" },
    { "tipo": "ahorro_automatico", "porcentaje": 20, "meta_id": "bici" }
  ]
}
```

---

## 8. Demo de punta a punta (lo que se muestra al jurado)

El reto pide ver al agente ejecutando al menos una operación completa, con sus reglas y su explicación.

1. **Configuración (padre):** Santi, 11 años, ya tiene su billetera con historial de prueba: plantilla 10 a 13, umbral 30.000, ahorro del 20% y 20.000 disponibles. La mamá agrega en vivo a Valen, 8 años, y muestra la pestaña de términos y condiciones de cada país antes de crear su billetera.
2. **Mesada:** llegan 50.000. Pombo separa 10.000 a la meta "bici" y explica: *"¡Guardé 10 hormiguitas para tu bici! Te faltan 6 semanas 🐜"*.
3. **Compra permitida:** Santi compra un libro de 12.000. El motor responde PERMITIR, se ejecuta y Pombo lo explica a ambos.
4. **Compra con aprobación:** Santi pide un pase de juego de 45.000.
   - El motor responde PEDIR_APROBACION porque supera el umbral.
   - La mamá recibe: *"Santi quiere comprar el pase de temporada de [juego] por 45.000. Está por encima de tu límite de 30.000. Le quedarían 3.000 esta semana."*
   - La mamá aprueba, se ejecuta `transaction.approve` y Pombo le explica a Santi.
5. **Sospechoso:** entran 5 cargos de 2.000 en 3 minutos de un comercio nuevo.
   - El detector pausa, congela la tarjeta (`card.manage`) y avisa.
   - Pombo le explica a Santi qué pasó y por qué.
6. **Transparencia:** se muestra el registro de auditoría con cada decisión y su motivo, se descarga el extracto de Santi (3.000 disponibles y 60.000 en la meta) y se genera el reporte fiscal anual desde los movimientos.

---

## 9. Por qué gana (criterios de evaluación)

| Criterio | Argumento |
|---|---|
| **Impacto (30%)** | Lleva la banca agéntica de Belo a la familia: un segmento nuevo y adquisición del padre a través del hijo. Es educación financiera desde chicos. |
| **Innovación (20%)** | No es otra billetera con tope fijo: es un agente que explica, enseña y detecta, adaptado a la edad, con un personaje propio. |
| **Viabilidad técnica (20%)** | La arquitectura separa el LLM de la ejecución, el motor de reglas es testeable y el mock usa las mismas herramientas del MCP real. |
| **Viabilidad de implementación (20%)** | Se monta sobre las herramientas que Belo ya publicó (`card.manage`, `transaction.approve`…) y sobre su modelo de "el agente propone, vos decidís". |
| **Presentación (10%)** | Pombo hace la historia memorable, y la demo cuenta una semana en la vida de Santi. |

---

## 10. Plan de trabajo sugerido (4 personas)

| Persona | Foco |
|---|---|
| 1 | Mock de Belo MCP, modelo de datos y backend |
| 2 | Motor de reglas, detector de riesgo y tests |
| 3 | Agente Pombo: prompts por edad, tool calling y explicaciones |
| 4 | Frontend Padre y Kids, identidad visual de Pombo, pitch y publicaciones de Construye en Público |

**Hitos:**
- **Viernes:** esqueleto, mock y reglas.
- **Sábado:** Pombo, aprobaciones y frontend.
- **Domingo:** demo pulida, pitch y README del repositorio.

**Recordatorios:**
- Repositorio público.
- No usar datos reales.
- Registrar el belotag en Equipos si alguien tiene cuenta.
- Mandar las publicaciones al grupo de Construye en Público antes del martes 1 de diciembre.

---

## 11. Ideas para después (roadmap)

- Tareas del hogar pagadas: el padre crea "tender la cama = 2.000" y Pombo paga cuando el padre confirma.
- "Pombo duda": antes de una compra impulsiva, el niño espera 24 horas y Pombo pregunta si todavía la quiere.
- Metas compartidas entre hermanos o con aporte de los abuelos.
- Ahorro en dólares digitales para la meta (con permiso del padre y edad mínima).
- Pagos por Pix o QR en tiendas físicas cuando Belo los habilite para agentes.
- Graduación: a los 18 años, migración a una cuenta Belo propia con el historial como "pasaporte financiero".

---

## 12. Riesgos y preguntas abiertas

- ¿Belo permitirá sub-cuentas o usuarios autorizados en su MCP? Si no, ¿se modela como una tarjeta adicional del padre?
- Edad mínima por país y requisitos específicos del regulador para cuentas de menores.
- Validez de los textos de términos y condiciones de cada país; pendiente de revisión legal antes de usar la app con familias reales.
- Cómo atribuir los rendimientos de la billetera hija en cada régimen fiscal.
- Moderación del chat con Pombo: filtros de contenido y qué hacer si el niño cuenta algo preocupante (escalar al padre sin romper la confianza).
- Costo del LLM por familia: usar un modelo pequeño para las explicaciones y uno grande solo para casos de riesgo.

---

### Fuentes consultadas

- [Belo lanza un protocolo para que agentes de IA operen cuentas en pesos, reales, dólares y cripto (Startup Journal)](https://www.startupjournal.io/article/belo-agentic-banking-mcp-agentes-ia-cuentas-pesos-reales-dolares-cripto)
- [belo Agentic Banking (landing)](https://agentic.belo.app/)
- [Billetera argentina lanza su banca agéntica (iProUP)](https://www.iproup.com/finanzas/72121-inteligencia-artificial-bancos-como-acceder-sistema-argentino-automatiza-cuenta)
- [Mercado Pago suma control parental a las cuentas de menores (La Nación)](https://www.lanacion.com.ar/tecnologia/mercado-pago-suma-control-parental-a-las-cuentas-de-menores-de-edad-para-tener-un-mejor-control-de-nid28112024/)
- [Mendoza regula el uso de billeteras virtuales por menores (Marval)](https://www.marval.com/Publicacion/mendoza-regula-el-uso-de-billeteras-virtuales-por-menores-17191?lang=es)
- Brief del reto Banca agéntica en HackRadar 30X
