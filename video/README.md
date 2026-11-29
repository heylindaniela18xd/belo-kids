# Pombo en Remotion

## Entrada para celular

[Entrada aprobada](out/pombo-movil-entrada.webm) · [Saludo final en bucle](out/pombo-movil-bucle.webm)

En `Pombo-movil` hay dos composiciones verticales de 1080 × 1920 a 30 fps. En `Pombo-Movil-Entrada`, Pombo se asoma por la derecha, mira hacia el centro, pasa dos segundos fuera de pantalla y salta desde el centro inferior. Toma impulso con brazos y patas, sonríe y cierra los ojos en el aire. Vuelve a estirar las patas al bajar. Después reaparece por abajo y saluda. `Pombo-Movil-Bucle` repite el saludo y los parpadeos en la misma posición final. Para reproducirlo en la interfaz, ejecuta la entrada una vez y encadena el segundo clip en bucle.

```powershell
npm run render -- Pombo-Movil-Entrada out/pombo-movil-entrada.webm --codec=vp8 --pixel-format=yuva420p --image-format=png
npm run render -- Pombo-Movil-Bucle out/pombo-movil-bucle.webm --codec=vp8 --pixel-format=yuva420p --image-format=png
```

`Pombo-Movil-Pensando` usa un [SVG en tres cuartos](public/maestros/pombo-adolescente-pensando.svg) con la pata junto al hocico y la mirada hacia arriba a la derecha. El clip de cuatro segundos conserva la posición de Pombo en el saludo final y repite la mirada, los parpadeos y un leve balanceo.

[Ver el bucle de Pombo pensando](out/pombo-movil-pensando.webm).

```powershell
npm run render -- Pombo-Movil-Pensando out/pombo-movil-pensando.webm --codec=vp8 --pixel-format=yuva420p --image-format=png
```

## BK-43: entrada y bucle de bebé y niño

`Pombo-bebe-Entrada`, `Pombo-bebe-Bucle`, `Pombo-nino-Entrada` y
`Pombo-nino-Bucle` articulan las piezas de los rigs existentes, sin redibujar a
Pombo. Reusan el recorrido y los tiempos de `PomboMovil`: entrada de 440 frames
(14,667 s), saludo desde el frame 200, bucle de 120 frames (4 s), siempre 30 fps.
Niño conserva la cara original sin parpadeo por autorización del usuario; faltan
ojos independientes y variantes de párpados. El encargo de deconstrucción quedó anotado localmente; el usuario canceló
publicar el comentario de Jira.

```sh
npm run render -- Pombo-bebe-Entrada out/pombo-bebe-entrada.webm --codec=vp8 --pixel-format=yuva420p --image-format=png --scale=0.5
npm run render -- Pombo-bebe-Bucle out/pombo-bebe-bucle.webm --codec=vp8 --pixel-format=yuva420p --image-format=png --scale=0.5
npm run render -- Pombo-nino-Entrada out/pombo-nino-entrada.webm --codec=vp8 --pixel-format=yuva420p --image-format=png --scale=0.5
npm run render -- Pombo-nino-Bucle out/pombo-nino-bucle.webm --codec=vp8 --pixel-format=yuva420p --image-format=png --scale=0.5
```

Las composiciones fuente son 1080×1920; los renders de revisión a escala 0,5 son
540×960. Las evidencias locales están en `.ai/tasks/BK-43/evidencia/` del checkout
principal. **Aprobadas por el usuario y conectadas a Kids el 2026-11-29.** No se
han portado el maestro SVG ni el pensando vectorial a bebé/niño. El formato web,
estados y presupuestos de poses se describen en [frontend/README.md](../frontend/README.md).

## Maestro SVG de Pombo adolescente

En Remotion Studio, abre la carpeta `Pombo-vectorial`. `Pombo-Maestro-Secuencia` reúne el saludo, la escucha, la respuesta y el reposo en ocho segundos. Cada estado también tiene una composición propia. Las cinco composiciones usan el [mismo SVG maestro](public/maestros/pombo-adolescente-maestro.svg).

[Ver la prueba de ocho segundos con transparencia](out/pombo-maestro-secuencia.webm).

Durante el saludo, el hombro levanta el brazo, el codo flexiona el antebrazo y la muñeca sigue el gesto con un leve retraso. Cada pieza gira sobre su pivote en el SVG. La cola y la cabeza también giran sobre sus pivotes. En la escucha cambian la inclinación de la cabeza y la dirección de la mirada. La respuesta usa un gesto de los brazos y un movimiento breve de cabeza. Puedes ajustar los tiempos y los ángulos en `src/maestro.jsx`.

