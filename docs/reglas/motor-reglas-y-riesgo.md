# Motor de reglas y detector de riesgo (BK-10)

El motor (`backend/src/rules/engine.ts`) y el detector (`backend/src/rules/risk-detector.ts`) son funciones puras: no llaman a un LLM, no usan red ni base de datos y no leen el reloj. Toda la información llega en la entrada y la salida cumple `contracts/v1/decision.schema.json`.

## Validación de entrada (fallo en cerrado)

Antes de evaluar, el motor rechaza la entrada y devuelve `BLOQUEAR` con motivo `error_interno` si:

- el monto de la propuesta o algún campo del saldo (`total`, `reservado`, `ahorrado_en_metas`, `disponible`, acumulados de período) no es un entero seguro no negativo;
- familia, billetera, moneda o exponente no coinciden entre propuesta, política y saldo;
- una regla tiene un `tipo` desconocido, o su `max` usa otra moneda o exponente que la política;
- un límite diario, semanal o mensual activo no tiene en el saldo su período vigente (`desde <= evaluado_en < hasta`);
- `edad_menor` no es un entero entre 6 y 17;
- es una reevaluación sin el objeto `aprobacion` (con solo un id no se puede comprobar).

Si `evaluado_en` es ilegible, la decisión en cerrado usa la fecha fija `1970-01-01T00:00:00.000Z`.

## Matriz ordenada de evaluación

Se evalúan **todas** las filas, sin cortocircuito. El resultado del motor es la severidad máxima: `BLOQUEAR > PEDIR_APROBACION > PERMITIR`.

| # | Regla | Aplica a | Efecto | Motivo |
|---|---|---|---|---|
| 1 | Tipo de operación soportado | todas | BLOQUEAR | `tipo_no_soportado` |
| 2 | Billetera congelada | todas | BLOQUEAR | `billetera_congelada` |
| 3 | Saldo disponible | compra, suscripción, P2P, ahorro a meta | BLOQUEAR | `saldo_insuficiente` |
| 4 | Categorías prohibidas a cualquier edad (apuestas, cripto, adultos, préstamos) y `categorias_bloqueadas` | todas | BLOQUEAR | `categoria_prohibida` |
| 5 | Divisas o cripto para menores de 16 (edad desconocida = menor) | todas | BLOQUEAR | `divisas_cripto_menor_16` |
| 6 | `limite_transaccion` (estricto: el umbral exacto se permite) | gastos | BLOQUEAR o PEDIR_APROBACION | `limite_transaccion_excedido` / `umbral_aprobacion_superado` |
| 7 | `limite_diario`, `limite_semanal`, `limite_mensual` (gastado + reservado; no cuentan ahorro ni mesada, OQ-3) | gastos | BLOQUEAR o PEDIR_APROBACION | `limite_periodo_excedido` |
| 8 | `categorias_permitidas` | gastos | PEDIR_APROBACION | `categoria_no_permitida` |
| 9 | `comercios_bloqueados` (id o nombre normalizados: sin tildes, espacios sobrantes ni mayúsculas) | con comercio | BLOQUEAR | `comercio_bloqueado` |
| 10 | `contactos_p2p_aprobados` | P2P | BLOQUEAR | `p2p_contacto_no_aprobado` |
| 11 | `horario_bloqueado` en la zona IANA de la familia (`desde == hasta` = día completo) | gastos | BLOQUEAR | `horario_bloqueado` |
| 12 | Suscripción nueva | suscripción | PEDIR_APROBACION | `suscripcion_nueva` |
| 13 | Tramo 6_9 | gastos | PEDIR_APROBACION | `aprobacion_obligatoria_por_edad` |
| 14 | Riesgo (detector) | todas | BLOQUEAR (alto) o PEDIR_APROBACION (medio) | `riesgo_alto` / `riesgo_medio` |

En la reevaluación posterior a la aprobación, los motivos `requiere_aprobacion` quedan `cubierto_por_aprobacion` solo si la aprobación está `aprobada`, decidida como `aprobar`, es de la misma propuesta y del mismo hash, y no venció. Cualquier bloqueo de regla, riesgo alto, aprobación inválida o degradación del detector termina en `BLOQUEAR`.

## Detector de riesgo

El contexto `historial_reciente`, `comercios_conocidos` y `contactos_conocidos` es obligatorio. Si falta o trae datos inválidos (ts ilegible, montos no enteros, configuración fuera de rango), el detector degrada a riesgo medio (`PEDIR_APROBACION`). Los intentos del historial con el mismo `propuesta_id` que la propuesta evaluada se ignoran.

El score es `score_base + Σ pesos`, entero y con tope 100. `score_base` (0..100) es riesgo de contexto calculado fuera del detector y se suma: nunca reemplaza a las señales. Clasificación: 0..39 bajo, 40..69 medio, 70..100 alto con `congelar_billetera`.

| Señal | Peso | Condición |
|---|---|---|
| `micropagos_repetidos` | 45 (configurable) | 5 cargos o más en 3 minutos, incluida la propuesta (ventana y cantidad configurables) |
| `comercio_nuevo` | 30 | el comercio no está entre los conocidos |
| `cargo_recurrente_no_aprobado` | 10 | cobro recurrente, suscripción o ráfaga sin suscripción aprobada |
| `monto_atipico` | 25 | monto de al menos 3 veces el promedio |
| `transferencia_a_desconocido` | 35 | P2P a un contacto no conocido |
| `intentos_repetidos_de_bloqueo` | 45 | 2 bloqueos o más en 10 minutos |
| `patron_estafa` | 50 | bloqueo reciente con el mismo monto y otra categoría |
| `horario_o_dispositivo_nuevo` | 20 | dispositivo nuevo o entre 00:00 y 04:59 local |
| `posible_duplicado` | 40 | mismo monto y comercio o destinatario en 60 s (`03-estados-y-politicas.md` §5), salvo ráfaga de micropagos |

## Evento de escalamiento

`evaluateRiskSignals` devuelve `evento_escalamiento_id`: el `propuesta_id` de la propuesta que disparó la ráfaga de micropagos o un riesgo medio o alto (en el vector de contrato, `prop_cobro_juego_05`, el 5.º cargo). `decision.schema.json` v1.1.0 no tiene un campo para ese dato, así que hoy **no sale en la `decision`**. El orquestador debe registrarlo en el `payload` del evento de auditoría de la decisión; agregarlo a la `decision` requiere una versión nueva del contrato (pendiente con BK-6).

Una aprobación inválida en la reevaluación bloquea, pero tampoco tiene hoy un código de motivo propio: el contrato no define uno. Queda como pendiente del mismo cambio de contrato.
