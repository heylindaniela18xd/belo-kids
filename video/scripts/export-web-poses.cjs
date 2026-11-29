// Reusa el ffmpeg que instala Remotion; ninguna dependencia de producción nueva.
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const ffmpeg = process.argv[2] || path.join(root, 'video/node_modules', `@remotion/compositor-${process.platform}-${process.arch}`, 'ffmpeg');
for (const stage of ['bebe', 'nino', 'adolescente']) {
  const source = path.join(root, 'video/public/siluetas', stage);
  const target = path.join(root, 'frontend/assets/pombo', stage);
  fs.mkdirSync(target, {recursive: true});
  for (const name of fs.readdirSync(source).filter(n => n.endsWith('.png') && !n.includes('estudiando'))) {
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', path.join(source, name), '-vf', 'scale=256:-2',
      '-frames:v', '1', '-compression_level', '9', path.join(target, name)],
      {env: {...process.env, DYLD_LIBRARY_PATH: path.dirname(ffmpeg)}});
  }
}
console.log('Poses web exportadas, 256 px de ancho, alfa PNG.');
