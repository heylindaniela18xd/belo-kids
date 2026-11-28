# Pombo en Remotion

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
