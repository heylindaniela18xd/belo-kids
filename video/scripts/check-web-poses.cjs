const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../../frontend/assets/pombo');
for (const stage of ['bebe', 'nino', 'adolescente']) {
  let total = 0;
  for (const pose of ['base', 'saludando', 'husmeando', 'protegiendo', 'triste', 'durmiendo', stage === 'bebe' ? 'celebrando' : 'feliz']) {
    const file = path.join(root, stage, `pombo-${stage}-${pose}.png`);
    const png = fs.readFileSync(file);
    assert.equal(png.readUInt32BE(16), 256, file);
    assert(png.length <= 160_000, file);
    total += png.length;
  }
  assert(total <= 800_000, `${stage}: ${total}`);
  console.log(`${stage}: ${total} bytes; tope por etapa 800000, por pose 160000.`);
  let videos = 0;
  for (const mode of ['entrada', 'bucle']) {
    const file = path.join(root, stage, `pombo-${stage}-${mode}.webm`);
    const size = fs.statSync(file).size;
    assert(size <= 1_000_000, file);
    videos += size;
  }
  assert(videos <= 1_250_000, `${stage}: videos ${videos}`);
  assert(total + videos <= 2_000_000, `${stage}: total ${total + videos}`);
  console.log(`${stage}: poses + videos ${total + videos} bytes; tope total por etapa 2000000.`);
}
