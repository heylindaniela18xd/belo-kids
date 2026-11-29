# Belo Kids con Pombo

<img src="Logo.png" alt="Logo de Belo Kids" width="240">

Belo Kids es una billetera familiar propuesta para el reto **Belo · Banca agéntica** del **Hackathon 30X**. Los chicos aprenden a gastar y ahorrar con mesadas, metas y pedidos de compra. Sus tutores fijan las reglas y deciden cuando una compra requiere permiso.

**Pombo**, un oso hormiguero, interpreta pedidos y explica lo ocurrido con un lenguaje adaptado a la edad. En el diseño del MVP, el motor de reglas determina si una operación se permite, se bloquea o requiere aprobación. El backend ejecuta las operaciones autorizadas y registra sus decisiones.

## Arranque local

### Prototipos interactivos

Desde la raíz del repositorio, abre en tu navegador [Kids · Júnior](prototypes/kids/junior.html) y [Padre](prototypes/padre/index.html). Abre los archivos HTML locales, conservando la estructura de carpetas. Funcionan sin instalación ni conexión y usan datos ficticios en pesos argentinos (ARS). Cada pantalla tiene su propio estado en memoria. Recarga ambas pestañas para volver al inicio.

Kids también tiene las etapas [Cachorro](prototypes/kids/cachorro.html) y [Urbano](prototypes/kids/urbano.html). Para el recorrido de Santi, mantén seleccionada **Júnior**.

### Backend en modo simulado

Usa **Node.js 24.15.0 o posterior** y npm. Desde una copia actualizada de la rama principal, ejecuta en la raíz:

```sh
npm ci
npm run verify
npm run demo:reset
npm start
```

La instalación inicial descarga las dependencias. El arranque con la configuración predeterminada usa SQLite, el adaptador simulado de Belo y el respaldo local de Pombo, sin credenciales. Comprueba la salud del servicio en [localhost:3000/health](http://127.0.0.1:3000/health). Las pantallas del recorrido se abren como HTML local.

Para repetir el ensayo en la base predeterminada, detén el servidor, ejecuta `npm run demo:reset` y vuelve a iniciar. El reinicio reemplaza los datos de esa base de demo con un escenario sintético y carga a Santi con **ARS 20.000 disponibles** y **ARS 60.000 para la bici** en el historial precargado del backend. Recarga también los HTML si los usaste. El prototipo Kids vuelve a **ARS 50.000 para la bici** antes de recibir la mesada.

## Recorrido reproducible

Santi tiene 11 años. Su umbral de compra es de ARS 30.000 y el 20 % de cada mesada va a la bici.

| Paso | Qué hacer | Disponible | Bici |
| --- | --- | ---: | ---: |
| Inicio | Abre Kids en Júnior y verifica los saldos iniciales. | $20.000 | $50.000 |
| Mesada | Pulsa **Ver mi mesada**. De los $50.000, se apartan $10.000. | $60.000 | $60.000 |
| Libro | En **Pedir**, elige **Un libro**, escribe el nombre, ingresa $12.000 y pulsa **Confirmar compra**. | $48.000 | $60.000 |
| Pase | En **Pedir**, elige **Un juego**, escribe «Pase de juego», ingresa $45.000 y pulsa **Pedir permiso**. | $48.000 | $60.000 |
| Aprobación | En Padre, abre el pedido precargado, revisa el umbral y aprueba. En Kids, reproduce la aprobación con **Controles de demostración → Mamá aprueba**. | $3.000 | $60.000 |
| Tarjeta en pausa | En Kids, pulsa **Congelar tarjeta** en los controles y abre **Tarjeta** para mostrar el estado. | $3.000 | $60.000 |

En móvil, los controles de Kids están en el perfil de Santi. En Padre, recargar la página vuelve a cargar el pedido de ejemplo. Para ensayar rechazo o vencimiento, vuelve a crear el pedido y usa el control correspondiente: deben conservarse $48.000 disponibles.

Los HTML simulan los movimientos, las decisiones y la pausa con datos ficticios. Las intervenciones de Pombo son respuestas preparadas. Para mostrar la trazabilidad en esta versión, abre **Ver todo** en Kids y el [ejemplo JSON de auditoría del pase](contracts/v1/examples/auditoria-recorrido-pase.json). El extracto descargable, el reporte anual generado y la sincronización entre roles forman parte del recorrido integrado de Jira. [BK-13](https://dg3651251.atlassian.net/browse/BK-13) · [BK-19](https://dg3651251.atlassian.net/browse/BK-19)

El runtime con Gemini está en el repositorio y su conexión al flujo de producto sigue en curso. El puente de Belo real tiene un ensayo local independiente, reservado al titular. El recorrido de este README usa simulación. [BK-36](https://dg3651251.atlassian.net/browse/BK-36) · [BK-37](https://dg3651251.atlassian.net/browse/BK-37) · [BK-42](https://dg3651251.atlassian.net/browse/BK-42)

## Documentación y marca

- Especificación, decisiones técnicas y contratos del MVP. [Producto](belo-kids.md) · [Arquitectura](docs/arquitectura/README.md) · [Contratos](contracts/v1/) · [Stack](docs/decisiones/0001-stack-backend.md)
- Instrucciones, ejemplos y evaluación de Pombo. [Prompts](prompts/pombo/v1/README.md) · [Evaluación](evals/pombo/README.md)
- Identidad visual y recursos para presentar. [Logo](Logo.png) · [Pombo](Pombo.png) · [Ilustraciones por etapa](pombo/) · [Animaciones](video/README.md)
- Guion cronometrado para el jurado y preparación de la demo. [Pitch de Belo Kids](docs/pitch.md)
