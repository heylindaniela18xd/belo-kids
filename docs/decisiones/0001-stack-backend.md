# BK-32 · Propuesta de stack y estructura del backend

**Estado:** propuesta de decisión en revisión (BK-32), 2026-11-28. El PR solicita aceptar este stack; no implementa el servicio. **Alcance:** demo y esqueleto que después puedan extender BK-7, BK-9, BK-10 y BK-17. BK-6 aún está en PR 2; `docs/arquitectura/` y `contracts/v1/` se leyeron en su worktree. [Fuentes: BK-6 `docs/arquitectura/README.md` §§ Resumen/Cómo se valida; `belo-kids.md` §7.]

## Recomendación en una frase

Adoptar **Node.js 24 + TypeScript + Fastify + npm**, un solo servicio modular, **Ajv 8 y ajv-formats 3** para JSON Schema 2020-12, y **SQLite local** para la demo con una frontera de repositorio que permita cambiar luego a Postgres. Pombo va detrás de `PomboProvider`; el orquestador, el motor de reglas y el adaptador Belo permanecen separados. La revisión y mezcla de este PR ratifican la decisión. [Fuentes para la separación: `belo-kids.md` §§7.2–7.4; BK-6 `01-arquitectura.md` §§1–3; BK-17 `plan-implementacion.md` §§1–3. Elecciones concretas de versión, servidor y almacenamiento: **propuesta BK-32**, no decisión previa.]

## 1. Comparación de lenguaje y entorno

| Opción | Ventajas para este repo | Costos y riesgos | Juicio |
|---|---|---|---|
| Node.js + TypeScript | Comparte runtime y librería Ajv con los validadores `.mjs` de BK-6/BK-22; tipos explícitos en fronteras, estados y adaptadores; el spec ya sugiere motor puro en TS. | Compilación y tipos no reemplazan la validación en ejecución; migrar el corredor Python de BK-18 requiere trabajo. | **Recomendada**: menor fricción de contratos y una base clara para varios tickets. |
| Node.js + JavaScript | Reutiliza Ajv y el runtime de prototipos sin compilación. | Menos ayuda estática para estados, monedas, resultados inciertos e interfaces entre tickets; mayor disciplina manual de JSDoc/pruebas. | Posible para un prototipo pequeño, menos robusta para este núcleo. |
| Python + FastAPI | Buen tipado gradual y ecosistema de evaluación; el corredor de referencia BK-18 ya es Python. | Los verificadores de contratos/prompts seguirían necesitando Node/Ajv; habría dos runtimes en desarrollo/CI y que rehacer o envolver las verificaciones existentes. | Válida si el equipo domina Python, pero aquí aumenta la integración. |

[Fuentes: `belo-kids.md` §7.4; BK-6 `README.md` §§Resumen/Cómo se valida y `01-arquitectura.md` §1; BK-18 `plan-evaluacion-pombo.md` §§5.5, 8 OQ-18-1; BK-22 `prompts/pombo/v1/verificar.mjs` líneas 30–37. Los juicios son inferencia BK-32.]

**Versión y gestor propuestos:** Node.js **24 como mínimo del servicio** y npm con `package-lock.json` versionado; desarrollo y CI instalan con `npm ci`. Un `package.json` y lockfile **en la raíz** permiten que los validadores `.mjs` bajo `contracts/` y `prompts/` resuelvan la misma instalación de Ajv; `backend/` contiene el servicio, sin workspace. Los prototipos siguen abriéndose sin instalar. No se verificaron aquí la vigencia oficial de Node 24, la versión npm incluida, ni la compatibilidad de cada paquete con Node 24: confirmarlas en documentación oficial y en CI al abrir el ticket de esqueleto. No se instala nada en BK-32. [Fuente de necesidad de Node existente: BK-6 `README.md` §Cómo se valida; BK-22 `verificar.mjs`; elección de versión/gestor: propuesta BK-32, **no verificada contra fuentes oficiales**.]

