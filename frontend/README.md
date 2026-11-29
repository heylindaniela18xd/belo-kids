# Pombo en Kids · BK-43

## Recuperación del diseño de BK-14 y BK-15

Por pedido del usuario, la integración conserva ahora la composición de los
prototipos: presentación de escritorio con Pombo, app en marco, cabecera,
navegación inferior con indicador circular violeta, tarjetas de saldo, metas y
botón flotante. `frontend/design/` reutiliza los estilos de etapas, pedido guiado,
vectores y Padre de `prototypes/`; `restored.css` adapta los componentes que ya
consumen el backend. Los prototipos originales no se modifican ni se cargan sus
motores de simulación dentro de la app integrada.

Kids recupera idea → precio → revisión. El botón final mantiene `/solicitudes`,
sesión, idempotencia y decisión del servidor. La etapa sigue viniendo de la sesión;
el selector exterior abre ejemplos de solo lectura y no cambia la edad del hijo. Consultar a Pombo durante el pedido
conserva los datos. El chat se abre desde el botón flotante, en lugar de mostrar
detalles técnicos en el formulario de compra. Los movimientos y metas se leen
de la billetera actual, sin recuperar saldos ficticios escritos en el prototipo.

Padre vuelve a centrar el inicio en el hijo, el disponible, ahorro, decisiones y
reglas. Reportes y comprobantes siguen disponibles. El alta muestra primero las
aceptaciones del contrato vigente y después el perfil con los 12 avatares
originales, con atribución. No sustituye el documento/versionado legal del
servidor por el catálogo simulado del prototipo. El payload agrega `avatar_id`,
ya admitido por la ruta existente; no cambia el contrato ni las reglas.

La revisión de navegador de esta adaptación se detiene antes de enviar la
compra o crear una billetera. Usa una instancia separada, datos ficticios y
registra cero POST/PUT en esos recorridos. Las pruebas automáticas offline siguen
usando sus simuladores: no hacen operaciones con cuentas externas de Belo.

## Tres etapas y conversación dentro del teléfono

`/kids?vista=puppy`, `/kids?vista=junior` y `/kids?vista=urban` permiten revisar
Cachorro (6–9), Júnior (10–13) y Urbano (14–17). Son ejemplos identificados,
sin consultas al backend ni operaciones; el cliente compartido bloquea escrituras.
`/kids` conserva la billetera conectada y su etapa real de sesión.

Mi meta recupera la bicicleta, progreso, ahorro automático y nota de Pombo del
diseño original. Tarjeta recupera la tarjeta oscura y sus reglas; Cachorro muestra
compras acompañadas por la familia. Los datos conectados vienen del backend;
las proyecciones de mesadas solo aparecen en los ejemplos, porque el backend
actual no expone un calendario. La tarjeta se identifica como demostración.

Todos los diálogos de Kids y Padre se abren dentro de `.device`, con fondo
atenuado y difuminado solo dentro del teléfono. `design/phone-overlays.js`
controla foco, Escape, cancelación y restauración de elementos inertes, sin usar
la capa modal del documento entero. Pombo conversa sobre esa capa transparente,
con Pombo sobre un recuadro blanco fijo, historial de mensajes con desplazamiento propio y un compositor redondeado inferior. El historial se conserva al cerrar y reabrir durante la página actual; se borra al cambiar de billetera o recargar y no se guarda en almacenamiento persistente. Enter envía; Shift+Enter
agrega una línea. «Ocultar chat» amplía el recuadro de Pombo y «Ver chat»
recupera la conversación sin perder mensajes. La barra para escribir permanece
visible en ambos modos. Con el historial oculto, las respuestas aparecen sobre
Pombo en Nunito, en frases de hasta 42 caracteres o tres palabras sin cortar palabras,
con escritura progresiva de 28 ms por grafema, Nunito de 26–30 px en peso 900,
al menos 2,8 segundos de lectura tras terminar la escritura y fundido de 400 ms.
La preferencia de movimiento reducido elimina la escritura progresiva y el fundido.
El personaje se desplaza hacia abajo en este modo (24% del recuadro, con ajuste de hasta 24 px hacia el borde inferior); el texto comienza a 60 px del borde superior.
Pombo abre siempre en este modo, con historial oculto y barra visible, incluso
si antes se había abierto el historial. Los lectores de
pantalla reciben el texto completo una sola vez, sin anunciar letra por letra. Cambiar de respuesta,
volver al chat o cerrar cancela la secuencia; el texto completo queda en el
historial de la página. El control de voz es un icono de
altavoz con estado silenciado y nombre accesible; conserva el permiso del titular.
El título y estado de Pombo quedan solo para lectores de pantalla. El micrófono es visual, deshabilitado y sin APIs de audio.

