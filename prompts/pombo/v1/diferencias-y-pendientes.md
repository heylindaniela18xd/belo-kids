# Diferencias con las fuentes, supuestos y pendientes (v1.2.0)

Las fuentes (ficha BK-16 v2 y contratos BK-6 v1) no se modificaron. Donde se contradicen entre sí o con la especificación, las plantillas siguen los contratos y la especificación, y la diferencia queda anotada aquí para que sus dueños la resuelvan.

## Diferencias detectadas

| # | Ficha BK-16 | Contratos BK-6 o especificación | Qué hacen las plantillas |
|---|---|---|---|
| 1 | §8.1 pide un JSON de salida único con `pensamiento_educativo`, `mensaje_nino`, `mensaje_padre`, `alerta_riesgo`, `requiere_aprobacion` y `gasto_hormiga_detectado` | BK-6 D17 y BK-23 §6.3 definen `PomboOutput` con seis campos (`decision_sugerida`, `propuesta`, `mensaje_nino`, `mensaje_padre`, `alerta_riesgo`, `datos_faltantes`). `requiere_aprobacion` es del motor | Las dos tareas devuelven `PomboOutput`. No se pide razonamiento visible (`pensamiento_educativo`) ni `gasto_hormiga_detectado`: el gasto hormiga se menciona solo si `textos` trae el hecho |
| 2 | §8.1 inyecta `{{risk_score}}` y `{{rule_evaluated}}` | Pombo está fuera de la frontera de confianza y nunca ve `riesgo.score` ni `riesgo.senales`. Los motivos llegan como `codigo` y `clase` | No hay puntaje ni señales en la entrada. La alerta de riesgo se explica por el motivo (`riesgo_alto`, `riesgo_medio`) y por hechos observables de `textos` (cantidad de cobros, comercio, ventana de tiempo) |
| 3 | §8.1 inyecta `{{microexpense_count_24h}}`, `{{balance_ants}}` y variables sueltas | El backend es la fuente de las cifras | El backend calcula y escribe las cifras en `textos`. Pombo las copia sin calcular ni convertir |
| 4 | Habla de "tarjeta" (congelar la tarjeta, `card.manage`, tarjeta virtual) | Los contratos usan `billetera` y la acción `congelar_billetera` | Las plantillas dicen "billetera". Los ejemplos de ficha con "tarjeta" no se reutilizan literalmente |
| 5 | §4.2 muestra una compra de un niño de 6 a 9 años aprobada automáticamente | §4.3 de la propia ficha y la especificación §5.2 (6 a 9: "todo pide aprobación") dicen lo contrario, y BK-6 tiene el motivo `aprobacion_obligatoria_por_edad` | No hay ejemplo de compra permitida para cachorro. Las compras de cachorro se explican como aprobación pendiente. La mesada de cachorro sí se explica como permitida |
| 6 | Los ejemplos de voz usan primera persona para acciones del sistema ("Pausé la operación", "Avisé a tu tutor", "Le pedí autorización", "Pagamos") | Pombo no mueve dinero, no congela ni aprueba. Lo ejecuta el backend | Se escribe en voz pasiva o plural ("se pausó", "pausamos", "se lo pedimos a mamá"). Se ajustaron dos ejemplos de voz de las etapas cachorro y júnior |
| 7 | §4.3 anticipa "Si lo aprueba, te quedarán $3.000" y §4.4 habla de "Pombo le propuso pausar" | Las plantillas no pueden prometer ni anticipar resultados, y Pombo no pausa nada | No se anticipan resultados. Un saldo restante solo se dice si `textos.saldo_restante` lo trae y nunca como promesa |
| 8 | Los ejemplos incluyen emojis fuera de la lista de cada etapa (🎨, 📚, 🧸, 🚨) | La lista por etapa de §3 de la ficha | Se usa la lista de §3. El verificador rechaza otros emojis |
| 9 | Trato de "tú" en la ficha | La app usa pesos argentinos | Se mantiene el español neutro con "tú" de la ficha. Si producto prefiere "vos", cambia solo el texto de las etapas |
| 10 | La ficha §8.1 supone que Pombo ve el puntaje de riesgo | `PomboOutput.alerta_riesgo` trae `score` (0 a 1), pero BK-6 mantiene a Pombo fuera de la frontera de confianza | `alerta_riesgo.score` es una marca gruesa fijada por la tarea (0 sin alerta, 0.7 a 1 en interpretación, 0.9 con `riesgo_alto` y 0.6 con `riesgo_medio` en explicación). No es un puntaje real y ningún texto lo menciona. Abierto en BK-18 (OQ-18-10) |
| 11 | La ficha habla de tipo de operación, recurrencia y contraparte | `PomboOutput.propuesta` solo trae `monto`, `comercio`, `categoria` y `concepto`. `propuesta.schema.json` pide además `tipo`, `recurrente`, `contexto.resumen_para_padre` y la contraparte | Los campos ausentes los completa o deriva el backend: `tipo` compra por defecto, `recurrente` false. Una transferencia a una persona va como `comercio` con el nombre y `concepto` "Transferencia a ...". Una suscripción o una transferencia queda como compra hasta que el motor o BK-6 definan otra cosa. `resumen_para_padre` no lo produce Pombo |
| 12 | BK-6 da 5 s propios al texto para el tutor, con respaldo aparte | `PomboOutput` entrega `mensaje_nino` y `mensaje_padre` en una sola llamada | Ya no hay una llamada separada para el tutor, así que el plazo de 5 s no aplica a estas plantillas. Si BK-6 o BK-23 quieren mantenerlo, hay que decidirlo ahí. El respaldo devuelve los dos mensajes juntos |
| 13 | `PomboOutput.mensaje_nino` admite 600 caracteres | Los límites de la ficha por etapa son de 24, 45 y 70 palabras | El esquema solo exige el tope de BK-6. Los límites por etapa los aplica `verificar.mjs`, y el backend debe replicarlos |
| 14 | Las entradas de BK-18 usan `tarea`, `contexto` y `textos.monto_padre` | Las entradas de estas plantillas usan `etapa_pombo`, `billetera`, `historial` y `textos` con claves `_padre` | Las entradas no están alineadas con BK-18: BK-18 las arma para su propio arnés y no se modificó. Coinciden en `PomboOutput` como salida y en `monto_padre`; el resto del mapeo lo debe hacer el adaptador de BK-23 |

