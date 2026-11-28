# Belo Kids · Prototipo Kids (BK-15)

Abrir `index.html` directamente en un navegador. No requiere instalación, servidor, conexión ni backend. Se adapta a celular y escritorio. Datos ficticios en pesos argentinos (ARS). Los cambios viven en memoria y se reinician al recargar.

## Recorrido sugerido

1. Inicio → Ver mi mesada: saldo anterior $20.000 + mesada $50.000 − ahorro automático $10.000 = $60.000 disponibles; ahorro de bici pasa de $50.000 a $60.000.
2. Pedir → Un libro → Revisar → Confirmar: compra $12.000, quedan $48.000.
3. Pedir → Pase de juego → Revisar → Pedir permiso: $45.000 pendientes, sin cobro.
4. Perfil (S) → Controles de demostración → Mamá aprueba: quedan $3.000; la bici mantiene $60.000.
5. Reiniciar para probar rechazo o vencimiento: no hay descuento. Congelar tarjeta bloquea nuevas compras y aprobaciones. La interfaz del niño no permite descongelarla.
6. Mi meta → Guardar un poquito más permite transferir disponible al ahorro sin superar saldo ni objetivo.

En escritorio los controles de demo también están fuera del teléfono. En móvil se accede desde el perfil. Son herramientas para presentar el prototipo; no representan permisos del niño.

## Mapa de interfaz

- **Inicio:** disponible en moneda y hormiguitas, ahorro separado, llegada de mesada, último pedido, progreso y movimientos recientes.
- **Mi meta:** bici de $120.000, porcentaje, faltante, semanas estimadas y ahorro adicional. Ahorro automático 20% configurado por mamá.
- **Pedir:** ejemplos de libro y pase, nombre/precio/categoría editables, revisión y confirmación. Valida importe entero, saldo, tarjeta y límite semanal. Más de $30.000 o categoría Otros requiere permiso.
- **Pedido:** esperando, comprado, rechazado y vencido; cancelar mientras espera o volver a revisar tras vencer.
- **Tarjeta:** datos enmascarados, reglas visibles, estado activo/en pausa, ayuda sin pedir información sensible.
- **Pombo:** preguntas guiadas sobre hormiguitas, ahorro, permisos y seguridad; no simula un chat generativo.
- **Perfil:** movimientos, último pedido, reglas, tamaño de texto y herramientas de demostración.

## Diseño y componentes

Tokens en `../shared/base.css` y `../shared/refinements.css`: violeta `#6B00F9`, menta `#00FFB2`, tinta `#0D1E44`, blanco `#FFFFFF`; superficie auxiliar `#F4F2FA`. Menta con texto oscuro; nunca blanco sobre menta. Tipografía Nunito variable incluida localmente (licencia OFL en `../shared/fonts/OFL.txt`), botones principales de al menos 50 px, foco visible, formularios etiquetados, errores anunciables, diálogo nativo con cierre por Escape y zoom del navegador habilitado. Modo de texto ampliado en Perfil. No hay dependencias ni solicitudes a fuentes remotas al abrir la app.

Componentes: tarjeta de saldo, progreso de meta, fila de movimiento, nota de Pombo, estado de pedido, revisión de compra, tarjeta virtual y navegación de cinco destinos. Moneda: `$45.000`, aclarada como ARS. Hormiguitas: `$10.000 = 10 hormiguitas`, representación del mismo dinero, nunca puntos adicionales. Se admiten fracciones visuales si el importe no es múltiplo de mil.

## Pombo y entrega a BK-21 / BK-13

Se conserva sin editar `Pombo.png`. Misma expresión neutral y amable en bienvenida, mesada, ahorro, rechazo, espera, vencimiento y ayuda; el estado se comunica con título y texto, sin depender del gesto. No se inventan expresiones del personaje. Para BK-21 quedan sugeridas variantes futuras: celebración moderada (mesada/meta), atención tranquila (espera) y acompañamiento sereno (rechazo/seguridad). No son assets producidos ni coordinación externa realizada.

Copy contrastado con la ficha local de BK-16, especialmente nivel 10–13, montos exactos, cero regaños y separación de explicar/aprobar. BK-13 puede reutilizar tokens, componentes y estados del prototipo.

## Alcance de la simulación y validación