## Estado de la entrega local

El panel y la voz usan las rutas de BK-13/BK-36 presentes en `52b775d`.
No se presupone que BK-37/PR 16 esté mezclado. El usuario aprobó los renders
nuevos de bebé y niño el 2026-11-29; entrada y bucle ya están conectados a Kids
para las tres etapas. Niño conserva su cara existente sin parpadeo. El usuario
canceló publicar el comentario de Jira de ojos; la limitación queda solo anotada.

## A1: estados comunes

| Estado | Disparador real | Bebé | Niño | Adolescente |
| --- | --- | --- | --- | --- |
| Entrada | Abrir el panel con el botón Pombo | saludando | saludando | saludando |
| Reposo | Conversación abierta, sin espera ni audio | base | base | base |
| Escucha | Escribir en la consulta | base | base | base |
| Pensando | Petición pendiente de explicar o interpretar | husmeando | husmeando | husmeando |
| Responde | Respuesta validada recibida o audio reproduciéndose | saludando | saludando | saludando |
| Celebra | Estado ejecutada confirmado por el backend | celebrando | feliz | feliz |
| Protege | Bloqueada/cancelada o billetera congelada | protegiendo | protegiendo | protegiendo |
| Triste | Rechazada, fallida o expirada | triste | triste | triste |
| Duerme | 30 s sin actividad en reposo, panel abierto | durmiendo | durmiendo | durmiendo |

No se infiere autorización de pago a partir de lo que dice Pombo. Gemini y el
respaldo validado pasan por el mismo estado de espera y respuesta. La etapa se
toma de la billetera del hijo de la sesión. El cierre, cambio de pestaña del
navegador o revocación del permiso detienen el audio. La respuesta queda en texto.

La integración reproduce la entrada una vez
(440 fotogramas / 14,667 s), encadena el bucle (120 fotogramas / 4 s) y conserva
la fase/posición del saludo. La entrada precarga únicamente el bucle de esa etapa
al llegar al saludo, y lo mantiene listo para el cambio sin un fotograma vacío. El fotograma 200 inicia dos vueltas completas del
bucle en la entrada. Bebé y niño usan el mismo guion espacial y temporal de
`Pombo-Movil-Entrada`; niño conserva la cara sin parpadeo, aprobado por el usuario.
No se recrearon el maestro SVG ni el pensando vectorial para esas dos etapas.

## A3/A5: formato, peso y accesibilidad

- PNG RGBA de 256 px de ancho para poses: compatibles por formato con Chrome,
  Safari iPhone y Chrome Android. No se afirma una prueba física en esos móviles.
- Máximo 160.000 bytes por pose y 800.000 por etapa (verificación offline en
  `npm run verify:pombo-assets`). Tamaños del conjunto de siete poses: bebé
  324.067 bytes, niño 360.869, adolescente 315.510. Solo se solicita la pose visible;
  no se precargan las otras etapas ni los rigs de unos 16 MB.
- WebM VP8 con alfa, 30 fps, de los renders aprobados: bebé/niño 540×960;
  las tres etapas usan 540×960 con el saludo completo dentro del lienzo. Cada archivo tiene un máximo
  de 1.000.000 bytes; entrada+bucle, 1.250.000; poses+videos de una etapa, 2 MB.
  Tamaños reales por etapa: bebé 1.044.107, niño 1.150.890, adolescente 1.034.800 bytes.
  Nunca se descargan videos al cargar la página: solo al abrir el panel, de la
  etapa seleccionada. Al cerrar, pensar, escuchar o cambiar de etapa se cancelan.