**Servidor:** Fastify por su encapsulación de rutas/plugins y superficie pequeña; Express sigue siendo viable si el equipo ya lo domina. Ninguno debe tomar decisiones de negocio en handlers: autenticar/validar y delegar al orquestador. Versión y compatibilidad Fastify–Node 24 sin verificar aquí. [Fuentes: `belo-kids.md` §7.4 menciona ambos; BK-6 `01-arquitectura.md` §§2–3 separa API y orquestador. Elección Fastify: propuesta BK-32.]

## 2. Contratos y validación

`contracts/v1/` queda en la **raíz** como fuente de verdad de los ocho JSON Schema Draft 2020-12; el backend importa sus archivos, compila validadores Ajv 2020 al inicio y falla de forma segura si un esquema no carga. Validar al cruzar API, salida de Pombo y respuesta/evento de Belo; TypeScript solo complementa esta validación. Mantener el validador de BK-6 y el de BK-22 como verificaciones independientes. `PomboOutput` de BK-23/BK-18 requiere un esquema propio y una traducción explícita a `propuesta.schema.json`; `decision_sugerida` se audita y no gobierna el motor. [Fuentes: BK-6 `04-contratos.md` §§1, 2.1, 4; `01-arquitectura.md` §4; `contracts/scripts/validar-contratos.mjs`; BK-18 `plan-evaluacion-pombo.md` §2.1.]

