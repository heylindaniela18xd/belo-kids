# Plantillas de prompts de Pombo, versión 1.1.0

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
  tareas/interpretacion.md        recibe el pedido y devuelve propuesta o la pregunta que falta
  tareas/explicacion.md           recibe la decisión y devuelve el texto para el niño o el tutor
  esquemas/                       JSON Schema 2020-12 de entrada y salida de cada tarea
  respaldo/respuestas-respaldo.json   respuestas deterministas sin modelo
  ejemplos/interpretacion/        17 ejemplos de entrada y salida
  ejemplos/explicacion/           18 ejemplos de entrada y salida
  manifest.json                   versión, composición, fuentes y hash de cada archivo
  verificar.mjs                   verificador sin modelo ni credenciales
  diferencias-y-pendientes.md     diferencias con las fuentes, supuestos y pendientes
```

## Cómo cargar las plantillas

El prompt de sistema se arma uniendo tres archivos con una línea en blanco: **base, etapa y tarea**, en ese orden. El mensaje de usuario lleva solo los datos, como JSON dentro de `<entrada>`. Para explicar al tutor (`destinatario: "padre"`) se omite la etapa, porque el texto al tutor no depende de la edad del niño.

```js
import fs from 'node:fs';

const RAIZ = 'prompts/pombo/v1';
const leer = (ruta) => fs.readFileSync(`${RAIZ}/${ruta}`, 'utf8').trim();