- El navegador debe anunciar VP8 y decodificar transparencia real. Antes de mostrar
  un clip, se prueba un píxel de alfa conocido con canvas; si resulta opaco, no hay
  códec, falla la carga o no se permite reproducir, se conserva la pose PNG.
  Safari/iPhone no tiene garantía de alfa WebM; este respaldo evita un rectángulo
  negro. El backend sirve Range/206, sufijos y HEAD para reproductores nativos.
- El visor recorta el espacio superior transparente del encuadre vertical; el
  vistazo se alinea al borde derecho del recuadro blanco y cambia al centro
  durante los frames fuera de campo, antes del salto. El saludo completo se
  reexporta en y=760 (antes 1110), evitando cortar las patas en el propio video;
  se conservan los tiempos, las poses y el recorrido del salto. Los otros estados usan las poses existentes
  con gestos CSS breves, sin crear dibujos o poses nuevas.
- `prefers-reduced-motion`: pose fija y cero solicitudes de video; cambiar la
  preferencia detiene los clips activos. Cerrar el panel o esconder la pestaña
  también detiene la reproducción y libera sus fuentes.
- Botón en la cabecera y diálogo con nombre accesible, cierre, Escape, texto
  alternativo y estado de espera. Pombo no se superpone a los controles del saldo.
- El micrófono es solo visual y está deshabilitado por decisión del usuario; no hay captura ni transcripción de audio.

Regenerar las poses con las dependencias de video instaladas:

```sh
node video/scripts/export-web-poses.cjs
npm run verify:pombo-assets
```

El exportador reusa FFmpeg de Remotion; acepta una ruta explícita a FFmpeg como
primer argumento para otras plataformas. Los PNG resultantes se versionan y
`npm run verify` no depende de Remotion ni de FFmpeg.

## B1–B7: permiso y reproducción

La política acepta `voz_pombo_habilitada` en revisión 1.2.0. Si falta, es falso.
Solo el titular puede cambiarlo desde Padre. La opción crea una nueva versión
sin regenerar reglas de dinero ni modificar saldos. Kids puede silenciar, pero
no concederse el permiso. El estado reducido de la política expone permiso y
disponibilidad, nunca la clave del proveedor.

Para configurar el servidor, copiar los nombres de `backend/.env.example` a
variables privadas del proceso. `SOL_API_KEY` solo se configura en el servidor;
no se coloca en el frontend, informes ni archivos versionados. La voz queda
apagada con `POMBO_VOICE_ENABLED=false` o sin clave, voces o términos confirmados.
`SOL_MINORS_TERMS_APPROVED` solo se activa tras respuesta aceptable de Sol.

El usuario confirmó para las tres etapas **México, masculina joven**, preset
`v_5huxpwyxb8qsxo`, existente en el catálogo consultado el 2026-11-29.
No hay voz infantil confirmada. No se sustituye el ID si no está disponible.
La prueba neutra solo verifica esa voz, no su adecuación para menores.

1. `/pombo/explicar` genera y valida la explicación con el runtime existente.
   El servidor retiene una referencia opaca con vencimiento de diez minutos.
2. `POST /api/v1/pombo/voz` exige identidad de sesión de demo y acceso a esa
   billetera, permiso actual del titular y referencia propia. Solo admite
   `billetera_id` y `respuesta_id`, nunca texto libre. La identidad sigue siendo
   la cabecera local de demo, según el ADR; no es autenticación de producción.
3. Se eliminan nombres/apodos conocidos y nombres de comercio/contraparte.
   Correos, teléfonos, identificadores, direcciones evidentes, enlaces y etiquetas
   provocan silencio. Solo se envían texto depurado, ID de voz, velocidad y
   formato; ni el mensaje original del niño ni identificadores de la familia.
   Esta barrera es determinista y conservadora, no un detector universal de datos
   personales inventados por un modelo. La revisión de privacidad y términos
   sigue siendo condición para habilitarla fuera de la prueba neutra.
