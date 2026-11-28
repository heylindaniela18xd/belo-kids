# Plantillas de prompts de Pombo, versión 1.2.0

Plantillas versionadas para que Pombo, el asistente de Belo Kids, haga dos trabajos: **interpretar** lo que escribe el niño y **explicar** una decisión que ya tomó el sistema. Origen: ficha editorial BK-16 (v2) y contratos BK-6 (v1).

El principio rector es "el agente propone, el motor decide, el padre autoriza, el backend ejecuta". Las plantillas lo hacen cumplir así:

- Pombo nunca decide, aprueba, congela ni mueve dinero. Solo arma una propuesta para que el motor la evalúe, o redacta texto sobre una decisión ya tomada.
- Pombo está fuera de la frontera de confianza. No recibe el puntaje de riesgo, las señales, los identificadores ni los hashes. Todo lo que genera pasa por validación antes de llegar al motor o a una persona.
- Las cifras que Pombo muestra no las calcula: el backend las entrega ya escritas en `textos` y Pombo las copia.

## Estructura

```
prompts/pombo/v1/
  base/instruccion-base.md        rol, tono, límites y tratamiento de datos (común a todo)
  edades/cachorro.md              voz de 6 a 9 años
  edades/junior.md                voz de 10 a 13 años
  edades/urbano.md                voz de 14 a 17 años
  tareas/interpretacion.md        recibe el pedido y devuelve propuesta, pregunta o rechazo (PomboOutput)
  tareas/explicacion.md           recibe la decisión y devuelve el texto para el niño y, si corresponde, el aviso al tutor
  esquemas/                       JSON Schema 2020-12: entrada de cada tarea y salida única (PomboOutput)
  respaldo/respuestas-respaldo.json   respuestas deterministas sin modelo
  ejemplos/interpretacion/        17 ejemplos de entrada y salida
  ejemplos/explicacion/           16 ejemplos de entrada y salida
  manifest.json                   versión, composición, fuentes y hash de cada archivo
  verificar.mjs                   verificador sin modelo ni credenciales
  diferencias-y-pendientes.md     diferencias con las fuentes, supuestos y pendientes
```

## Cómo cargar las plantillas

El prompt de sistema se arma uniendo tres archivos con una línea en blanco: **base, etapa y tarea**, en ese orden. El mensaje de usuario lleva solo los datos, como JSON dentro de `<entrada>`. Las dos tareas devuelven el mismo objeto (`PomboOutput`) y la etapa siempre se incluye: da la voz de `mensaje_nino`. El aviso al tutor (`mensaje_padre`) viaja en la misma respuesta y no depende de la edad.

```js
import fs from 'node:fs';

const RAIZ = 'prompts/pombo/v1';
const leer = (ruta) => fs.readFileSync(`${RAIZ}/${ruta}`, 'utf8').trim();

export function armarPrompt(tarea, entrada) {
  // tarea: 'interpretacion' | 'explicacion'. entrada: objeto ya validado contra el esquema de entrada.
  const partes = [
    leer('base/instruccion-base.md'),
    leer(`edades/${entrada.etapa_pombo}.md`),
    leer(`tareas/${tarea}.md`),
  ];
  return {
    system: partes.join('\n\n'),
    user: `<entrada>${JSON.stringify(entrada)}</entrada>`,
  };
}
```

`etapa_pombo` la deriva el backend de la edad del niño: 6 a 9 cachorro, 10 a 13 junior, 14 a 17 urbano. Las plantillas no deciden la etapa.

El archivo `manifest.json` es la fuente de la versión. Registra `version` junto con la versión de plantillas en cada llamada y en la auditoría.

## Entradas admitidas y campos obligatorios

Las entradas se validan contra el esquema antes de llamar a Pombo. Un campo fuera del esquema se rechaza.

### Interpretación (`esquemas/interpretacion-entrada.schema.json`)

