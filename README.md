# Belo Kids con Pombo

<img src="Logo.png" alt="Logo de Belo Kids" width="240">

Belo Kids es una propuesta de billetera familiar para el reto **Belo · Banca agéntica** del **Hackathon 30X**. Madres, padres y tutores configuran una billetera para cada menor, definen cómo se puede usar el dinero y aprueban las compras que superan sus límites.

**Pombo**, un oso hormiguero y agente de IA, explica los movimientos con un lenguaje adaptado a la edad y acompaña a los niños mientras aprenden a gastar y ahorrar.

## Cómo funciona

- **Para la familia.** Configurar límites por importe, categoría y horario, recibir alertas, aprobar o rechazar compras y consultar un resumen de actividad.
- **Para el niño.** Ver el saldo y los movimientos, recibir la mesada, seguir metas de ahorro y entender por qué una compra se aprobó, quedó pendiente o se bloqueó.
- **Para cada operación.** El motor de reglas decide si permite, bloquea o solicita aprobación. El backend ejecuta las operaciones permitidas o aprobadas, Pombo explica el motivo y el registro de auditoría guarda la decisión.

## Demo propuesta

1. La mamá de Santi crea su billetera y configura un umbral de compra y un porcentaje de ahorro automático para su bicicleta.
2. Cuando llega la mesada, se aparta el monto de ahorro y Pombo le muestra a Santi cuánto avanzó.
3. La compra de un libro cumple las reglas y se ejecuta. Un pase de videojuego supera el umbral y queda pendiente hasta que su mamá decide.
4. Una serie de cargos inusuales activa una alerta. La demo muestra la pausa de la tarjeta y el registro de las decisiones.

## Estado del proyecto

Este repositorio reúne la especificación y la identidad visual. Para el MVP se propone un simulador de las herramientas de Belo mediante MCP, con datos ficticios para probar las reglas, las aprobaciones y las explicaciones de Pombo.

- [Especificación de Belo Kids](belo-kids.md) con requisitos, arquitectura, modelo de datos y plan de trabajo.
- [Propuesta de stack y estructura del backend (BK-32)](docs/decisiones/0001-stack-backend.md), para revisión antes de implementar el servicio.
- [Ilustración de Pombo](Pombo.png)
