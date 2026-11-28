# BK-32 · Propuesta de stack y estructura del backend

**Estado:** propuesta de decisión en revisión (BK-32), 2026-11-28. El PR solicita aceptar este stack; no implementa el servicio. **Alcance:** demo y esqueleto que después puedan extender BK-7, BK-9, BK-10 y BK-17. BK-6 aún está en PR 2; `docs/arquitectura/` y `contracts/v1/` se leyeron en su worktree. Los planes de BK-17 y BK-18 y la matriz de BK-8 citados abajo son artefactos locales de `.ai/tasks/`, **fuera del repo**; BK-22 aún está en su propio worktree. [Fuentes: BK-6 `docs/arquitectura/README.md` §§ Resumen/Cómo se valida; `belo-kids.md` §7.]

## Recomendación en una frase

Adoptar **Node.js 24.15.0 o posterior + TypeScript + Fastify + npm**, un solo servicio modular, **Ajv 8 y ajv-formats 3** para JSON Schema 2020-12, y **SQLite local** para la demo con una frontera de repositorio que permita cambiar luego a Postgres. Pombo va detrás de `PomboProvider`; el orquestador, el motor de reglas y los conectores de Belo permanecen separados. La demo combina el recorrido infantil simulado con **dos momentos reales de Belo**: consulta de saldo y transferencia confirmada por el titular. La revisión y mezcla de este PR ratifican la decisión. [Fuentes para la separación: `belo-kids.md` §§7.2–7.4; BK-6 `01-arquitectura.md` §§1–3 y `04-contratos.md` §2.1; BK-8 `matriz-capacidades-mcp-belo.md` §§2.1–3 (artefacto local, fuera del repo). Versión y despliegue: propuesta BK-32; alcance real elegido por el usuario en la revisión de 2026-11-28.]

## 1. Comparación de lenguaje y entorno

| Opción | Ventajas para este repo | Costos y riesgos | Juicio |
|---|---|---|---|
| Node.js + TypeScript | Comparte runtime y librería Ajv con los validadores `.mjs` de BK-6/BK-22; tipos explícitos en fronteras, estados y adaptadores; el spec ya sugiere motor puro en TS. | Compilación y tipos no reemplazan la validación en ejecución; migrar el corredor Python de BK-18 requiere trabajo. | **Recomendada**: menor fricción de contratos y una base clara para varios tickets. |
| Node.js + JavaScript | Reutiliza Ajv y el runtime de prototipos sin compilación. | Menos ayuda estática para estados, monedas, resultados inciertos e interfaces entre tickets; mayor disciplina manual de JSDoc/pruebas. | Posible para un prototipo pequeño, menos robusta para este núcleo. |
| Python + FastAPI | Buen tipado gradual y ecosistema de evaluación; el corredor de referencia BK-18 ya es Python. | Los verificadores de contratos/prompts seguirían necesitando Node/Ajv; habría dos runtimes en desarrollo/CI y que rehacer o envolver las verificaciones existentes. | Válida si el equipo domina Python, pero aquí aumenta la integración. |

[Fuentes: `belo-kids.md` §7.4; BK-6 `README.md` §§Resumen/Cómo se valida y `01-arquitectura.md` §1; BK-18 `plan-evaluacion-pombo.md` §§5.5, 8 OQ-18-1; BK-22 `prompts/pombo/v1/verificar.mjs` líneas 30–37. Los juicios son inferencia BK-32.]

**Versión y gestor propuestos:** Node.js **>=24.15.0** para el servicio (`engines.node` cuando se cree `package.json`) y npm con `package-lock.json` versionado; desarrollo y CI instalan con `npm ci`. Un `package.json` y lockfile **en la raíz** permiten que los validadores `.mjs` bajo `contracts/` y `prompts/` resuelvan la misma instalación de Ajv; `backend/` contiene el servicio, sin workspace. Los prototipos siguen abriéndose sin instalar. La versión mínima se verifica en §4; la versión npm incluida y compatibilidad concreta de Fastify/Ajv con esa versión se comprobarán en el ticket de esqueleto. [Fuentes: BK-6 `README.md` §Cómo se valida; BK-22 `verificar.mjs` (worktree, fuera de main); Node `doc/api/sqlite.md` v24.22.3, consultado 2026-11-28.]