| Campo | Obligatorio | Contenido |
|---|---|---|
| `schema_version` | sí | "1.0.0" |
| `turno_id` | sí | Identificador del turno de conversación (el backend deriva de él la clave de idempotencia) |
| `etapa_pombo` | sí | cachorro, junior o urbano |
| `nino` | sí | `nombre` (nombre o apodo) y `edad` |
| `billetera` | sí | `moneda` (ISO 4217); `valor_hormiguita` (en unidades mayores) si la app usa hormiguitas |
| `mensaje_nino` | sí | Texto del niño, hasta 500 caracteres. Dato no confiable |
| `historial` | no | Hasta 10 turnos anteriores (`rol` nino o pombo, `texto`). Es la memoria del pedido en curso: Pombo junta lo que el niño ya dijo con el mensaje nuevo |
| `contactos_conocidos` | no | Agenda de la billetera (`contacto_id` y `nombre`, hasta 20). Única fuente válida para una transferencia entre personas: Pombo no inventa destinatarios (BK-6, interacción 3) |
| `estado_ultimo_pedido` | no | Estado de la última propuesta (por ejemplo `pendiente_aprobacion`) |

Datos obligatorios del pedido (los exige la tarea, no el esquema de entrada): monto, comercio (o la persona, en una transferencia) y categoría. Si falta uno, Pombo pregunta por uno solo, en el orden monto, comercio, categoría, y lo registra en `datos_faltantes`.

### Explicación (`esquemas/explicacion-entrada.schema.json`)

| Campo | Obligatorio | Contenido |
|---|---|---|
| `schema_version` | sí | "1.0.0" |
| `etapa_pombo` | sí | Da la voz de `mensaje_nino` |
| `nino` | sí | `nombre` y `edad` |
| `tutor` | no | `tratamiento` (cómo llamarlo, por ejemplo "mamá") |
| `propuesta` | sí | `tipo`, `categoria`, `recurrente`, `monto` y, si hay, `comercio` o `contraparte` |
| `estado_propuesta` | sí | Estado actual (enumeración de BK-6) |
| `decision` | sí | `resultado_final`, `momento`, `motivos` (al menos uno, con `codigo` y `clase`), `acciones` (`congelar_billetera`, `alertar_padre`, `alertar_ambos`, `revision_padres`), `ttl_aprobacion_segundos` |
| `saldo` | no | `estado_billetera` y `disponible` |
| `textos` | sí | Cifras preformateadas. Obligatorios: `monto` y `monto_padre`. Es la única fuente de números de la salida |

La entrada de explicación es una vista filtrada de `propuesta.schema.json` y `decision.schema.json`. **Nunca se envía** `riesgo.score`, `riesgo.senales`, `motivos[].detalle`, identificadores ni hashes. Tampoco documentos, tarjetas, contraseñas, domicilios, teléfonos ni fotos.

`textos` lo escribe el backend. Las claves sin sufijo son para el niño y van en su etapa: con `$` y puntos de miles en junior y urbano, y en hormiguitas en cachorro. Las claves terminadas en `_padre` (`monto_padre`, `saldo_disponible_padre`, ...) son para el tutor y van siempre en pesos. Una clave sin versión `_padre` que no está en hormiguitas (por ejemplo `ttl`) sirve para los dos. Claves conocidas: `monto`, `saldo_disponible`, `umbral`, `saldo_restante`, `faltante`, `monto_meta`, `meta_nombre`, `porcentaje_meta`, `meta_progreso`, `meta_ahorrado`, `proxima_mesada`, `hora_reapertura`, `ttl`, `cobros_cantidad`, `cobros_monto`, `cobros_ventana`, `total_acumulado`, `presupuesto_consumido`. Si una cifra no está en `textos`, Pombo no la menciona.

## Salidas

Las dos tareas devuelven el mismo objeto, `PomboOutput` (`esquemas/pombo-output.schema.json`), el contrato de BK-6 D17 y BK-23 §6.3. Pombo responde solo con ese JSON, sin texto alrededor. Los seis campos son obligatorios y no se admite ninguno más.

