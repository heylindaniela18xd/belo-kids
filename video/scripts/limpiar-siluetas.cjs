const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require(process.env.POMBO_RIG_SHARP || 'sharp');

const source = path.resolve(__dirname, '../../pombo');
const output = path.resolve(__dirname, '../public/siluetas');
const stages = ['bebe', 'nino', 'adolescente'];

async function clean(stage, file) {
  const {data, info: {width, height}} = await sharp(path.join(source, stage, file))
    .ensureAlpha().raw().toBuffer({resolveWithObject: true});
  const area = width * height;
  const dense = new Uint8Array(area);
  for (let pixel = 0; pixel < area; pixel++) dense[pixel] = data[pixel * 4 + 3] >= 100;
  let removed = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = y * width + x;
      const alpha = pixel * 4 + 3;
      if (data[alpha] === 0 || data[alpha] >= 100) continue;
      let supported = false;
      for (let row = Math.max(y - 2, 0); row <= Math.min(y + 2, height - 1); row++) {
        for (let col = Math.max(x - 2, 0); col <= Math.min(x + 2, width - 1); col++) {
          supported ||= Boolean(dense[row * width + col]);
        }
      }
      if (!supported) {
        data[alpha] = 0;
        removed++;
      }
    }
  }
  await sharp(data, {raw: {width, height, channels: 4}}).png().toFile(path.join(output, stage, file));
  console.log(`${file}: ${removed} píxeles de alfa tenue aislados`);
}

async function main() {
  for (const stage of stages) {
    await fs.mkdir(path.join(output, stage), {recursive: true});
    for (const file of (await fs.readdir(path.join(source, stage))).filter((name) => name.endsWith('.png'))) {
      await clean(stage, file);
    }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
