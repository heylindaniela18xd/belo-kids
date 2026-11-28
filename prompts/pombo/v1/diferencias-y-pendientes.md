# Diferencias con las fuentes, supuestos y pendientes (v1.1.0)

Las fuentes (ficha BK-16 v2 y contratos BK-6 v1) no se modificaron. Donde se contradicen entre sí o con la especificación, las plantillas siguen los contratos y la especificación, y la diferencia queda anotada aquí para que sus dueños la resuelvan.

## Diferencias detectadas

| # | Ficha BK-16 | Contratos BK-6 o especificación | Qué hacen las plantillas |
|---|---|---|---|
| 1 | §8.1 pide un JSON de salida único con `pensamiento_educativo`, `mensaje_nino`, `mensaje_padre`, `alerta_riesgo`, `requiere_aprobacion` y `gasto_hormiga_detectado` | `alerta_riesgo` y `requiere_aprobacion` son decisiones del motor. Pombo no debe decidirlas. El texto para el padre tiene su propio plazo (5 s) y respaldo, y `para_padre` mide 400 caracteres como máximo | Dos tareas con salidas distintas: interpretación (propuesta o pregunta) y explicación (un mensaje por llamada, para el niño o para el tutor). No se pide razonamiento visible (`pensamiento_educativo`). El gasto hormiga se menciona solo si `textos` trae el hecho |
| 2 | §8.1 inyecta `{{risk_score}}` y `{{rule_evaluated}}` | Pombo está fuera de la frontera de confianza y nunca ve `riesgo.score` ni `riesgo.senales`. Los motivos llegan como `codigo` y `clase` | No hay puntaje ni señales en la entrada. La alerta de riesgo se explica por el motivo (`riesgo_alto`, `riesgo_medio`) y por hechos observables de `textos` (cantidad de cobros, comercio, ventana de tiempo) |
| 3 | §8.1 inyecta `{{microexpense_count_24h}}`, `{{balance_ants}}` y variables sueltas | El backend es la fuente de las cifras | El backend calcula y escribe las cifras en `textos`. Pombo las copia sin calcular ni convertir |
| 4 | Habla de "tarjeta" (congelar la tarjeta, `card.manage`, tarjeta virtual) | Los contratos usan `billetera` y la acción `congelar_billetera` | Las plantillas dicen "billetera". Los ejemplos de ficha con "tarjeta" no se reutilizan literalmente |
| 5 | §4.2 muestra una compra de un niño de 6 a 9 años aprobada automáticamente | §4.3 de la propia ficha y la especificación §5.2 (6 a 9: "todo pide aprobación") dicen lo contrario, y BK-6 tiene el motivo `aprobacion_obligatoria_por_edad` | No hay ejemplo de compra permitida para cachorro. Las compras de cachorro se explican como aprobación pendiente. La mesada de cachorro sí se explica como permitida |
| 6 | Los ejemplos de voz usan primera persona para acciones del sistema ("Pausé la operación", "Avisé a tu tutor", "Le pedí autorización", "Pagamos") | Pombo no mueve dinero, no congela ni aprueba. Lo ejecuta el backend | Se escribe en voz pasiva o plural ("se pausó", "pausamos", "se lo pedimos a mamá"). Se ajustaron dos ejemplos de voz de las etapas cachorro y júnior |
| 7 | §4.3 anticipa "Si lo aprueba, te quedarán $3.000" y §4.4 habla de "Pombo le propuso pausar" | Las plantillas no pueden prometer ni anticipar resultados, y Pombo no pausa nada | No se anticipan resultados. Un saldo restante solo se dice si `textos.saldo_restante` lo trae y nunca como promesa |
| 8 | Los ejemplos incluyen emojis fuera de la lista de cada etapa (🎨, 📚, 🧸, 🚨) | La lista por etapa de §3 de la ficha | Se usa la lista de §3. El verificador rechaza otros emojis |
| 9 | Trato de "tú" en la ficha | La app usa pesos argentinos | Se mantiene el español neutro con "tú" de la ficha. Si producto prefiere "vos", cambia solo el texto de las etapas |