No hay integración con Belo, datos de tarjeta utilizables, autenticación, notificaciones reales, persistencia, reloj de expiración ni motor completo de políticas. El horario visible es una regla de producto; la demo no evalúa el reloj del dispositivo. Los 30 minutos y el congelamiento se simulan con controles, no con temporizadores. Solo se conserva el último pedido; los movimientos muestran compras realizadas y ahorro. La mesada muestra el ingreso bruto y la separación al ahorro para reconciliar el disponible.

`node prototypes/kids/check.cjs` verifica transiciones de saldo, duplicados, aprobación, rechazo, vencimiento, congelación, saldo insuficiente, escape de texto y renderizado de vistas mediante un DOM mínimo. `node --check prototypes/kids/app.js` verifica sintaxis. Estos chequeos no sustituyen una revisión visual en navegador o pruebas con lectores de pantalla; no se realizaron en esta entrega.

## Refinamiento visual solicitado por el usuario

`../shared/refinements.css` aplica Nunito, curvas más suaves, tarjetas de 29–32 px, botones de 19 px, sombras discretas, espacios más amplios e iconos SVG de trazo redondeado en la navegación. No agrega opciones al recorrido infantil.

Entradas de contenido de 380 ms con desplazamiento de 7 px y escalonado máximo de 85 ms; apertura de diálogos de 280 ms; respuesta al toque de 220 ms. No hay animaciones en bucle. Todas las animaciones se limitan a `prefers-reduced-motion: no-preference`. El foco visible se conserva en controles; el contenedor de pantalla recibe el foco de navegación sin mostrar un marco decorativo. Funciona sin conexión con la fuente incluida.

## Tres etapas de crecimiento · BK-16

El selector **fuera del dispositivo** compara tres versiones completas. No es una opción para que el niño cambie su edad o permisos. Santi/Júnior sigue siendo la versión inicial. Al cambiar de etapa se descartan los datos anteriores para evitar mezclar saldos y reglas.

| Versión | Perfil demo | Experiencia | Mesada y ahorro | Permisos |
| --- | --- | --- | --- | --- |
| Cachorro · 6–9 | Mateo, 7 | Menos opciones, Pombo más presente, hormiguitas visibles, frases breves, meta visual, cuatro destinos sin tarjeta | $20.000; $4.000 a la bici | Toda compra requiere aprobación. Sin tarjeta ni movimiento manual de ahorro |
| Júnior · 10–13 | Santi, 11 | Experiencia original refinada, dinero + hormiguitas, porcentajes, preguntas de criterio y revisión de gastos pequeños | $50.000; $10.000 a la bici | Umbral $30.000; categorías nuevas con permiso |
| Urbano · 14–17 | Sofía, 16 | Saldo en moneda, cabecera oscura, Pombo discreto, presupuesto, revisión de gastos pequeños, suscripciones y seguridad digital | $100.000; $20.000 a la bici | Umbral $50.000, categorías nuevas y suscripciones requieren autorización |

Datos iniciales: Mateo $0 disponibles/$20.000 ahorrados; Santi $20.000/$50.000; Sofía $10.000/$40.000. Objetivo común: bici de $120.000. Son importes de demo, no reglas universales por edad. Mesadas semanales en los tres casos para mantener comparables las proyecciones. Los topes semanales de demo son $40.000/$100.000/$200.000 respectivamente.

Cachorro: recibir mesada → pedir lápices de $5.000 → enviar a mamá → aprobar desde controles demo. Antes de aprobar conserva $16.000; después queda con $11.000. Rechazo y vencimiento no descuentan.

Urbano: recibir mesada → $90.000 disponibles (incluidos $10.000 anteriores), $60.000 ahorrados → solicitar zapatillas $85.000 → aprobación deja $5.000. Otra alternativa es pedir el primer período de música $3.500; siempre requiere permiso. La sección de suscripciones muestra solo los primeros períodos realmente aprobados; no activa renovaciones.

Las tres versiones incluyen pedidos, revisión, espera, aprobación, rechazo, vencimiento, movimientos, meta, perfil y ayuda. Júnior/Urbano muestran tarjeta y revisión de gastos pequeños; Cachorro explica la pausa de compras sin presentar tarjeta. El ahorro adicional es una acción de Júnior/Urbano. No se agregaron transferencias ni acciones de inversión.

### Alcance del personaje