**Servidor:** Fastify por su encapsulación de rutas/plugins y superficie pequeña; Express sigue siendo viable si el equipo ya lo domina. Ninguno debe tomar decisiones de negocio en handlers: autenticar/validar y delegar al orquestador. Versión y compatibilidad Fastify–Node 24 sin verificar aquí. [Fuentes: `belo-kids.md` §7.4 menciona ambos; BK-6 `01-arquitectura.md` §§2–3 separa API y orquestador. Elección Fastify: propuesta BK-32.]

## 2. Contratos y validación

`contracts/v1/` queda en la **raíz** como fuente de verdad de los ocho JSON Schema Draft 2020-12; el backend importa sus archivos, compila validadores Ajv 2020 al inicio y falla de forma segura si un esquema no carga. Validar al cruzar API, salida de Pombo y respuesta/evento de Belo; TypeScript solo complementa esta validación. Mantener el validador de BK-6 y el de BK-22 como verificaciones independientes. `PomboOutput` de BK-23/BK-18 requiere un esquema propio y una traducción explícita a `propuesta.schema.json`; `decision_sugerida` se audita y no gobierna el motor. [Fuentes: BK-6 `04-contratos.md` §§1, 2.1, 4; `01-arquitectura.md` §4; `contracts/scripts/validar-contratos.mjs`; BK-18 `plan-evaluacion-pombo.md` §2.1.]

Declarar `ajv@8` y `ajv-formats@3` en el `package.json` raíz, sin `npm install --no-save` en CI. La resolución ascendente de módulos permite que los validadores BK-6 y BK-22 encuentren `node_modules` de la raíz sin `AJV_DIR`. BK-22 exige pasar `--contratos contracts/v1`. El ticket del esqueleto comprobará ambos scripts con el lockfile real. No se modifica ningún validador en BK-32. [Fuentes: BK-6 `README.md` §Cómo se valida y `contracts/scripts/validar-contratos.mjs` imports; BK-22 `verificar.mjs` líneas 1–40 (worktree, fuera de main).]

## 3. Árbol propuesto (ilustrativo; no creado)

```text
package.json  package-lock.json  # scripts y dependencias en la raíz
backend/
  tsconfig.json  .env.example
  src/
    app.ts                 # Fastify: rutas, auth, errores, inyección
    config/                # env validado, selección de adaptadores
    api/                   # handlers delgados; no lógica de dinero
    orchestrator/          # estados, guardia de ejecución, idempotencia
    rules/                 # funciones puras, riesgo, políticas
    families/              # miembros, roles, consentimiento, billeteras
    approvals/             # solicitudes y expiración
    ledger/                # saldos, reservas, períodos
    belo/
      BeloAdapter.ts       # contrato interno de capacidades
      MockBeloAdapter.ts   # simulador BK-7
      BeloMcpBridge.ts     # demo local: saldo + preview/confirm + conciliación
      RealBeloAdapter.ts   # integración completa posterior, con contratos revisados
    pombo/
      PomboProvider.ts
      MockFallbackAdapter.ts
      GeminiAdapter.ts
      FallbackProvider.ts  # timeout, validación, respaldo
      read-context/        # consultas permitidas de una billetera
      translate-output.ts  # PomboOutput -> propuesta v1
    audit/                 # eventos append-only, hash encadenado
    notifications/         # interfaz; demo puede consultar estado
    scheduler/             # expiración y conciliación vía orquestador
    contracts/             # carga/compilación Ajv; no copia de schemas
    persistence/
      ports/               # transacción y repositorios de dominio
      sqlite/              # implementación demo y migraciones
  test/                    # unitarias e integración; fixtures sintéticos
  scripts/                 # seed/reset local y utilidades de verificación
  data/                    # archivo SQLite local, ignorado por Git
contracts/v1/             # BK-6, raíz, tras merge de PR 2
contracts/scripts/
prompts/pombo/v1/          # BK-22, tras su integración
evals/pombo/              # destino posterior para casos y corredor de BK-18
prototypes/kids/          # HTML/JS autocontenido existente
prototypes/padre/         # HTML/JS autocontenido existente
```

