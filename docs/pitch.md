# Pitch de Belo Kids con Pombo

**Duración objetivo de 2:45.** La locución tiene 314 palabras. Los tiempos incluyen acciones y cambios de pantalla. La locución va en bloques de cita. Las indicaciones de pantalla son para el equipo.

## 0:00–0:23 · El problema

**En pantalla:** [logo de Belo Kids](../Logo.png) y [Pombo Júnior saludando](../pombo/nino/pombo-nino-saludando.png).

> Santi tiene once años. Quiere comprarse un pase de juego y también está ahorrando para una bici. Cuando le llega la mesada, ¿cómo aprende a decidir cuánto gastar y cuánto guardar? Creamos Belo Kids para que las familias puedan practicar esas decisiones juntas.

## 0:23–0:52 · Mesada y ahorro

**En pantalla:** [Kids Júnior](../prototypes/kids/junior.html), Inicio → **Ver mi mesada**. Señala el disponible y la meta. Identifica la pantalla con «Datos simulados · ARS».

> Con Belo Kids, su mamá fija las reglas y Pombo, nuestro oso hormiguero, le explica a Santi qué pasa con su plata. Arranca con veinte mil pesos. Llegan cincuenta mil de mesada y, como su mamá configuró un ahorro del veinte por ciento, diez mil van a la bici. Ahora tiene sesenta mil para gastar y otros sesenta mil guardados para su meta.

## 0:52–1:37 · Dos compras, dos decisiones

**En pantalla:** muestra la confirmación del libro y el pase pendiente en Kids. Cambia a [Padre](../prototypes/padre/index.html), muestra el motivo y confirma el pedido precargado. Vuelve a Kids y muestra los $3.000 tras reproducir la aprobación desde los controles. Usa cortes preparados para evitar escribir en vivo.

> Santi compra un libro de doce mil pesos. Está dentro de las reglas y le quedan cuarenta y ocho mil. Después pide un pase de cuarenta y cinco mil. Como supera el límite de treinta mil, queda pendiente y su saldo se mantiene. En la vista de su mamá, Pombo explica qué activó el permiso y vemos cuánto quedaría. Ella aprueba en este ejemplo. El pase se cobra y Santi queda con tres mil pesos disponibles. Su ahorro para la bici sigue en sesenta mil.

## 1:37–2:15 · Pausa y trazabilidad

**En pantalla:** muestra la tarjeta en pausa, el historial de Kids y el [ejemplo de auditoría del pase](../contracts/v1/examples/auditoria-recorrido-pase.json). Para la señal, usa un rótulo de escenario con «Cinco cargos de $2.000 en tres minutos · comercio nuevo». Identifica el JSON como ejemplo.

> Ahora simulamos una señal de riesgo: cinco cargos seguidos en un comercio nuevo. Mostramos cómo se vería la tarjeta en pausa y qué le diría Pombo a Santi. En el registro de ejemplo se ve la regla que pidió permiso, quién aprobó y cómo terminó la compra. En el diseño, Pombo interpreta y explica, el motor aplica las reglas y el backend ejecuta después de la autorización que corresponda.

## 2:15–2:45 · Cierre

**En pantalla:** logo y las ilustraciones de [Cachorro](../pombo/bebe/pombo-bebe-base.png), [Júnior](../pombo/nino/pombo-nino-base.png) y [Urbano](../pombo/adolescente/pombo-adolescente-base.png). El saludo animado puede entrar bajo la locución, con [Pombo.png](../Pombo.png) como respaldo.

> Las pantallas que vieron son prototipos con saldos y operaciones simulados. Pombo adapta su lenguaje a medida que los chicos crecen. Con Belo Kids, Santi puede hacer una compra, entender por qué necesitó permiso y ver cuánto le falta para su bici. Y su mamá puede darle más autonomía a medida que aprende. Gracias.

## Preparación y respaldo

- **Marca.** Usa Nunito y los [estilos compartidos del prototipo](../prototypes/shared/README.md). Violeta `#6B00F9`, menta `#00FFB2` con texto tinta `#0D1E44` y fondo blanco. El [saludo animado](../video/out/pombo-movil-bucle.webm) puede correr bajo la voz durante el cierre. Si aparecen los avatares de Padre, conserva el crédito a Lisa Wischofsky / DiceBear, CC BY 4.0. [Atribución](../prototypes/padre/assets/avatars/ATTRIBUTION.md)
- **Puesta en escena.** Ensaya desde el estado inicial del [README](../README.md). Ten listos los cortes de mesada, pedido pendiente, aprobación y tarjeta en pausa para mantener el tiempo. Lleva una captura de cada saldo y del registro de ejemplo si una pestaña falla.
- **Recorrido integrado.** Para la versión de entrega de BK-19, verifica desde un estado limpio el alta de Valen sin tocar los saldos de Santi, la actualización entre roles, el bloqueo por riesgo simulado, la auditoría persistida y la generación del extracto y del reporte anual. El cierre debe cuadrar en $63.000 ($3.000 disponibles más $60.000 ahorrados). Incorpora esas pantallas al pitch solo después del ensayo y dentro de los mismos bloques de tiempo. [BK-13](https://dg3651251.atlassian.net/browse/BK-13) · [BK-19](https://dg3651251.atlassian.net/browse/BK-19)
- **Pombo y Belo real.** Este guion usa las respuestas preparadas de los prototipos. Si el ensayo integrado verifica Gemini en vivo, identifica el proveedor durante la demo. Si entra el respaldo, dilo. El tramo real de saldo y transferencia del titular se ensaya aparte y solo en la instancia local. [BK-19](https://dg3651251.atlassian.net/browse/BK-19) · [BK-42](https://dg3651251.atlassian.net/browse/BK-42)