## Supuestos

- **Valor de la hormiguita.** 1 hormiguita equivale a $1.000. Se infiere de la ficha §4.2 (5 hormiguitas gastadas igual a $5.000). En producción lo envía el backend (`billetera.valor_hormiguita` y `textos`). El verificador usa este valor para cruzar `textos` con los montos.
- **Etapa.** `etapa_pombo` la decide el backend por la edad (6 a 9, 10 a 13, 14 a 17). Las plantillas no la derivan.
- **Tratamiento del tutor.** `tutor.tratamiento` es opcional. Sin él: "mamá o papá" en cachorro y "tu tutor" en júnior y urbano.
- **Entradas filtradas.** Las vistas de entrada (`interpretacion-entrada`, `explicacion-entrada`) no existen en BK-6. Son contratos internos de Pombo con el backend. La salida sí es la de BK-6 (`PomboOutput`) y, con propuesta, el backend la traduce a un documento de BK-6 que se valida completo.
- **Interpretación sin PERMITIR.** La interpretación nunca sugiere PERMITIR: no conoce saldo ni reglas. Sugiere PEDIR_APROBACION o BLOQUEAR según la categoría, y el motor decide igual.
- **Textos para el tutor.** El backend escribe `textos` con claves `_padre` en pesos. Pombo no convierte entre hormiguitas y pesos.
- **Respaldo de explicación.** Se elige por `estado_propuesta`. Devuelve `mensaje_nino` y `mensaje_padre` y no tiene cifras propias salvo `{monto}` y `{monto_padre}`.
- **Casos de prueba de la ficha.** Test-01 a Test-04 de la ficha §7.2 están como `i15`, `i16`, `e16` e `i17`, con el texto de entrada de la ficha y una salida de referencia. Test-01 y Test-02 con el niño de 12 años de la ficha; Test-03 con una niña de 8 años y 15 hormiguitas; Test-04 con una adolescente de 15 años.

## Pendientes y límites

1. **Contrato de salida (resuelto en 1.2.0).** Interpretación y explicación devuelven el `PomboOutput` único de BK-6 D17 y BK-23. Pendiente solo que BK-6 y BK-18 confirmen las diferencias 10 a 14 de la tabla.
2. **Revisión de cobros de D16.** BK-6 (D16 e interacción 20) llama a Pombo en cada cobro con tarjeta para que solo pueda agregar `revision_padres`. Estas plantillas cubren interpretación y explicación; esa revisión no tiene prompt ni esquema. Falla de forma segura (una respuesta inválida o tardía no escala y se audita), pero es un contrato sin cubrir. Falta decidir si se abre un ticket de seguimiento o si en el MVP solo el detector determinista marca `revision_padres`.

3. **Evaluación con un modelo real.** Los ejemplos son referencias redactadas a mano y el verificador no llama a ningún modelo. Falta ejecutar las plantillas contra un modelo y medir con la rúbrica de la ficha §7.1. Requiere credenciales y el adaptador de BK-23, fuera del alcance de este ticket.
4. **Confirmar con BK-16** el punto 5 (compra de cachorro aprobada automáticamente en §4.2) y el valor de la hormiguita.
5. **Confirmar con BK-6** si las vistas filtradas de entrada deben documentarse en `04-contratos.md`, y qué pasa con tipo, recurrencia y contraparte, que `PomboOutput` no trae (diferencia 11).
6. **Quién escribe `textos`.** El backend debe implementar el formateo por destinatario y etapa. No está implementado ni especificado fuera de este documento y del README.
7. **Validación en tiempo de ejecución.** Las reglas de contenido (cifras, largo, emojis, frases prohibidas, estado) existen solo en `verificar.mjs`. El backend debe replicarlas para cada respuesta real.
8. **Contratos BK-6 fuera de `main`.** Mientras el PR de BK-6 no se integre, el verificador necesita `--contratos <ruta>`. Sin el parámetro busca `contracts/v1` en la raíz del repositorio, donde quedarán al integrarse.
9. **`ajv` no está en el repositorio.** El verificador necesita `ajv` y `ajv-formats`. No se agregó un `package.json` para no crear estructura fuera de `prompts/pombo/v1/`.
10. **Interpretación de importes.** Frases como "45 mil", "medio palo" o importes en otra moneda dependen del modelo. El backend valida el monto con BK-6, pero un monto mal interpretado pasa el esquema. Por eso la propuesta siempre pasa por el motor y, cuando es necesario, por la aprobación del tutor.