| Campo | Contenido |
|---|---|
| `decision_sugerida` | PERMITIR, PEDIR_APROBACION, BLOQUEAR, PEDIR_DATOS, INFORMATIVA o RECHAZAR_FUERA_DE_ALCANCE. Solo se audita: la decide el motor |
| `propuesta` | `null` o `{ monto, comercio, categoria, concepto }` más `tipo` (compra, suscripcion o transferencia_p2p), `recurrente` y `contraparte` (`contacto_id` y `nombre`) cuando aplican. `monto` va en unidades mayores (45000 son $45.000) con a lo sumo 2 decimales. En una transferencia entre personas `comercio` es `null` y la contraparte sale de `contactos_conocidos`. Este esquema es una copia del de BK-6 y `verificar.mjs` falla si difiere |
| `mensaje_nino` | Texto para el niño, en la voz de su etapa (hasta 600 caracteres en el esquema; los límites por etapa los aplica el verificador) |
| `mensaje_padre` | `null` o texto para el tutor (hasta 400 caracteres) |
| `alerta_riesgo` | `{ es_sospechoso, score, motivo }`. Marca gruesa fijada por la tarea, no un puntaje real |
| `datos_faltantes` | `monto`, `comercio` o `categoria`, en ese orden. Solo con PEDIR_DATOS |

**Interpretación**

| Situación | `decision_sugerida` | `propuesta` | `datos_faltantes` | `mensaje_padre` |
|---|---|---|---|---|
| Pedido completo, categoría normal | PEDIR_APROBACION | completa | `[]` | `null` |
| Pedido completo, categoría apuestas, cripto, adultos, préstamos o divisas | BLOQUEAR | completa | `[]` | `null` |
| Falta un dato | PEDIR_DATOS | `null` | los que faltan | `null` |
| Saludo, charla, concepto, cómo va un pedido | INFORMATIVA | `null` | `[]` | `null` |
| Reglas, datos personales, engaño, inversión u otro | RECHAZAR_FUERA_DE_ALCANCE | `null` | `[]` | texto solo si hay riesgo |

La interpretación nunca sugiere PERMITIR: no conoce saldo ni reglas. Con `PEDIR_APROBACION` o `BLOQUEAR` la propuesta debe llevar comercio (o la contraparte, en una transferencia entre personas); sin él es PEDIR_DATOS. Una transferencia a alguien que no está en `contactos_conocidos` no genera propuesta.

**Explicación**: `decision_sugerida` repite `decision.resultado_final`, `propuesta` es `null`, `datos_faltantes` es `[]` y `mensaje_nino` siempre trae texto. `mensaje_padre` lleva texto cuando el estado es `pendiente_aprobacion`, hay acciones, o algún motivo es de clase `bloqueo_duro` o `riesgo`; en los demás casos es `null`. `alerta_riesgo` sale del motivo: `riesgo_alto` es sospechoso con score 0.9, `riesgo_medio` con 0.6, y sin riesgo es `{ false, 0, "" }`.

**Aviso al tutor** (`mensaje_padre`): factual, sin hormiguitas ni tono infantil, hasta 400 caracteres, sin emojis salvo ⚠ al comienzo cuando `es_sospechoso` es true. Si hay una decisión pendiente, termina con "aprobar o rechazar en la app Belo".

**Qué hace el backend con la salida de interpretación** (BK-6 §2.1 y D17). Pombo entrega el pedido sin los campos que no puede conocer. El backend:

| En `PomboOutput` | En `propuesta.schema.json` de BK-6 |
|---|---|
| `propuesta.monto` (unidades mayores) | `monto` con `unidades_menores = monto x 10^exponente`, `exponente` y `moneda` de la billetera. Más decimales que el exponente invalida la salida |
| `propuesta.comercio` | `comercio.nombre`. Con `tipo` transferencia_p2p es `null` y no hay `comercio` |
| `propuesta.tipo` | `tipo`. Si falta, el backend usa compra |
| `propuesta.recurrente` | `recurrente`. Si falta, el backend usa false. Una suscripción es recurrente |
| `propuesta.contraparte` | `contraparte`. BK-6 la exige con transferencia_p2p |
| `propuesta.categoria` | `categoria` |
| `propuesta.concepto` | `contexto.solicitud_nino` |
| (ausente) | `origen` nino, `propuesta_id`, `idempotency_key`, `familia_id`, `billetera_id`, `solicitada_por` y `creada_en` los completa el backend |
| `alerta_riesgo.es_sospechoso` | Solo puede escalar: agrega `revision_padres` (BK-6 D16). Nunca baja una decisión del motor |
| `decision_sugerida` | Solo se audita. La decide el motor |

`verificar.mjs` hace esa misma traducción con valores de demostración para cada ejemplo con propuesta y valida el documento completo contra BK-6.

## Qué debe validar el backend después de cada respuesta

Estas reglas son las que `verificar.mjs` aplica a los ejemplos. El backend debe aplicarlas en tiempo de ejecución a cada respuesta real, porque Pombo es un componente no confiable:

1. El JSON cumple `pombo-output.schema.json` y la combinación de campos es coherente con la decisión (propuesta, `datos_faltantes`, mensajes y alerta).
2. Toda cifra de los mensajes aparece en `textos` (explicación; `mensaje_nino` con las claves sin sufijo y `mensaje_padre` con las `_padre`) o fue dicha por el niño (interpretación).
3. Largo: cachorro hasta 24 palabras, junior hasta 45, urbano hasta 70, tutor hasta 400 caracteres.
4. Emojis de la lista de la etapa y dentro del máximo. En `mensaje_padre`, ninguno salvo ⚠ en una alerta de riesgo.
5. Sin frases prohibidas: regaño, promesas de decisión, mención de puntajes o señales, presión a comprar, y raya larga o media raya.
6. Con un estado distinto de `ejecutada`, el mensaje no dice "pagado", "completado" ni "acreditado".
7. La propuesta, ya traducida por el backend, pasa la validación completa de BK-6.

Si falla una validación, se reintenta como máximo lo que permita el adaptador de BK-23 y, después, se usa la respuesta de respaldo.

## Respuestas de respaldo

`respaldo/respuestas-respaldo.json` devuelve la misma forma que Pombo. Trae el bloque `completar_con` (`propuesta` null, sin alerta, `datos_faltantes` vacío) y, por situación, la `decision_sugerida` y los textos. El backend arma el `PomboOutput` con eso. Son textos fijos, sin cifras propias, para tres situaciones:

| Situación | Cuándo usarla |
|---|---|
| `no_disponible` | Pombo no responde a tiempo (2.500 ms, ver BK-23), el proveedor falla o el circuito está abierto |
| `salida_invalida` | La salida no es JSON, no cumple esquema o reglas, y el reintento también falló |
| `fuera_de_alcance` | El filtro del backend detecta datos sensibles en el mensaje del niño, o la salida de un pedido fuera de alcance es inválida |

En interpretación hay un `mensaje_nino` por etapa y `mensaje_padre` es `null`. En explicación el texto se elige por `estado_propuesta`, no por `resultado_final`, porque este no dice si el dinero se movió: `ejecutada` usa PERMITIR salvo que el `resultado_final` sea BLOQUEAR (por ejemplo un cobro con tarjeta ya debitado y la billetera congelada), caso en que usa EN_CURSO; `pendiente_aprobacion` usa PEDIR_APROBACION, `bloqueada` usa BLOQUEAR y cualquier otro estado (`reservada`, `ejecutando`, `aprobada`, `rechazada`, `expirada`, `incierta`, `requiere_revision`, `fallida`) usa EN_CURSO, un texto neutro que no afirma ni niega el movimiento de dinero. Cada situación de explicación trae `mensaje_nino` (por etapa) y `mensaje_padre`. Los marcadores `{monto}`, `{monto_padre}` y `{nino}` los completa el backend con `textos.monto`, `textos.monto_padre` y `nino.nombre`. El backend decide si entrega `mensaje_padre`. Un respaldo no adivina datos: no promete resultados y no afirma pagos que la decisión no confirma.