Este árbol representa la **estructura objetivo**, no obliga a crear cada carpeta antes de tener el recorrido de la demo. Los tests de dominio junto a `backend/test/` prueban la guardia, revaluación tras aprobar, idempotencia, saldo/reserva y auditoría; `evals/pombo/` mide salidas y fallbacks, sin mezclar esa puerta de calidad con pruebas unitarias. El corredor Python de BK-18 y sus 41 casos sirven como referencia; portarlo a TS es una mejora posterior. [Fuentes: BK-6 `01-arquitectura.md` §§1–3, `03-estados-y-politicas.md` §§3, 5–6; BK-18 `plan-evaluacion-pombo.md` §§2, 5.5, 8 OQ-18-1 (artefacto local, fuera del repo). Árbol: propuesta BK-32.]

## 4. Persistencia de demo y ruta posterior

**SQLite en `backend/data/demo.sqlite`**, ignorado por Git, con migraciones y un seed sintético versionado. `npm run demo:reset` debe **cerrar el servicio o exigirlo detenido**, reemplazar solo el archivo demo conocido, aplicar migraciones y cargar Santi/Valen y el historial pactado; debe ser idempotente y rechazar cualquier ruta distinta de la demo. Reinicio explícito antes de la presentación; el simple reinicio del proceso conserva el estado para que Kids y Padre vean la misma compra. [Fuentes de recorrido: `belo-kids.md` §8; `prototypes/padre/README.md` §Recorrido; BK-6 `01-arquitectura.md` §3. Implementación SQLite/reset: **supuesto BK-32**.]

Transacciones de SQLite deben agrupar **estado + reserva/libro mayor + evento de auditoría** y proteger cambios de versión; el simulador Belo debe persistir sus referencias y claves de idempotencia en la misma base demo o coordinar su resultado explícitamente. Para la transferencia real, guardar el `transactionId` que devuelve la preview **antes** de confirmar y conciliar por ese identificador con `belo_get_transaction`; la clave interna no viaja al MCP. Un proceso escritor único es el límite operativo de esta propuesta; no vender SQLite como solución multinstancia. Para almacenamiento real, sustituir `persistence/sqlite` por Postgres, conservar puertos/contratos, añadir migraciones y pruebas de concurrencia, aislamiento y recuperación. El spec sugiere Postgres/Supabase para despliegue, no obliga a usarlo en la demo. [Fuentes: BK-6 `01-arquitectura.md` I5/I7/I8 y §3, `03-estados-y-politicas.md` §§5–6, `05-decisiones-y-preguntas-abiertas.md` D8–D12; BK-8 `matriz-capacidades-mcp-belo.md` §2.1 C14–C15 (artefacto local, fuera del repo); `belo-kids.md` §7.4.]

