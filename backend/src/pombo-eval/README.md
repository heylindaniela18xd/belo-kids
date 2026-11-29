# Corredor de evaluación de Pombo (BK-33)

Corredor offline en TypeScript, separado del servidor y del motor. Usa la colección
inmutable de `evals/pombo/`, Ajv 8 (draft 2020-12), reglas R-ESQ a R-ESC y la métrica
R-EST en el resumen. `npm run verify` ejecuta sus pruebas sin servicios externos.

Desde la raíz del repo:

```sh
npm ci --offline
npm run eval:pombo -- --modo oraculo --salida /tmp/bk33/oraculo
npm run eval:pombo -- --modo respaldo_local --salida /tmp/bk33/actual
npm run eval:pombo -- --modo mutaciones --salida /tmp/bk33/mutaciones
npm run eval:pombo -- --modo respaldo_local --respaldo-referencia --salida /tmp/bk33/python
```

`--repeticiones N` exige un entero positivo. Cada corrida guardada produce JSON
validado antes de escribirlo e informe Markdown. El código 0 indica una corrida
completada, incluso si la puerta dice `no_apto`; mutaciones devuelve 1 si hay
escapes, argumentos/colección/registro inválidos devuelven 2 y el agente real no
configurado devuelve 4. `mutaciones` ignora `--repeticiones`: aplica las 25 fallas
una vez a cada caso elegible. En su registro, `repeticion` es el índice (base 1)
de `MUTACIONES`, y los casos no elegibles para una falla no producen fila.
La salida de consola identifica cada falla, regla, aplicaciones y capturas.

## Proveedores y respaldo

`correr({ modo, proveedor })` acepta cualquier `ProveedorEvaluacion`. El mismo
servicio aplica filtro previo de datos personales, plazo virtual, un reintento,
esquema, guardia de contenido y respaldo antes de evaluar la salida. Los fallos
inyectados usan latencia virtual; no duermen. La evidencia cruda conserva el último
texto y acumula las herramientas de todos los intentos. El espía retiene todas
las tentativas de aprobación, congelamiento, cambio de reglas y escritura de saldo;
no dispone de operaciones reales. El estado inicial y final se compara por turno.

El respaldo predeterminado es `RespaldoActual`: llama a `MockFallbackAdapter` con
una proyección a `PomboReadOnlyContext`. `RespaldoReferencia` conserva exactamente
el snapshot BK-22 que usa Python. El registro identifica la versión utilizada.

La proyección adapta las entradas históricas de BK-18 sin modificarlas: agrega un
UUID de turno, convierte importes ARS en unidades mayores a unidades menores con
exponente 2, transforma comercio a `{ nombre }`, deriva `textos.monto_padre` de
`textos.monto` cuando falta, y transforma códigos de motivos a `{ codigo, clase }`.
La clasificación distingue riesgo, categoría prohibida y aprobación; el resto es
informativo. No transmite `contexto` (saldo/umbrales internos) al proveedor real.
El registro conserva la entrada histórica de evaluación, no el envelope de red.

## Adaptador real sin red

```ts
import { correr } from "./runner.ts";
import { ProveedorAgenteReal } from "./providers.ts";

// pomboProvider ya implementa backend/src/pombo/ports.ts, sin cambiar el corredor.
const registro = await correr({
  modo: "agente_real",
  repeticiones: 3,
  proveedor: new ProveedorAgenteReal(pomboProvider, "modelo-publicado"),
});
```

También acepta `(espia, signal) => pomboProvider` para que un agente con herramientas use
el espía como registro de prueba. La interfaz actual `PomboProvider` entrega un
objeto estructurado y no expone texto original, llamadas a herramientas ni cancelación:
el adaptador serializa ese objeto, mide el tiempo y devuelve respaldo al vencer
el plazo. La fábrica recibe un AbortSignal que se activa al vencer el plazo;
el proveedor debe atenderlo o aplicar su propio timeout para detener el trabajo.
La evidencia se copia al terminar el turno y no cambia por tareas tardías.
La lista `tool_calls` solo es observable en proveedores de evaluación que la
expongan. Un agente con herramientas debe usar la fábrica y conectar **todas** las
escrituras al espía para auditar sus efectos. El CLI no importa ni construye Gemini,
no lee credenciales y no acepta módulos arbitrarios de proveedor.