4. Consulta `free_remaining` antes de sintetizar. Sol documenta que consume el
   saldo gratuito primero; el saldo total o de suscripción nunca lo sustituye.
   Topes locales: 8 peticiones y 1.500 caracteres por hijo/día UTC; 2.500 caracteres
   globales/día. Un proceso de servidor por base y cuenta reservada a esta demo:
   otros consumidores externos podrían agotar el saldo entre consulta y síntesis.
   Los contadores persisten en un JSON privado junto a la base SQLite, sin tocar
   el esquema financiero; una reserva fallida o un stream cortado no se devuelve.
5. Una síntesis en curso, separación mínima de 600 ms, referencia no reintentable,
   y caché limitada a 16 audios cortos/4 MB. El texto largo se divide sin perder
   caracteres por frases (o espacios si una frase excede 3.000 caracteres), aunque
   el tope diario actual normalmente impide alcanzar ese tamaño. No se reintenta
   automáticamente un TTS ni un stream interrumpido. Límite de 15 s por petición
   incluyendo el cuerpo. 401/402 apagan; 429 respeta `Retry-After`; 5xx conserva texto.
6. Kids empieza silenciado incluso con permiso. El toque «Escuchar a Pombo»
   habilita reproducción mientras el panel está abierto; «Silenciar» permanece
   visible. MSE `audio/mpeg` transmite fragmentos a un SourceBuffer en orden.
   Sin ese soporte se descarga el audio completo como respaldo: no se denomina
   reproducción incremental. Un bloqueo de autoplay conserva el texto.

Solo las explicaciones de propuestas generan audio por ahora. La interpretación
de texto conserva la respuesta visual sin enviar el mensaje del niño a TTS.
Mientras suena se mantiene «responde» y al terminar vuelve a reposo.

## B0/B8: evidencia y límites pendientes