Declarar `ajv@8` y `ajv-formats@3` en el `package.json` raíz, sin `npm install --no-save` en CI. La resolución ascendente de módulos permite que el validador BK-6 ubicado bajo `contracts/` encuentre `node_modules` de la raíz; el de BK-22 usa `AJV_DIR` y debe recibir la raíz del repo. El ticket del esqueleto comprobará ambos scripts con el lockfile real. No se modifica ningún validador en BK-32. [Fuentes: BK-6 `README.md` §Cómo se valida y `contracts/scripts/validar-contratos.mjs` imports; BK-22 `verificar.mjs` líneas 1–40.]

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
      RealBeloAdapter.ts   # futuro, detrás de configuración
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
evals/pombo/              # casos, parámetros, esquemas y corredor TS de BK-18
prototypes/kids/          # HTML/JS autocontenido existente
prototypes/padre/         # HTML/JS autocontenido existente
```

Los tests de dominio junto a `backend/test/` prueban la guardia, revaluación tras aprobar, idempotencia, saldo/reserva y auditoría; `evals/pombo/` mide salidas y fallbacks, sin mezclar esa puerta de calidad con pruebas unitarias. Reescribir el corredor Python de BK-18 en TS y conservar los 41 JSON, reglas y mutaciones como vectores de paridad; el `.py` actual es referencia, no dependencia de producción. [Fuentes: BK-6 `01-arquitectura.md` §§1–3, `03-estados-y-politicas.md` §§3, 5–6; BK-17 `plan-implementacion.md` §§2, 7; BK-18 `plan-evaluacion-pombo.md` §§2, 5.5, 8 OQ-18-1. Árbol: propuesta BK-32.]

## 4. Persistencia de demo y ruta posterior

**SQLite en `backend/data/demo.sqlite`**, ignorado por Git, con migraciones y un seed sintético versionado. `npm run demo:reset` debe **cerrar el servicio o exigirlo detenido**, reemplazar solo el archivo demo conocido, aplicar migraciones y cargar Santi/Valen y el historial pactado; debe ser idempotente y rechazar cualquier ruta distinta de la demo. Reinicio explícito antes de la presentación; el simple reinicio del proceso conserva el estado para que Kids y Padre vean la misma compra. [Fuentes de recorrido: `belo-kids.md` §8; `prototypes/padre/README.md` §Recorrido; BK-6 `01-arquitectura.md` §3. Implementación SQLite/reset: **supuesto BK-32**.]

Transacciones de SQLite deben agrupar **estado + reserva/libro mayor + evento de auditoría** y proteger cambios de versión; el simulador Belo debe persistir sus referencias y claves de idempotencia en la misma base demo o coordinar su resultado explícitamente. Un proceso escritor único es el límite operativo de esta propuesta; no vender SQLite como solución multinstancia. Para almacenamiento real, sustituir `persistence/sqlite` por Postgres, conservar puertos/contratos, añadir migraciones y pruebas de concurrencia, aislamiento y recuperación; la semántica de `incierta`/conciliación no cambia. El spec sugiere Postgres/Supabase para despliegue, no obliga a usarlo en la demo. [Fuentes: BK-6 `01-arquitectura.md` I5/I7/I8 y §3, `03-estados-y-politicas.md` §§5–6, `05-decisiones-y-preguntas-abiertas.md` D8–D12; `belo-kids.md` §7.4. Límite operativo: supuesto BK-32.]

**Driver SQLite:** seleccionar y verificar en ticket de esqueleto uno con transacciones y soporte de Node 24 (por ejemplo `better-sqlite3`); no se fija versión ni se instala aquí. El módulo nativo puede requerir compilación en la máquina de demo: riesgo concreto para el arranque offline, cubierto por `npm ci` y prueba de reset en el entorno de demo antes de depender de él. [Propuesta BK-32; compatibilidad no verificada.]

## 5. Configuración y secretos

Proponer `backend/.env.example` **sin credenciales**:

```dotenv
APP_ENV=development
PORT=3000
DEMO_DB_PATH=backend/data/demo.sqlite
BELO_PROVIDER=mock
POMBO_PROVIDER=mock
POMBO_MODEL=
POMBO_TIMEOUT_MS=2500
POMBO_FORCE_MOCK=true
# GEMINI_API_KEY=  # solo en gestor de secretos o .env local ignorado
```

Validar env al arranque: `POMBO_PROVIDER` solo `mock|gemini`, plazo positivo y acotado, `POMBO_MODEL` obligatorio únicamente con Gemini y `POMBO_FORCE_MOCK=false`; en desarrollo/pruebas el modo seguro es mock. En CI no se requiere clave. En despliegue, inyectar clave mediante gestor de secretos; `.env` local y base demo ignorados por Git; nunca clave en prompts, frontends, fixtures, logs ni auditoría. `2500` ms es **provisional** (OQ-16), no una garantía. `BELO_PROVIDER` y `DEMO_DB_PATH` son **propuesta BK-32**, no variables ya acordadas. [Fuentes: BK-17 `plan-implementacion.md` §§2–3, 6; BK-6 `05-decisiones-y-preguntas-abiertas.md` D17/OQ-16; `belo-kids.md` §6.4.]

## 6. Un comando de verificación

Tras integrar BK-6/BK-22, documentar desde la raíz **`npm run verify`**. El script raíz debe ejecutar, en orden, compilación TS, pruebas Node (`node --test` sobre JS compilado), contratos BK-6, verificador BK-22, `node prototypes/kids/check.cjs`, `node prototypes/padre/check.cjs` y, cuando BK-18 esté portado, la evaluación determinista `evals/pombo` en modo oráculo/mutaciones. La parte BK-18 debe verificar paridad con los resultados de referencia; no correr `agente_real` ni pedir claves en el comando offline. `npm ci` prepara dependencias antes de `npm run verify`; la implementación debe fijar la resolución de Ajv indicada en §2. **Comando propuesto, aún no ejecutable en main** porque faltan los merges y el esqueleto. [Fuentes: BK-6 `README.md` §Cómo se valida; BK-22 `verificar.mjs` cabecera; `prototypes/kids/README.md` y `prototypes/padre/README.md` §Validación; BK-18 `plan-evaluacion-pombo.md` §§5.4–5.5.]

## 7. Prototipos y demo integrada

Mantener `prototypes/` abrible como archivos HTML/JS sin instalar nada; no volverlos parte del build ni servirlos desde Fastify. Para BK-31, una **capa de integración de demo** en las páginas o un frontend aparte puede llamar a `http://localhost:3000` con URL configurable en el entorno de demo y CORS limitado al origen local; la autenticación/identidad de demo se resuelve en backend y nunca se acepta el rol enviado sin verificación. Con apertura `file://`, definir un origen local permitido de forma explícita o usar un servidor estático mínimo para la **demo integrada**, sin alterar el modo autónomo de los prototipos. **Supuesto:** BK-31 todavía no tiene plan local consultable; la forma final de conexión la confirma ese ticket. [Fuentes: `prototypes/kids/README.md` §Alcance de simulación; `prototypes/padre/README.md` introducción y §Diseño y límites; BK-6 `01-arquitectura.md` §§4–5. Integración: propuesta BK-32.]