En el SVG, cada pata delantera tiene tres vistas bajo el grupo de su muñeca (`mano_izquierda` o `mano_derecha`). El dorso se muestra en reposo. Para el saludo, Remotion pasa por el perfil antes de mostrar la vista palmar con almohadillas. Los dibujos de perfil y palma se comparten en `<defs>` y la pata izquierda los reutiliza en espejo. En el orden de dibujo, el torso cubre el arranque de ambos hombros.

```powershell
npm run render -- Pombo-Maestro-Secuencia out/pombo-maestro-secuencia.webm --codec=vp8 --pixel-format=yuva420p --image-format=png
```

## Ilustraciones PNG

Cada ilustración de `pombo/` tiene una composición de cuatro segundos que se repite en bucle. El muestrario reproduce todas las poses y las composiciones individuales permiten ver o exportar cada una por separado.

Desde esta carpeta:

```powershell
npm ci
npm run check
npm run studio
```

En el panel de propiedades de una composición individual, `intensidad` ajusta cuánto se mueve el personaje (0 muestra la pose en reposo), `pieza` aísla una capa por su nombre y `fondo` acepta un color CSS o `transparent`. El modo predeterminado, `continuo`, desplaza e inclina la silueta completa y conserva las proporciones del dibujo. El modo `capas` mueve las piezas de forma independiente y conserva un respaldo recortado hacia dentro para cubrir huecos internos. Los giros amplios pueden seguir mostrando uniones cerca del contorno.

## Secuencia de interacción

Abre `Pombo-Interaccion-IA` y elige `etapa`. La prueba usa Pombo niño por defecto y mantiene el PNG de saludo de la etapa elegida durante todo el clip. Si el modelo recibe una imagen de referencia, usa ese mismo PNG durante toda la interacción. La composición simula los estados visuales mediante tiempos fijos.

| Tiempo | Estado | Movimiento |
| --- | --- | --- |
| 0–2 s | Saluda | Se balancea suavemente con la mano levantada |
| 2–5 s | Escucha | Inclina el cuerpo suavemente |
| 5–7 s | Responde | Hace un gesto corto de énfasis |
| 7–8 s | Vuelve al reposo | Retoma la respiración suave |

## Editar una ilustración

Los PNG de cada pose están en `public/rigs/<etapa>/<pose>/`. El archivo `rig.json` define el lienzo y lista las capas de atrás hacia delante. `x` e `y` colocan cada recorte en el lienzo original. `pivotX` y `pivotY` ubican la articulación respecto de la esquina superior izquierda del recorte. `parent`, cuando existe, vincula una pieza con otra para que se muevan juntas, conservando el orden visual de las capas.

Las rotaciones y los desplazamientos de las capas están en `src/motion.js`. Las capas se recortaron de ilustraciones planas. Usa movimientos moderados cerca de las articulaciones, donde el dibujo original ocultaba parte de la pieza.

Las siluetas de reproducción están en `public/siluetas/`. Para regenerarlas desde los originales con Sharp instalado, ejecuta `node scripts/limpiar-siluetas.cjs`. El script elimina píxeles de alfa tenue alejados de la silueta y conserva los bordes antialias junto a las zonas opacas.


## Exportar

Versiones aprobadas para previsualizar o descargar:

- [Muestrario de las 22 poses](out/pombo-muestrario.mp4)
- [Secuencia de interacción con transparencia](out/pombo-interaccion-ia.webm)
- [Pombo bebé saludando con transparencia](out/pombo-bebe-saludando.webm)

```powershell
npm run muestrario
npm run render -- pombo-bebe-saludando out/pombo-bebe-saludando.mp4
npm run render -- pombo-bebe-saludando out/pombo-bebe-saludando.webm --codec=vp8 --pixel-format=yuva420p --image-format=png
npm run render -- Pombo-Interaccion-IA out/pombo-interaccion-ia.webm --codec=vp8 --pixel-format=yuva420p --image-format=png
```

El WebM conserva la transparencia, útil para colocar a Pombo sobre otra escena.

## BK-43: encuadre del recuadro blanco

El saludo usa y=760 en lugar de 1110 para que el personaje completo quepa dentro
del lienzo de 1920 px. Los tiempos y el recorrido del vistazo/salto se conservan.
Los seis clips web de `frontend/assets/pombo/` se reexportan a escala 0,5, VP8 con
alfa, PNG y CRF 40; adolescente también usa ahora 540×960. `video/out/` conserva
los renders anteriores de revisión. El visor web alinea el vistazo al borde
derecho y centra el salto/saludo; el cambio lateral ocurre fuera de campo.
