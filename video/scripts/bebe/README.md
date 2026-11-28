# Regenerar las capas de Pombo bebé

Desde `video/`, instala Sharp como dependencia local para la generación y ejecuta el script.

```sh
npm install --no-save --package-lock=false sharp
node scripts/bebe/generar-capas.mjs
```

Si Sharp ya está instalado en otro directorio, puedes indicar la ruta absoluta a su módulo en la variable de entorno `POMBO_RIG_SHARP`.

Los contornos y los pivotes editables se definen en `contornos.mjs` en coordenadas de la imagen original. El script vuelve a generar los PNG transparentes y el archivo `rig.json` de cada pose en `video/public/rigs/bebe/`. Los pivotes escritos en el manifiesto son relativos al recorte de cada PNG.

Las ilustraciones originales son planas. Los recortes conservan el color en reposo y contienen extensiones de color ocultas para permitir movimientos cortos en las uniones. El script valida el color y admite un aumento máximo de cuatro niveles de alfa sobre 255 en las zonas con relleno. Las piezas faciales y las orejas heredan el movimiento de la cabeza, y las manos del escudo heredan el movimiento del escudo.