Las variantes de interfaz implementan las tres etapas de BK-16. **La ilustración sigue siendo el mismo Pombo original**, con más presencia en Cachorro y presencia discreta en Urbano. Las siluetas, vestuario y expresiones específicas de Cachorro/Júnior/Urbano requieren assets de BK-21 y no se presentan como terminadas. Los PNG protegidos permanecen intactos.

BK-16 contiene un ejemplo de compra automática para 6–9, pero su apartado de aprobación por etapa indica permiso para todas las compras; se aplica esa regla explícita, coincidente con la plantilla de `belo-kids.md` §5.2.

### Comprobaciones adicionales

`check.cjs` recorre todas las vistas por etapa y comprueba mesadas, separación de perfiles al cambiar, permisos obligatorios de Cachorro, ausencia de tarjeta, suscripciones con autorización, cobro único, rechazo y vencimiento. Validación sin navegador; la presentación visual y los lectores de pantalla aún requieren revisión manual.

## Corrección de acceso entre etapas

El selector usa enlaces reales a `cachorro.html`, `junior.html` y `urbano.html`, además del cambio inmediato con JavaScript. Cada entrada inicia en su etapa. Los scripts llevan una versión de recurso para evitar mezclar copias anteriores. `node prototypes/kids/build-entries.cjs` regenera las entradas desde `index.html` cuando cambia la estructura HTML.

Verificado en Chrome real: clic Cachorro → Urbano → Júnior en escritorio; apertura directa de los tres archivos; clic en Cachorro con viewport de 390 × 844. Los nombres y la etapa activa cambian correctamente y no se registraron errores JavaScript. Esto verifica la interacción; no implica una auditoría visual exhaustiva. Si un visor de archivos muestra una copia anterior o limita scripts, abrir el HTML en Chrome o Safari.

## Pedido paso a paso y Pombo flotante

El botón + abre un flujo de tres pasos: tipo/nombre de la compra → precio → revisión con importe y saldo posterior. Empieza vacío; no ofrece productos precargados. Volver conserva lo escrito, y un pedido pendiente muestra su estado. Se mantienen los permisos por edad, la validación de saldo, el límite semanal y el ahorro separado. Cachorro usa frases más cortas; Urbano agrega la opción de suscripción.

Pombo se abre desde un botón circular violeta a la derecha, sobre la navegación, en las tres etapas. Su diálogo conserva la pantalla y los campos de la compra. Se cierra con × o Escape. Las preguntas siguen usando respuestas preparadas. Se quitó Pombo de la barra inferior.

Verificación en Chrome: flujo completo de las tres edades en móvil 390×844; volver al precio, conservar datos tras abrir/cerrar Pombo, compra directa frente a aprobación requerida, ausencia de desbordamiento horizontal, cierre por Escape en escritorio y cero errores de JavaScript. Se inspeccionó una captura de escritorio para comprobar la posición del botón. Las entradas directas fueron regeneradas.

## Iconos vectoriales e indicador de navegación

`icons.js` define iconos SVG locales de trazo redondeado. Los símbolos visuales de categorías, ahorro, estados y ayuda se sustituyen por vectores al pintar cada vista y diálogo; los campos editables conservan su texto. No se cargan bibliotecas externas.

La barra usa un único círculo violeta detrás del icono activo. Se desliza durante 420 ms al cambiar de sección y se recalcula al redimensionar. Revisión y estado del pedido pertenecen a Pedir; páginas auxiliares pertenecen a Inicio. Pombo se abre como ayuda superpuesta y conserva el indicador de la sección desde donde se lo consultó. Reducir movimiento desactiva el deslizamiento.

El botón de Pombo usa `assets/pombo-face.svg`, una adaptación vectorial simplificada de su cara para tamaño pequeño. No sustituye los diseños evolutivos pendientes de BK-21 ni modifica el PNG original. Tiene un área de toque circular de 60 px y un espacio propio sobre la navegación, separado del contenido desplazable para no cubrir las acciones.

Comprobado en Chrome para las tres etapas: alineación del círculo con Inicio/Meta/Pedir/Tarjeta, categorías SVG, carga de la cara vectorial, apertura al pulsar la propia imagen, conservación del precio tras cerrar Pombo y ausencia de errores JS. Verificada transición de 420 ms con movimiento permitido y alineación sin transición al reducir movimiento.