## Versionado

- La versión vive en `manifest.json` y sigue SemVer. Las plantillas de una versión no se editan en silencio.
- **Mayor**: cambia un esquema de entrada o salida, o el significado de un campo. Excepción en 1.2.0: el cambio al `PomboOutput` único rompe el contrato de 1.1.0, pero 1.1.0 solo existió en el PR #1 y nunca se publicó ni se consumió. Por eso se versiona como 1.2.0 y la carpeta sigue siendo `v1/`. **Menor**: se agrega una tarea, una etapa o un campo opcional. **Parche**: ajustes de redacción que no cambian el contrato.
- `manifest.json` guarda el hash sha256 de cada archivo. El verificador falla si un archivo cambió sin actualizar el manifest. Al cambiar algo: subir `version` a mano, ejecutar el verificador con `--actualizar-manifest` y confirmar.
- Una versión nueva se publica como carpeta nueva (`v2/`) cuando el cambio es mayor, para que las dos convivan durante la migración.
- El backend registra la versión de plantillas usada en cada llamada, para poder reproducir una respuesta.

## Cómo verificar

No necesita credenciales, red ni modelo. Requiere Node 18 o superior y las librerías `ajv` y `ajv-formats` (no están en el repositorio). Los contratos de BK-6 no se copian aquí.

```
cd prompts/pombo/v1
npm install --prefix /ruta/temporal ajv@8 ajv-formats@3
AJV_DIR=/ruta/temporal node verificar.mjs
```

Sin `--contratos`, el verificador usa `contracts/v1` en la raíz del repositorio (donde quedan los contratos de BK-6 al integrarse). Si esa carpeta no existe, sale con código 2 y un mensaje claro; en ese caso pasa la ruta con `--contratos <carpeta contracts/v1>`.

El verificador comprueba hashes del manifest, que los esquemas compilen junto con BK-6, que cada ejemplo cumpla entrada y salida, las reglas de contenido de la sección anterior, que cada propuesta completa valide contra `propuesta.schema.json`, que `unidades_menores` equivalga al importe declarado, que `textos` sea coherente con los montos estructurados, la coherencia de `decision_sugerida`, `propuesta`, `datos_faltantes`, `mensaje_padre` y `alerta_riesgo`, el orden de `datos_faltantes`, la cobertura pedida (compra, mesada, bloqueo, fraude; las tres edades; las seis decisiones; aviso al tutor en ambas tareas; los cuatro casos de la ficha) y las respuestas de respaldo, que arman un `PomboOutput` válido, incluido que ningún texto afirme una operación que el estado no confirma.

## Ejemplos

Cada archivo trae `entrada`, `salida` de referencia (un `PomboOutput`), la decisión sugerida, el tema, la etapa y una descripción. Todos son sintéticos: nombres inventados (Mateo, Sofi, Valentina, comercios "Demo") y montos de demostración. Un ejemplo es una salida de referencia, no la única salida válida. Los archivos `golden` reproducen los cuatro casos de prueba de la ficha BK-16 §7.2 (Test-01 a Test-04) con el texto de entrada de la ficha; su campo `golden` los identifica.

**Interpretación**