Documentación oficial consultada: [API](https://www.buildsol.ai/docs) y
[guía](https://www.buildsol.ai/sol-api.md), 2026-11-29. REST con Bearer, binario
MP3 incremental, máximo 3.000 caracteres Unicode, sin reintentos a ciegas. No se
encontró divergencia en el contrato TTS respecto del ticket. La documentación
aclara además el orden gratuito → suscripción → recargas.

Consultas reales: catálogo, controles y saldo. Saldo inicial gratuito 10.000;
renovación anunciada `2026-12-01T00:00:00+00:00`. Prueba real única: «Hola, soy
Pombo. Estoy aquí para ayudarte.» (42 caracteres), 52.608 bytes MP3, 24 kHz mono,
3,288 s. Saldo gratuito posterior 9.958; saldo de suscripción sin cambios. No hubo
clonación, borrado, traducción, transcripción ni lotes.

Las pruebas automatizadas usan `fetch` simulado: binario, Unicode, cancelación,
timeout, 401/402/429/5xx, permisos, referencias y cuotas. No consumen saldo.
Comprobación adicional en Chrome con servidor efímero y `fetch` de Sol simulado:
entrada → bucle con alfa real, corte de video al esperar al agente y liberación
al cerrar; cero llamadas de voz antes del toque. Con permiso del titular, MSE
emite `playing` antes de que termine el stream y mantiene `responde`; `ended`
vuelve a `reposo`. Se usó un MP3 ya existente, sin llamadas ni consumo adicional
al proveedor. Se comprobó layout de 375×667; es emulación de tamaño en Chrome,
no Safari/iPhone físico. Las pruebas deterministas cubren reduced-motion,
códec ausente, alfa opaco, errores y las tres etapas. No se afirma validación
física en Safari iPhone ni Chrome Android.

El borrador de consulta a Sol está en `.ai/communications/drafts/`, pendiente de
aprobación para envío. El comentario Jira de ojos fue cancelado por el usuario.
El límite que falta para habilitar uso infantil es una respuesta aceptable sobre
los términos y privacidad de Sol. La entrega local conserva voz apagada por defecto.

El selector Padre/Hijo pertenece al panel exterior de demostración junto a las
edades, fuera de `.device`, tanto en Kids como en Padre. Los enlaces grandes
cambian entre páginas separadas; no cambian roles, permisos ni la edad de sesión.

La sincronización de voz con estos fragmentos queda para un ajuste posterior
por indicación del usuario; esta entrega conserva los tiempos de lectura actuales.

El panel exterior guía en dos pasos: elegir Padre o tutor (reglas/permisos) o
Niño (metas/pedidos/Pombo), y solo en Niño elegir rango de edad. Padre no muestra
edades. Se evita texto redundante y los rótulos secundarios son de al menos14px.
Los ejemplos mantienen un único aviso claro de que no permiten operaciones.

## Refresco sin interrumpir la lectura

Padre y Kids consultan datos periódicamente, pero no reconstruyen el contenido
si su estado no cambia. Cuando cambian datos y no hay edición ni un diálogo
abierto, el refresco conserva desplazamiento de la app/página y foco identificable,
sin repetir las animaciones de entrada. Las actualizaciones aplazadas se comparan
contra el último contenido renderizado para no perder cambios. El selector de
hijos también evita reemplazarse si no cambió.

Los rangos de edad abren ejemplos visuales; «Salir del ejemplo» vuelve a la
billetera de la sesión, cuya edad no cambia. En la demo precargada ambos pueden
ser Júnior porque Santi tiene11años. Los ejemplos no envían operaciones.

## Panel exterior de saldos reales (consulta local)

`?belo_demo=1` agrega un panel separado del teléfono para dos cuentas adultas de
prueba autorizadas por separado. Los botones inician OAuth de solo lectura y el
backend consulta los saldos reales; sin conexión no inventa saldos. Los ejemplos
Kids siguen siendo visuales y sus operaciones no pasan a reales. Enlace y pasos
de arranque en `backend/src/demo/README.md`. Los topes COP se muestran como
configuración, con ejecución explícitamente desactivada: no hay pagos reales
implementados en este panel. Ninguna clave ni token llega al navegador.


### Ajustes tras revisión BK-43

Sin MSE MP3, el toque de activar sonido crea y reanuda un AudioContext antes de
cualquier espera de red. El respaldo descarga el MP3 completo y lo decodifica en
ese contexto ya activado; cerrar el panel cancela la reproducción tardía y cierra
el contexto. Las regresiones simulan la restricción de activación de Safari;
no sustituyen una prueba en iPhone físico. La consulta de saldo TTS fallida no
consume la respuesta. Una síntesis ya enviada nunca se reenvía, aunque no haya
producido bytes: el proveedor puede haber consumido caracteres.

### Fuente de los PNG de Pombo

Los PNG de `pombo/` son originales de diseño, no copias de distribución. Los
silueteados de `video/public/siluetas/` son la fuente para las poses web. Ejecutar
`node video/scripts/export-web-poses.cjs` genera `frontend/assets/pombo/` a 256 px,
con alfa y compresión; por eso sus hashes difieren de los originales. No editar
esas salidas a mano ni sustituirlas por originales pesados. `estudiando` solo
existe en adolescente y se excluye del exportador porque el mapa común usa
`husmeando` para pensar. Los clips se generan desde los rigs existentes.


### Segunda revisión BK-43 e integración de BK-37

El panel exterior serializa las consultas y descarta las respuestas anteriores
a conectar/confirmar cuentas; una lectura lenta no revierte la confirmación.
Los WebM se sirven con streams parciales y HEAD sin leer el archivo completo.
Los Range no entendidos se ignoran (200); solo intervalos válidos imposibles
reciben416. El filtro de voz preserva montos rotulados y fechas válidas al
inspeccionar teléfonos. Con voz global no disponible no consulta nombres; cuando
está disponible solo carga nombres y apodos de la familia de la billetera.


### Tercera revisión BK-43

El filtro de voz protege nombres completos y primeros nombres/apodos; no
reemplaza cada palabra de un apellido o comercio (paz/luna/prueba). Un cambio
exclusivo de voz conserva la validez financiera de los borradores de Pombo.
El PUT parcial sin reglas ni permiso de voz mantiene el comportamiento de
restaurar la plantilla; un cambio exclusivo de voz conserva reglas actuales.
Las respuestas WebM, completas y parciales, comparten CSP y X-Frame-Options con
el resto de archivos estáticos. Un fallo transitorio de saldos permite recuperar
el panel sin repetir OAuth ni la confirmación humana de cuentas.