## 8. Ticket posterior a la decisión

Crear **un ticket de esqueleto backend** antes de BK-7/9/10/17, tras ratificar esta propuesta: Node 24/TS/Fastify/npm, contratos y configuración, puertos de persistencia y módulos vacíos con fronteras claras. Criterios: `npm ci && npm run verify` pasa offline; Ajv valida esquemas/ejemplos de BK-6 y BK-22; servicio arranca en mock sin credenciales; `demo:reset` carga y reinicia datos reproducibles; un test de transacción demuestra estado+auditoría atómicos y un reintento no duplica; Pombo no tiene acceso a adaptador de escritura. BK-7 implementa adaptadores Belo, BK-9 familias/libro/aprobaciones, BK-10 reglas/riesgo, BK-17 Pombo dentro del esqueleto, sin redebatir stack. **Este PR no crea el ticket.** [Fuentes: BK-6 `README.md` §Qué consume cada ticket y `01-arquitectura.md` I1–I8; BK-17 `plan-implementacion.md` §7. Criterios: propuesta BK-32.]

## 9. Preguntas abiertas y riesgos

| Pendiente | Recomendación concreta / efecto |
|---|---|
| **Ratificación del stack** | La revisión y mezcla de este PR confirman o ajustan la propuesta antes de crear el esqueleto. [BK-32, propuesta de decisión.] |
| **BK-22 frente a BK-23/BK-6** | BK-22 aún tiene dos esquemas de salida por tarea, mientras BK-6 D17/BK-18 esperan `PomboOutput` único. Adaptar BK-22 o acordar traductor versionado **antes de BK-17**; no afecta la elección TS. [BK-22 `README.md` §§Estructura/Entradas; BK-18 `plan-evaluacion-pombo.md` §2.1 OQ-18-9; BK-6 `04-contratos.md` §2.1.] |
| **Python de BK-18** | Portar corredor a TS conservando JSON y casos, y comparar resultados; no operar dos runtimes por un prototipo de referencia. [BK-18 `plan-evaluacion-pombo.md` §§5.5, 8 OQ-18-1.] |
| **Persistencia demo** | Confirmar que un proceso escritor y reset explícito sirven a BK-31. Si se requieren instancias concurrentes o acceso remoto, usar Postgres desde el comienzo. [`belo-kids.md` §7.4; BK-6 `01-arquitectura.md` I5/I7; supuesto BK-32.] |
| **Compatibilidad de herramientas** | Verificar versiones oficiales de Node/Fastify/driver/Ajv, compatibilidad de Node 24 y compilación en la laptop de demo al crear el esqueleto. No verificado aquí. [Propuesta BK-32.] |
| **Proveedor real de Belo** | Mantener capacidades de idempotencia y consulta por referencia configuradas; no reintentar un incierto sin garantía. [BK-6 `04-contratos.md` §4; `05-decisiones-y-preguntas-abiertas.md` OQ-4/OQ-6.] |
| **Timeout y Gemini** | Medir 2500 ms en la red real y confirmar identificador/API del modelo antes de activarlo; default mock y fallback local. [BK-6 OQ-16; BK-17 `plan-implementacion.md` §§2–3, 7.] |
| **Datos de menores y auditoría** | Usar datos sintéticos en demo; definir retención/acceso y borrado con seguridad/legal antes de datos reales. No guardar conversación cruda ni claves. [`belo-kids.md` §6.4; BK-6 `05-decisiones-y-preguntas-abiertas.md` OQ-13/OQ-14; BK-17 §6.] |

**Nota de prioridad de fuentes:** la mención de BK-8 como dueño del stack en BK-17 §7–8 es anterior a la asignación de BK-32, que prepara esta propuesta. No se trata como una decisión técnica contradictoria. BK-23 menciona Postgres para un despliegue posterior; SQLite aquí solo se propone para la demo local. [Fuentes: BK-17 `plan-implementacion.md` §§7–8; `belo-kids.md` §7.4.]