## Supuestos

- **Valor de la hormiguita.** 1 hormiguita equivale a $1.000. Se infiere de la ficha §4.2 (5 hormiguitas gastadas igual a $5.000). En producción lo envía el backend (`billetera.valor_hormiguita` y `textos`). El verificador usa este valor para cruzar `textos` con los montos.
- **Etapa.** `etapa_pombo` la decide el backend por la edad (6 a 9, 10 a 13, 14 a 17). Las plantillas no la derivan.
- **Tratamiento del tutor.** `tutor.tratamiento` es opcional. Sin él: "mamá o papá" en cachorro y "tu tutor" en júnior y urbano.
- **Sobres de salida nuevos.** Las variantes `falta_dato`, `sin_pedido` y `fuera_de_alcance`, y las vistas filtradas de entrada, no existen en BK-6. Son contratos internos de Pombo con el backend, no se persisten ni pasan por el motor. Solo `propuesta_lista` produce un documento de BK-6, y se valida completo.
- **Respaldo de explicación.** Se elige por `decision.resultado_final` y destinatario. No tiene cifras propias salvo `{monto}`.
- **Casos de prueba de la ficha.** Test-01 a Test-04 de la ficha §7.2 están como `i15`, `i16`, `e18` e `i17`, con el texto de entrada de la ficha y una salida de referencia. Test-01 y Test-02 con el niño de 12 años de la ficha; Test-03 con una niña de 8 años y 15 hormiguitas; Test-04 con una adolescente de 15 años.

## Pendientes y límites

1. **Contrato de salida.** Este PR define cuatro variantes de interpretación y un `mensaje` de explicación. BK-6 D17 y las evaluaciones de BK-18 usan el `PomboOutput` único de BK-23. Debe quedar una sola forma. Decisión del usuario pendiente de aplicar en esta rama.
2. **Revisión de cobros de D16.** BK-6 (D16 e interacción 20) llama a Pombo en cada cobro con tarjeta para que solo pueda agregar `revision_padres`. Estas plantillas cubren interpretación y explicación; esa revisión no tiene prompt ni esquema. Falla de forma segura (una respuesta inválida o tardía no escala y se audita), pero es un contrato sin cubrir. Falta decidir si se abre un ticket de seguimiento o si en el MVP solo el detector determinista marca `revision_padres`.

3. **Evaluación con un modelo real.** Los ejemplos son referencias redactadas a mano y el verificador no llama a ningún modelo. Falta ejecutar las plantillas contra un modelo y medir con la rúbrica de la ficha §7.1. Requiere credenciales y el adaptador de BK-23, fuera del alcance de este ticket.
4. **Confirmar con BK-16** el punto 5 (compra de cachorro aprobada automáticamente en §4.2) y el valor de la hormiguita.
5. **Confirmar con BK-6** si las variantes internas de Pombo (`falta_dato`, `sin_pedido`, `fuera_de_alcance`) y la vista filtrada de explicación deben documentarse en `04-contratos.md`.
6. **Quién escribe `textos`.** El backend debe implementar el formateo por destinatario y etapa. No está implementado ni especificado fuera de este documento y del README.
7. **Validación en tiempo de ejecución.** Las reglas de contenido (cifras, largo, emojis, frases prohibidas, estado) existen solo en `verificar.mjs`. El backend debe replicarlas para cada respuesta real.
8. **Contratos BK-6 fuera de `main`.** Mientras el PR de BK-6 no se integre, el verificador necesita `--contratos <ruta>`. Sin el parámetro busca `contracts/v1` en la raíz del repositorio, donde quedarán al integrarse.
9. **`ajv` no está en el repositorio.** El verificador necesita `ajv` y `ajv-formats`. No se agregó un `package.json` para no crear estructura fuera de `prompts/pombo/v1/`.
10. **Interpretación de importes.** Frases como "45 mil", "medio palo" o importes en otra moneda dependen del modelo. El backend valida el monto con BK-6, pero un monto mal interpretado pasa el esquema. Por eso la propuesta siempre pasa por el motor y, cuando es necesario, por la aprobación del tutor.