**Driver SQLite:** elegir `node:sqlite` con `DatabaseSync`, disponible sin paquete npm en Node >=24.15.0 y clasificado por Node como **release candidate** (Stability 1.2). La implementación debe iniciar la transacción con `BEGIN IMMEDIATE`, confirmar con `COMMIT` y revertir con `ROLLBACK` ante errores; verificar en pruebas las garantías I5/I7 antes de la demo. `better-sqlite3@13` queda como alternativa si falta una capacidad: su paquete 13.2.0 declara Node >=22 y contiene binarios precompilados para darwin-arm64, linux-x64 y win32-x64, aunque otras plataformas podrían necesitar compilación. [Fuentes oficiales consultadas el **2026-11-28**: [Node v24.22.3, `doc/api/sqlite.md`](https://github.com/nodejs/node/blob/v24.22.3/doc/api/sqlite.md), historial y `database.exec()`; [npm registry, `better-sqlite3` 13.2.0](https://registry.npmjs.org/better-sqlite3/13.2.0) y su tarball. Elección de driver: propuesta BK-32.]

## 5. Configuración y secretos

Proponer `backend/.env.example` **sin credenciales**:

```dotenv
APP_ENV=development
PORT=3000
DEMO_DB_PATH=backend/data/demo.sqlite
BELO_PROVIDER=mock
BELO_REAL_ENABLED=false
POMBO_PROVIDER=mock
POMBO_MODEL=
POMBO_TIMEOUT_MS=2500
POMBO_FORCE_MOCK=true
# GEMINI_API_KEY=  # solo en gestor de secretos o .env local ignorado
```

Validar env al arranque: `POMBO_PROVIDER` solo `mock|gemini`, plazo positivo y acotado, `POMBO_MODEL` obligatorio únicamente con Gemini y `POMBO_FORCE_MOCK=false`; en desarrollo/pruebas el modo seguro es mock. `BELO_PROVIDER=mock` mantiene los seis pasos infantiles en el simulador, mientras `BELO_REAL_ENABLED` habilita **solo** el segmento de saldo y transferencia real en una instancia local controlada. En CI y en el enlace público permanece `false`, sin OAuth ni permiso de operación. En la instancia local, el titular concede OAuth interactivo y los permisos de consulta/operación; los tokens se custodian fuera del repo y nunca se copian desde la sesión MCP de un chat. Inyectar la clave Gemini mediante gestor de secretos; `.env` local y base demo ignorados por Git; nunca claves/tokens en prompts, frontends, fixtures, logs ni auditoría. `2500` ms es **provisional** (OQ-16). `BELO_PROVIDER`, `BELO_REAL_ENABLED` y `DEMO_DB_PATH` son **propuesta BK-32**, no variables ya acordadas. [Fuentes: BK-6 `04-contratos.md` §2.1 y `05-decisiones-y-preguntas-abiertas.md` D17/OQ-16; `belo-kids.md` §6.4; BK-8 `matriz-capacidades-mcp-belo.md` §§1, 2.1–3 (artefacto local, fuera del repo).]

## 6. Un comando de verificación

Tras integrar BK-6/BK-22, documentar desde la raíz **`npm run verify`**. El script raíz debe ejecutar, en orden, compilación TS, pruebas Node (`node --test` sobre JS compilado), `node contracts/scripts/validar-contratos.mjs contracts/v1`, `node prompts/pombo/v1/verificar.mjs --contratos contracts/v1`, `node prototypes/kids/check.cjs`, `node prototypes/padre/check.cjs` y `node prototypes/padre/check-tyc.cjs`. Este es el **gate offline de la demo**; no exige portar el corredor de BK-18 ni llamar a Gemini/Belo reales. Antes de presentar, hacer un preflight separado: Gemini con casos sintéticos; Belo real con lectura de saldo autorizada, OAuth y permisos probados. La transferencia real se ensaya solo con consentimiento explícito del titular, destinatario y monto pequeño elegidos por él, revisando cotización/comisión y resultado; nunca entra en pruebas automáticas. `npm ci` prepara dependencias antes de `npm run verify`. **Comando propuesto, aún no ejecutable en main** porque faltan los merges y el esqueleto. [Fuentes: BK-6 `README.md` §Cómo se valida; BK-22 `verificar.mjs` cabecera (worktree, fuera de main); `prototypes/kids/README.md` y `prototypes/padre/README.md` §§Validación/TyC; BK-8 `matriz-capacidades-mcp-belo.md` §§1, 2.1 (artefacto local, fuera del repo).]

## 7. Prototipos y demo integrada

Mantener `prototypes/` abrible como archivos HTML/JS sin instalar nada y sin depender del build del backend. Para la **demo integrada con enlace público**, el mismo Fastify puede servir una copia de las páginas y assets con `@fastify/static` y exponer la API bajo `/api/` en **el mismo origen**. La copia integrada llama a esa API; los prototipos autónomos siguen funcionando como hasta ahora. La identidad y roles de demo se resuelven en backend, nunca solo desde un rol enviado por el navegador. Si el host pierde el disco al reiniciar o redesplegar, ejecutar `demo:reset` al arrancar y comunicar que el estado de prueba se reinicia; si se quiere conservar la sesión entre reinicios, montar un volumen persistente para `DEMO_DB_PATH`. **El enlace público muestra solo el recorrido simulado**; saldo y transferencia reales se muestran desde una instancia local controlada del mismo servicio con OAuth del titular. No exponer tokens, permisos de operación ni rutas reales a visitantes del enlace público. BK-8 confirma clientes MCP locales; la viabilidad de OAuth/renovación en un backend alojado está sin verificar. Enlace público y almacenamiento de la instancia quedan a cargo de BK-31. [Fuentes: `prototypes/kids/README.md` §Alcance de simulación; `prototypes/padre/README.md` introducción y §Diseño y límites; BK-6 `01-arquitectura.md` §§4–5; `belo-kids.md` §7.4; BK-8 `matriz-capacidades-mcp-belo.md` §§1, 2.1 C1 (artefacto local, fuera del repo). Hosting y mismo origen: propuesta BK-32.]

## 8. Camino mínimo para la demo del 29 de noviembre

El árbol de §3 es la estructura objetivo. Para la entrega, construir **un solo proceso Fastify** con `MockBeloAdapter` dentro del proceso, reglas como funciones puras y unas pocas tablas SQLite para familias/billeteras, propuestas/aprobaciones, saldos/reservas y auditoría. Cada transición escribe estado, saldo/reserva y evento de auditoría en **una transacción**; conserva clave de idempotencia y guardia de ejecución (BK-6 I1, I5, I7). El simulador representa las compras, cobros y congelamiento; el MCP real no ofrece esos pasos para una cuenta personal. **Además del simulador**, el mismo código en una instancia local habilita un puente MCP limitado a saldo y transferencia real. [Fuentes: `belo-kids.md` §§7.2, 8; BK-6 `01-arquitectura.md` §§1–3; BK-8 `matriz-capacidades-mcp-belo.md` §§2.1–3 (artefacto local, fuera del repo). Corte de implementación: propuesta BK-32 elegida por el usuario para este PR.]

**Pombo en la demo sí usa IA en vivo:** `GeminiAdapter` detrás de `PomboProvider` interpreta al menos un pedido y genera una explicación en el recorrido, con salida `PomboOutput` validada antes de crear propuesta. `MockFallbackAdapter` queda como respaldo determinista ante timeout, red o salida inválida; el motor sigue decidiendo y el backend ejecutando. En desarrollo/CI sigue `POMBO_PROVIDER=mock`; para la presentación se habilita Gemini con un identificador de modelo verificado, credencial fuera del repo, `POMBO_PROVIDER=gemini` y `POMBO_FORCE_MOCK=false`. Un preflight con casos sintéticos debe comprobar llamada real, esquema, latencia y fallback. Si solo responde el mock por una falla, el recorrido operativo puede continuar, pero **no demuestra IA en vivo**. [Fuentes: BK-6 `04-contratos.md` §2.1 y `03-estados-y-politicas.md` §4; BK-23 `evaluacion-llm-pombo.md` §6 (artefacto local, fuera del repo); decisión del usuario en revisión BK-32, 2026-11-28.]

Exponer únicamente las acciones y consultas que cubren los **seis pasos** de `belo-kids.md` §8: (1) configuración del caso Santi/Valen y aceptación de términos para una nueva billetera, (2) mesada con 20 % a la meta, (3) libro permitido, (4) pase de juego con aprobación y reevaluación, (5) cargos sospechosos simulados y congelamiento interno, (6) auditoría, extracto y resumen fiscal anual desde esos movimientos. La API puede agrupar rutas por recurso; no necesita endpoints para funciones no mostradas. La UI consulta el estado de aprobaciones; las expiraciones se comprueban al leer/escribir, sin proceso programador. [Fuentes: `belo-kids.md` §8; BK-6 `01-arquitectura.md` I5/I7 y `03-estados-y-politicas.md` §§2–6; `prototypes/padre/README.md` §Recorrido. Endpoints y lectura de expiración: propuesta BK-32.]

**Dos momentos adicionales de Belo real, exigidos para la demo:** (A) el titular autoriza OAuth `Consultar` en una instancia local y se muestra el saldo devuelto por `belo_get_balances`, etiquetado como cuenta real del adulto y separado de la billetera ficticia de Santi; (B) con permiso `Operar con tu cuenta`, el titular elige destinatario y monto pequeño, revisa destino, importe, moneda y comisión de `belo_preview_transfer` y **aprueba esa cotización antes de confirmar**. Si Belo devuelve `awaiting_approval`, el titular completa también la aprobación en Belo; si devuelve `approval: null`, la UI no afirma que hubo un segundo paso en Belo. Guardar el `transactionId` de la preview antes del confirm, consultar `belo_get_transaction` hasta `success`/`failed` o dejarlo explícitamente pendiente; una preview o un confirm enviado **no equivalen a dinero movido**. No crear otra preview ante un resultado incierto. El importe real y destinatario se eligen al preparar la demo; este PR no los fija ni ejecuta ninguna operación. [Fuentes: BK-8 `matriz-capacidades-mcp-belo.md` §§1, 2.1 C1/C6/C8/C14/C15/C18/C20 y §3 (artefacto local, fuera del repo); elección de ambos momentos por el usuario en revisión BK-32, 2026-11-28.]

**No bloquean esa demo:** módulo separado de notificaciones, `scheduler/`, integración completa de `RealBeloAdapter` para todas las operaciones, Postgres ni el port a TypeScript del corredor BK-18. **Sí bloquean el segmento real** el OAuth operativo en la instancia local, permiso de operación, un destinatario válido, la aprobación explícita del titular y la conciliación por `transactionId`; BK-8 solo probó lectura con permiso `Consultar` y no verificó renovación del token ni sandbox. La evaluación Python queda como referencia local; el gate offline de §6, el preflight de Gemini y la prueba controlada del puente MCP cubren la entrega. [Fuentes: BK-18 `plan-evaluacion-pombo.md` §§5.5, 8 OQ-18-1 y BK-8 `matriz-capacidades-mcp-belo.md` §§1–3 (artefactos locales, fuera del repo). Priorización: propuesta BK-32 elegida por el usuario para este PR.]

## 9. Ticket posterior a la decisión

Crear **un ticket de arranque mínimo del backend**, tras ratificar esta propuesta. Solo debe fijar Node/TS/Fastify/npm, scripts, Ajv, configuración, puertos de persistencia, SQLite transaccional y una ruta de salud; no exige crear todo el árbol de §3 antes de BK-7/9/10/17. Criterios: `npm ci && npm run verify` pasa offline tras integrar BK-6/BK-22; el servicio arranca sin credenciales con simuladores; `demo:reset` carga datos sintéticos; una prueba demuestra que estado y auditoría se confirman juntos y una clave repetida no duplica operaciones. BK-7 debe añadir el puente **limitado** de saldo y transferencia real, con OAuth, permiso de operación, preview/confirm y consulta por `transactionId`; BK-9, BK-10 y BK-17 construyen las piezas restantes del recorrido. La integración completa de Belo queda para después. Gemini en vivo y la transferencia real son criterios de la **demo integrada**, no del ticket de arranque; cada una requiere su preflight y autorización operativa. **Este PR no crea el ticket.** [Fuentes: BK-6 `README.md` §Qué consume cada ticket y `01-arquitectura.md` I1–I8; BK-8 `matriz-capacidades-mcp-belo.md` §§1–3 (artefacto local, fuera del repo); `belo-kids.md` §8. Secuencia: propuesta BK-32.]

## 10. Preguntas abiertas y riesgos

| Pendiente | Recomendación concreta / efecto |
|---|---|
| **Ratificación del stack** | La revisión y mezcla de este PR confirman o ajustan la propuesta antes de crear el arranque mínimo. [BK-32, propuesta de decisión.] |
| **BK-22 frente a BK-23/BK-6** | BK-22 aún tiene dos esquemas de salida por tarea, mientras BK-6 D17/BK-18 esperan `PomboOutput` único. Adaptar BK-22 o acordar traductor versionado **antes de BK-17**; no afecta la elección TS. [BK-22 `README.md` §§Estructura/Entradas; BK-18 `plan-evaluacion-pombo.md` §2.1 OQ-18-9; BK-6 `04-contratos.md` §2.1.] |
| **Python de BK-18** | Mantener corredor y casos como referencia para la demo; portar a TS después y comparar resultados. [BK-18 `plan-evaluacion-pombo.md` §§5.5, 8 OQ-18-1; artefacto local, fuera del repo.] |
| **Persistencia demo** | Confirmar que BK-31 aloja una sola instancia escritora y decide entre reset al arrancar o volumen persistente; si se requieren varias instancias escritoras o durabilidad de producción, migrar a Postgres. [`belo-kids.md` §7.4; BK-6 `01-arquitectura.md` I5/I7; supuesto BK-32.] |
| **Compatibilidad de herramientas** | `node:sqlite` desde 24.15.0 se verificó en documentación oficial (§4); comprobar Fastify/Ajv y el reset en la máquina de demo al abrir el esqueleto. [Propuesta BK-32.] |
| **Proveedor real de Belo** | El puente limitado de saldo y transferencia es requisito de la demo local. BK-8 Fase B confirma OAuth interactivo, herramientas `belo_*`, preview/confirm con posible `awaiting_approval`, montos decimales `ARGt` y conciliación por `transactionId`; una cuenta personal no dispone de tarjeta ni eventos de cobro. La conexión probada en BK-8 fue solo `Consultar`: permiso `Operar`, flujo OAuth del backend y una transferencia de prueba permanecen **sin verificar**. Si ese preflight falla, comunicar que el segmento real no está listo; el recorrido simulado no lo sustituye. [BK-8 `matriz-capacidades-mcp-belo.md` §§1–3 (artefacto local, fuera del repo); BK-6 `04-contratos.md` §4; decisión del usuario en revisión BK-32.] |
| **Timeout y Gemini** | Medir 2500 ms en la red real y confirmar identificador/API del modelo antes de la presentación; Gemini debe pasar el preflight en vivo y el mock cubrir fallos. [BK-6 `05-decisiones-y-preguntas-abiertas.md` OQ-16 y `04-contratos.md` §2.1; decisión del usuario en revisión BK-32.] |
| **Datos de menores y auditoría** | Usar datos sintéticos en demo; definir retención/acceso y borrado con seguridad/legal antes de datos reales. No guardar conversación cruda ni claves. [`belo-kids.md` §6.4; BK-6 `05-decisiones-y-preguntas-abiertas.md` OQ-13/OQ-14.] |

**Nota de prioridad de fuentes:** BK-17 `plan-implementacion.md` §§7–8 (artefacto local, fuera del repo) menciona BK-8 como dueño del stack, antes de la asignación de BK-32. No es una decisión técnica contradictoria. `belo-kids.md` §7.4 menciona Postgres para despliegue; SQLite aquí se propone para la demo local. La matriz posterior de BK-8 Fase B prevalece sobre supuestos de BK-6 para el proveedor real y no cambia el simulador de la demo. [Fuentes: BK-8 `matriz-capacidades-mcp-belo.md` §§2.1–3 (artefacto local, fuera del repo); `belo-kids.md` §7.4.]
