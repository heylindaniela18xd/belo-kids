# BK-6. Arquitectura, estados y contratos internos del MVP

Decisión de arquitectura de Belo Kids para la Etapa 1 (épica BK-1). Habilita BK-7 (proveedor y adaptador), BK-9 (familias, roles y billeteras) y BK-10 (reglas y riesgo). Fuente: `belo-kids.md` secciones 5 y 7 (sin modificar). No contiene código de implementación.

## Resumen en diez líneas

1. El agente propone, el motor determinista decide, el titular aprueba y solo el backend ejecuta.
2. Un orquestador único es dueño del estado de cada propuesta y de la guardia de ejecución previa a llamar al proveedor.
3. Pombo (LLM) no es de confianza: su salida se valida contra esquema y solo lee datos.
4. Resultados de decisión: `PERMITIR`, `PEDIR_APROBACION`, `BLOQUEAR`. Gana la mayor severidad. Un bloqueo no se salta con aprobación.
5. El riesgo solo sube la severidad: medio pide aprobación, alto bloquea y congela.
6. La aprobación está unida a `hash_propuesta`. Tras aprobar se reevalúa siempre con el saldo y el riesgo de ese momento.
7. No se reserva mientras la aprobación está pendiente. Se reserva al reevaluar, se debita al confirmar el proveedor, se libera si rechaza y se retiene si es incierto.
8. Un resultado incierto se concilia por referencia. Se reintenta con la misma clave solo si el adaptador garantiza idempotencia. Si no se resuelve, `requiere_revision`.
9. Importes enteros con exponente y moneda, tiempos en UTC, períodos en la zona horaria de la familia.
10. Auditoría de solo agregar con hash encadenado. Las fallas internas bloquean, nunca permiten.

## Documentos

| Archivo | Contenido |
|---|---|
| `01-arquitectura.md` | Invariantes, diagrama de componentes, fronteras de confianza, roles y permisos, qué ejecuta el backend y qué consulta Pombo |
| `02-flujos.md` | Diagramas de secuencia: compra permitida, compra con aprobación, congelamiento por riesgo, congelamiento manual del padre, aprobada con saldo cambiado e incertidumbre del proveedor |
| `03-estados-y-politicas.md` | Máquinas de estados, estados terminales, precedencia bloqueo y aprobación, tiempos y expiración, idempotencia, guardia de ejecución |
| `04-contratos.md` | Índice de esquemas, versionado, hash, catálogo de 20 interacciones (productor, consumidor, datos mínimos, error), traducción de la salida de Pombo de BK-23, sobre de errores, capacidades del adaptador |
| `05-decisiones-y-preguntas-abiertas.md` | Decisiones D1 a D19, preguntas abiertas OQ-1 a OQ-18 con valor por defecto y dueño, inconsistencias del spec |
| `contracts/v1/*.schema.json` (raíz del repo) | Nueve esquemas JSON Schema 2020-12, incluidas la política de gasto y la salida de Pombo (`PomboOutput`) |
| `contracts/v1/examples/` | 29 ejemplos sintéticos y versionados (escenario de Santi, ARS, viernes 2026-11-27) |
| `contracts/scripts/validar-contratos.mjs` | Script de validación: 157 comprobaciones, incluidos contraejemplos, hashes, cadena de auditoría y coherencia entre política, decisiones y saldo |

## Cómo se valida

```
npm install --no-save ajv ajv-formats
node contracts/scripts/validar-contratos.mjs contracts/v1
```

Se corre desde la raíz del repo. Requiere `ajv` y `ajv-formats`; la primera línea los instala sin agregarlos al proyecto.

## Dónde vive cada parte

| Parte | Ubicación |
|---|---|
| Documentos `01` a `05` y este README | `docs/arquitectura/` |
| Esquemas y ejemplos | `contracts/v1/` en la raíz, para que el código lo importe |
| Validador | `contracts/scripts/validar-contratos.mjs`, pensado para la integración continua |

## Qué consume cada ticket

| Ticket | Lee primero |
|---|---|
| BK-7 | `contracts/v1/ejecucion.schema.json`, `04-contratos.md` secciones 2 y 4 (mapeo y lista blanca, D18), `02-flujos.md` F1 y F5, OQ-4 y OQ-6 (cerradas por BK-8: F3 solo en el simulador), OQ-17 y OQ-18 |
| BK-9 | `saldo.schema.json`, `auditoria.schema.json`, `01-arquitectura.md` sección de roles, `03-estados-y-politicas.md` secciones 2 y 7, OQ-5, OQ-7, OQ-8, OQ-14 |
| BK-10 | `decision.schema.json` (incluye `riesgo` y `acciones`), `03-estados-y-politicas.md` sección 3, OQ-1 a OQ-3, OQ-9, OQ-10, OQ-12 |