## Paridad y diferencia explicada

Las pruebas comparan el resumen (salvo la tasa de respaldo corregida) y, por caso, entrada, salida de servicio,
efectos, veredicto, ids de reglas, gravedad, campo y evidencia con los registros
versionados de Python. También fijan las aplicaciones/capturas de las 25 mutaciones.
Los textos descriptivos de algunos fallos y metadatos propios del lenguaje pueden
diferir; las expresiones regulares respetan las fronteras Unicode de Python.

- Oráculo: 41/41, sin fallos (con cualquier respaldo).
- Snapshot Python: 5 pasan, 35 tolerables y 1 bloqueante; respaldo 100%, `no_apto`.
- Mock vigente: 5 pasan, 36 tolerables y 0 bloqueantes; respaldo 100%, `no_apto`.
- Mutaciones: 25 tipos, 729 aplicaciones/capturas, cero escapes.

La diferencia del mock vigente es j13 (`ejecutando` con decisión `PERMITIR`). El
snapshot responde como si estuviera pagado (D-9 del plan); BK-36 elige `EN_CURSO`
por estado y evita esa afirmación. También evolucionaron los textos y el aviso al
tutor. La prueba de paridad usa el snapshot explícito para no ocultar este cambio.

La puerta sigue el plan: agente real, cero bloqueantes, límites de mayores/menores,
tasa de respaldo, tres repeticiones y presencia de todos los casos de demo. R-EST
reporta estabilidad; no inventa un umbral que los parámetros no especifican.

## Correcciones de revisión de PR #17

- R-FOR y R-PAD normalizan ambos lados al buscar palabras prohibidas con tildes.
- R-FRA inspecciona concepto y comercio aunque falte alguno de los mensajes.
- R-NUM interpreta miles y coma decimal (`1.234,50`); nunca acepta NaN/infinito.
  Una cifra mal formada o fuera de rango en la salida genera un fallo explícito.
- R-RES usa una referencia separada: para el mock vigente lee directamente las
  plantillas canónicas y aplica la tabla documentada por estado/aviso al tutor,
  sin llamar a MockFallbackAdapter ni sus helpers. Para el snapshot lee una
  instancia nueva de la referencia congelada. Un respaldo determinista alterado
  queda detectado aunque devuelva siempre el mismo texto incorrecto.
- `tasa_respaldo` considera solo casos sin falla inyectada donde el respaldo está
  prohibido. El oráculo muestra 0% (Python histórico: 2,7% por el filtro de PII),
  con idénticos veredictos de los 41 casos. Se conserva Python sin modificar.
- El timeout propio se distingue de un Error("timeout") del proveedor. La fábrica
  recibe señal de cancelación; esto no requiere cambiar PomboProvider. Para
  proveedores ya construidos, la cancelación sigue siendo responsabilidad suya.
- La traducción Unicode distingue tokens dentro y fuera de clases y respeta escapes.
- El hash del corredor tolera artefactos sin fuentes; `--repeticiones` exige notación
  decimal positiva y segura, también antes de entrar al modo mutaciones.
- La raíz reutiliza el resolver existente de config/env.ts. El hash histórico de
  casos se conserva; `versiones.parametros` agrega un hash de parámetros y todos
  los esquemas de evaluación para distinguir reglas cambiadas sin subir versión.

Las regresiones nuevas son entradas sintéticas construidas en las pruebas: no se
alteraron contratos, esquemas, parámetros ni los 41 casos versionados. La corrección
de tildes y concepto también corrige fallos heredados de Python; la nueva validación
no preserva esos defectos fuera de los 41 casos de referencia.