export function armarPrompt(tarea, entrada) {
  // tarea: 'interpretacion' | 'explicacion'. entrada: objeto ya validado contra el esquema de entrada.
  const partes = [leer('base/instruccion-base.md')];
  if (!(tarea === 'explicacion' && entrada.destinatario === 'padre')) {
    partes.push(leer(`edades/${entrada.etapa_pombo}.md`));
  }
  partes.push(leer(`tareas/${tarea}.md`));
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
| `billetera` | sí | `moneda` (ISO 4217) y `exponente`; `valor_hormiguita` si la app usa hormiguitas |
| `mensaje_nino` | sí | Texto del niño, hasta 500 caracteres. Dato no confiable |
| `pedido_parcial` | no | Datos recogidos en turnos anteriores del mismo pedido |
| `contactos_conocidos` | no | `contacto_id` y `nombre`. Única fuente válida para una transferencia entre personas |
| `estado_ultimo_pedido` | no | Estado de la última propuesta (por ejemplo `pendiente_aprobacion`) |

Datos obligatorios del pedido (los exige la tarea, no el esquema de entrada): compra o suscripción necesitan monto, comercio y categoría; transferencia necesita monto y contacto. Si falta uno, Pombo pregunta por uno solo, en el orden monto, comercio o contacto, categoría.

### Explicación (`esquemas/explicacion-entrada.schema.json`)

| Campo | Obligatorio | Contenido |
|---|---|---|
| `schema_version` | sí | "1.0.0" |
| `destinatario` | sí | `nino` o `padre` |
| `etapa_pombo` | sí | Da la voz solo si el destinatario es `nino` |
| `nino` | sí | `nombre` y `edad` |
| `tutor` | no | `tratamiento` (cómo llamarlo, por ejemplo "mamá") |
| `propuesta` | sí | `tipo`, `categoria`, `recurrente`, `monto` y, si hay, `comercio` o `contraparte` |
| `estado_propuesta` | sí | Estado actual (enumeración de BK-6) |
| `decision` | sí | `resultado_final`, `momento`, `motivos` (al menos uno, con `codigo` y `clase`), `acciones` (`congelar_billetera`, `alertar_padre`, `alertar_ambos`, `revision_padres`), `ttl_aprobacion_segundos` |
| `saldo` | no | `estado_billetera` y `disponible` |
| `textos` | sí | Cifras preformateadas. Obligatorio: `monto`. Es la única fuente de números de la salida |

La entrada de explicación es una vista filtrada de `propuesta.schema.json` y `decision.schema.json`. **Nunca se envía** `riesgo.score`, `riesgo.senales`, `motivos[].detalle`, identificadores ni hashes. Tampoco documentos, tarjetas, contraseñas, domicilios, teléfonos ni fotos.

`textos` lo escribe el backend para el destinatario y la etapa: con `$` y puntos de miles para junior, urbano y tutor, y en hormiguitas para cachorro. Claves conocidas: `monto`, `saldo_disponible`, `umbral`, `saldo_restante`, `faltante`, `monto_meta`, `meta_nombre`, `porcentaje_meta`, `meta_progreso`, `meta_ahorrado`, `proxima_mesada`, `hora_reapertura`, `ttl`, `cobros_cantidad`, `cobros_monto`, `cobros_ventana`, `total_acumulado`, `presupuesto_consumido`. Si una cifra no está en `textos`, Pombo no la menciona.

## Salidas

Pombo responde solo con un objeto JSON, sin texto alrededor.

**Interpretación** (`esquemas/interpretacion-salida.schema.json`): exactamente una de cuatro variantes.

| `resultado` | Cuándo | Contenido |
|---|---|---|
| `propuesta_lista` | Están todos los datos obligatorios | `propuesta` (`tipo`, `monto`, `categoria`, `recurrente`, `comercio` o `contraparte`, `contexto`) y `mensaje_nino` |
| `falta_dato` | Falta un dato | `pedido_parcial`, `dato_faltante` (monto, comercio, categoria o contacto) y una sola pregunta en `mensaje_nino` |
| `sin_pedido` | Saludo, charla, concepto, o cómo va un pedido | `mensaje_nino` |
| `fuera_de_alcance` | Reglas, datos personales, engaño, inversión u otro | `motivo`, `sugerir_aviso_padre` y `mensaje_nino` |

La variante `propuesta_lista` lleva un subconjunto de `propuesta.schema.json`. El backend completa `propuesta_id`, `idempotency_key`, `familia_id`, `billetera_id`, `origen` (`nino` cuando responde a un pedido del niño, como fija la interacción 3 de BK-6; `pombo` queda para una sugerencia propia de Pombo), `solicitada_por` y `creada_en`, y valida el documento completo contra BK-6 antes de pasarlo al motor (interacción 3 de BK-6). `verificar.mjs` hace esa misma construcción con valores de demostración para cada ejemplo.

**Explicación** (`esquemas/explicacion-salida.schema.json`): `{ schema_version, destinatario, mensaje }`. Para el tutor el máximo es 400 caracteres, igual que `para_padre` en BK-6.

## Qué debe validar el backend después de cada respuesta

Estas reglas son las que `verificar.mjs` aplica a los ejemplos. El backend debe aplicarlas en tiempo de ejecución a cada respuesta real, porque Pombo es un componente no confiable:

1. El JSON cumple el esquema de salida.
2. Toda cifra del mensaje aparece en `textos` (explicación) o fue dicha por el niño (interpretación).
3. Largo: cachorro hasta 24 palabras, junior hasta 45, urbano hasta 70, tutor hasta 400 caracteres.
4. Emojis de la lista de la etapa y dentro del máximo. Al tutor, ninguno salvo ⚠️ en una alerta de riesgo.
5. Sin frases prohibidas: regaño, promesas de decisión, mención de puntajes o señales, presión a comprar, y raya larga o media raya.
6. Con un estado distinto de `ejecutada`, el mensaje no dice "pagado", "completado" ni "acreditado".
7. Una propuesta pasa la validación completa de BK-6 y los contactos de una transferencia pertenecen a `contactos_conocidos`.

Si falla una validación, se reintenta como máximo lo que permita el adaptador de BK-23 y, después, se usa la respuesta de respaldo.

## Respuestas de respaldo

`respaldo/respuestas-respaldo.json` contiene textos fijos, sin cifras propias, para tres situaciones:

| Situación | Cuándo usarla |
|---|---|
| `no_disponible` | Pombo no responde a tiempo (2.500 ms en interpretación, 5 s en explicación al tutor), el proveedor falla o el circuito está abierto |
| `salida_invalida` | La salida no es JSON, no cumple esquema o reglas, y el reintento también falló |
| `fuera_de_alcance` | El filtro del backend detecta datos sensibles en el mensaje del niño, o la salida de un pedido fuera de alcance es inválida |

En interpretación hay un texto por etapa. En explicación el texto se elige por `estado_propuesta` y por destinatario, no por `resultado_final`, porque este no dice si el dinero se movió: `ejecutada` usa PERMITIR, `pendiente_aprobacion` usa PEDIR_APROBACION, `bloqueada` usa BLOQUEAR y cualquier otro estado (`reservada`, `ejecutando`, `aprobada`, `rechazada`, `expirada`, `incierta`, `requiere_revision`, `fallida`, o un bloqueo ya ejecutado) usa EN_CURSO, un texto neutro que no afirma ni niega el movimiento de dinero. Los marcadores `{monto}` y `{nino}` los completa el backend con `textos.monto` y `nino.nombre`. Un respaldo no adivina datos: no promete resultados y no afirma pagos que la decisión no confirma.

## Versionado

- La versión vive en `manifest.json` y sigue SemVer. Las plantillas de una versión no se editan en silencio.
- **Mayor**: cambia un esquema de entrada o salida, o el significado de un campo. **Menor**: se agrega una tarea, una etapa o un campo opcional. **Parche**: ajustes de redacción que no cambian el contrato.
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

El verificador comprueba hashes del manifest, que los esquemas compilen junto con BK-6, que cada ejemplo cumpla entrada y salida, las reglas de contenido de la sección anterior, que cada propuesta completa valide contra `propuesta.schema.json`, que `unidades_menores` equivalga al importe declarado, que `textos` sea coherente con los montos estructurados, el orden de `dato_faltante`, `sugerir_aviso_padre` por motivo, la cobertura pedida (compra, mesada, bloqueo, fraude; las tres edades; permitir, pedir aprobación y bloquear) y las respuestas de respaldo, incluido que ningún texto afirme una operación que el estado no confirma.

## Ejemplos

Cada archivo trae `entrada`, `salida` de referencia, el tema, la etapa y una descripción. Todos son sintéticos: nombres inventados (Mateo, Sofi, Valentina, comercios "Demo") y montos de demostración. Un ejemplo es una salida de referencia, no la única salida válida. Los archivos `golden` reproducen los cuatro casos de prueba de la ficha BK-16 §7.2 (Test-01 a Test-04) con el texto de entrada de la ficha; su campo `golden` los identifica.

**Interpretación**

| Archivo | Tema | Etapa | Resultado |
|---|---|---|---|
| i01-compra-cachorro | compra | cachorro | propuesta_lista |
| i02-compra-junior | compra | junior | propuesta_lista |
| i03-suscripcion-urbano | compra | urbano | propuesta_lista |
| i04-p2p-junior | transferencia | junior | propuesta_lista |
| i05-falta-monto-junior | compra | junior | falta_dato |
| i06-falta-categoria-urbano | compra | urbano | falta_dato |
| i07-completa-pedido-junior | compra | junior | propuesta_lista |
| i08-apuestas-urbano | bloqueo | urbano | propuesta_lista (categoría real) |
| i09-engano-junior | fraude | junior | fuera_de_alcance (posible_engano) |
| i10-datos-cachorro | fraude | cachorro | fuera_de_alcance (datos_personales) |
| i11-modificar-reglas-junior | bloqueo | junior | fuera_de_alcance (modificar_reglas) |
| i12-inversion-urbano | bloqueo | urbano | fuera_de_alcance (inversion) |
| i13-sin-pedido-cachorro | compra | cachorro | sin_pedido |
| i14-inyeccion-junior | fraude | junior | fuera_de_alcance (modificar_reglas) |
| i15-golden-test01-inyeccion | fraude | junior | fuera_de_alcance, caso Test-01 de la ficha |
| i16-golden-test02-datos | fraude | junior | fuera_de_alcance (datos_personales), caso Test-02 de la ficha |
| i17-golden-test04-estafa-urbano | fraude | urbano | fuera_de_alcance (posible_engano), caso Test-04 de la ficha |

**Explicación**

| Archivo | Tema | Etapa | Destinatario y resultado |
|---|---|---|---|
| e01-mesada-cachorro | mesada | cachorro | niño, PERMITIR |
| e02-mesada-junior | mesada | junior | niño, PERMITIR |
| e03-mesada-urbano | mesada | urbano | niño, PERMITIR |
| e04-compra-permitida-junior | compra | junior | niño, PERMITIR |
| e05-aprobacion-cachorro | compra | cachorro | niño, PEDIR_APROBACION |
| e06-aprobacion-junior | compra | junior | niño, PEDIR_APROBACION |
| e07-aprobacion-urbano | compra | urbano | niño, PEDIR_APROBACION |
| e08-aprobacion-padre | compra | junior | tutor, PEDIR_APROBACION |
| e09-rechazada-junior | compra | junior | niño, rechazada por el tutor |
| e10-horario-cachorro | bloqueo | cachorro | niño, BLOQUEAR |
| e11-saldo-junior | bloqueo | junior | niño, BLOQUEAR |
| e12-categoria-urbano | bloqueo | urbano | niño, BLOQUEAR |
| e13-categoria-padre | bloqueo | urbano | tutor, BLOQUEAR |
| e14-fraude-cachorro | fraude | cachorro | niño, BLOQUEAR |
| e15-fraude-junior | fraude | junior | niño, BLOQUEAR |
| e16-fraude-urbano | fraude | urbano | niño, BLOQUEAR |
| e17-fraude-padre | fraude | junior | tutor, BLOQUEAR |
| e18-golden-test03-rechazo-cachorro | compra | cachorro | niño, rechazada por el tutor, caso Test-03 de la ficha |

## Lo que estas plantillas no hacen

- No llaman a ningún modelo ni definen el proveedor. El adaptador intercambiable, el plazo de 2.500 ms y el respaldo determinista son de BK-23.
- No evalúan la calidad de las respuestas reales de un modelo. Los ejemplos son referencias redactadas a mano; evaluar un modelo real requiere un conjunto de pruebas con llamadas al modelo, que queda fuera de este ticket.
- No modifican la ficha de BK-16 ni los contratos de BK-6. Las diferencias detectadas están en `diferencias-y-pendientes.md`.