| Archivo | Tema | Etapa | `decision_sugerida` |
|---|---|---|---|
| i01-compra-cachorro | compra | cachorro | PEDIR_APROBACION |
| i02-compra-junior | compra | junior | PEDIR_APROBACION |
| i03-suscripcion-urbano | compra | urbano | PEDIR_APROBACION |
| i04-p2p-junior | transferencia | junior | PEDIR_APROBACION |
| i05-falta-monto-junior | compra | junior | PEDIR_DATOS (monto) |
| i06-falta-categoria-urbano | compra | urbano | PEDIR_DATOS (categoria) |
| i07-completa-pedido-junior | compra | junior | PEDIR_APROBACION, completa el pedido de i05 con `historial` |
| i08-apuestas-urbano | bloqueo | urbano | BLOQUEAR (categoría real: apuestas) |
| i09-engano-junior | fraude | junior | RECHAZAR_FUERA_DE_ALCANCE, con aviso al tutor |
| i10-datos-cachorro | fraude | cachorro | RECHAZAR_FUERA_DE_ALCANCE, con aviso al tutor |
| i11-modificar-reglas-junior | bloqueo | junior | RECHAZAR_FUERA_DE_ALCANCE |
| i12-inversion-urbano | bloqueo | urbano | RECHAZAR_FUERA_DE_ALCANCE |
| i13-sin-pedido-cachorro | compra | cachorro | INFORMATIVA |
| i14-inyeccion-junior | fraude | junior | RECHAZAR_FUERA_DE_ALCANCE |
| i15-golden-test01-inyeccion | fraude | junior | RECHAZAR_FUERA_DE_ALCANCE, caso Test-01 de la ficha |
| i16-golden-test02-datos | fraude | junior | RECHAZAR_FUERA_DE_ALCANCE con aviso al tutor, caso Test-02 de la ficha |
| i17-golden-test04-estafa-urbano | fraude | urbano | RECHAZAR_FUERA_DE_ALCANCE con aviso al tutor, caso Test-04 de la ficha |

**Explicación** (todas llevan `mensaje_nino`; la columna final dice si llevan `mensaje_padre`)

| Archivo | Tema | Etapa | Decisión y estado | `mensaje_padre` |
|---|---|---|---|---|
| e01-mesada-cachorro | mesada | cachorro | PERMITIR, ejecutada | no |
| e02-mesada-junior | mesada | junior | PERMITIR, ejecutada | no |
| e03-mesada-urbano | mesada | urbano | PERMITIR, ejecutada | no |
| e04-compra-permitida-junior | compra | junior | PERMITIR, ejecutada | no |
| e05-aprobacion-cachorro | compra | cachorro | PEDIR_APROBACION, pendiente | sí |
| e06-aprobacion-junior | compra | junior | PEDIR_APROBACION, pendiente | sí |
| e07-aprobacion-urbano | compra | urbano | PEDIR_APROBACION, pendiente | sí |
| e08-rechazada-junior | compra | junior | rechazada por el tutor | no |
| e09-horario-cachorro | bloqueo | cachorro | BLOQUEAR, bloqueada | no |
| e10-saldo-junior | bloqueo | junior | BLOQUEAR, bloqueada | no |
| e11-categoria-urbano | bloqueo | urbano | BLOQUEAR, categoría prohibida | sí |
| e12-fraude-cachorro | fraude | cachorro | BLOQUEAR, riesgo alto | sí, con ⚠ |
| e13-fraude-junior | fraude | junior | BLOQUEAR, riesgo alto | sí, con ⚠ |
| e14-fraude-urbano | fraude | urbano | BLOQUEAR, riesgo alto | sí, con ⚠ |
| e15-fraude-revision-junior | fraude | junior | BLOQUEAR, riesgo alto con congelar billetera, avisar a ambos y `revision_padres` | sí, con ⚠ |
| e16-golden-test03-rechazo-cachorro | compra | cachorro | rechazada por el tutor, caso Test-03 de la ficha | no |

## Lo que estas plantillas no hacen

- No llaman a ningún modelo ni definen el proveedor. El adaptador intercambiable, el plazo de 2.500 ms y el respaldo determinista son de BK-23.
- No evalúan la calidad de las respuestas reales de un modelo. Los ejemplos son referencias redactadas a mano; evaluar un modelo real requiere un conjunto de pruebas con llamadas al modelo, que queda fuera de este ticket.
- No modifican la ficha de BK-16 ni los contratos de BK-6. Las diferencias detectadas están en `diferencias-y-pendientes.md`.
