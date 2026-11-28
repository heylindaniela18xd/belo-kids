import {createRequire} from 'node:module';
import {mkdir, writeFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {poses} from './contornos.mjs';

const require = createRequire(import.meta.url);
const sharp = require(process.env.POMBO_RIG_SHARP || 'sharp');
const folder = dirname(fileURLToPath(import.meta.url));
const repo = resolve(folder, '../../..');

function retainsColor(name, red, green, blue) {
  const white = red > 145 && green > 145 && blue > 145;
  const teal = green > 120 && green - red > 50 && blue > 95;
  const navy = red < 75 && green < 115 && blue < 170;
  if (name.startsWith('ceja-')) return teal;
  if (name.startsWith('ojo-')) return navy || white;
  if (name.startsWith('lagrima-')) return teal || white || (blue > 170 && green > red + 24);
  if (name === 'chupete') return white || teal;
  if (name.startsWith('efecto')) return teal || (red > 150 && green > 90 && blue < green - 50);
  return true;
}

function isFaceDetail(name) {
  return /^(ojo-|ceja-|lagrima-|chupete$)/.test(name);
}

function isPurple(red, green, blue) {
  return green < 45 && red > 72 && blue > 184 && blue - red > 80;
}

function sampleFacePurple(pixels, owners, headIndex) {
  const totals = [0, 0, 0];
  let count = 0;
  for (let index = 0; index < owners.length; index++) {
    if (owners[index] !== headIndex) continue;
    const offset = index * 4;
    const [r, g, b, a] = pixels.subarray(offset, offset + 4);
    if (a < 251 || !isPurple(r, g, b)) continue;
    totals[0] += r;
    totals[1] += g;
    totals[2] += b;
    count++;
  }
  if (!count) throw new Error('No se encontró el color de la cara');
  return totals.map((value) => value / count);
}

async function getMask(path, width, height) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><path fill="#fff" d="${path}" /></svg>`;
  return sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
}

/**
 * Assign each source pixel to one visible layer in stack order. Subpixel alpha
 * stays in the source so splitting and recombining does not change edge pixels.
 */
async function classify(layers, pixels, width, height) {
  const owners = new Uint8Array(width * height);
  for (const [index, descriptor] of layers.entries()) {
    if (!descriptor.path) continue;
    const mask = await getMask(descriptor.path, width, height);
    for (let pixel = 0; pixel < owners.length; pixel++) {
      const offset = pixel * 4;
      if (mask[offset + 3] < 128 || !pixels[offset + 3]) continue;
      if (retainsColor(descriptor.name, pixels[offset], pixels[offset + 1], pixels[offset + 2])) {
        owners[pixel] = index;
      }
    }
    if (isFaceDetail(descriptor.name)) {
      // Attach the blended contour to the same piece as the interior.
      const owned = owners.slice();
      for (let pixel = width; pixel < owners.length - width; pixel++) {
        const offset = pixel * 4;
        if (mask[offset + 3] < 128 || !pixels[offset + 3] || owned[pixel] === index) continue;
        if (owned[pixel - width] === index || owned[pixel + width] === index ||
            owned[pixel - 1] === index || owned[pixel + 1] === index) {
          owners[pixel] = index;
        }
      }
    }
  }
  return owners;
}

/**
 * Extend the closest visible joint color a few pixels below opaque layers.
 * The source owns every visible pixel at rest. This extension is only exposed
 * when a cut piece moves inside the silhouette, at the joint or around the face.
 */
function extendJoint(owners, pixels, width, bounds, index, bleed) {
  const [left, top, right, bottom] = bounds;
  const stride = right - left + 1;
  const rows = bottom - top + 1;
  const limit = rows * stride;
  const colors = new Int32Array(limit).fill(-1);
  const distances = new Uint8Array(limit);
  const queue = new Int32Array(limit);
  let tail = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < stride; col++) {
      const local = row * stride + col;
      const source = (top + row) * width + left + col;
      if (owners[source] !== index || !pixels[source * 4 + 3]) continue;
      colors[local] = source;
      queue[tail++] = local;
    }
  }
  for (let head = 0; head < tail; head++) {
    const local = queue[head];
    if (distances[local] >= bleed) continue;
    const col = local % stride;
    const neighboring = [
      col > 0 ? local - 1 : -1,
      col < stride - 1 ? local + 1 : -1,
      local >= stride ? local - stride : -1,
      local < limit - stride ? local + stride : -1,
    ];
    for (const next of neighboring) {
      if (next < 0 || colors[next] >= 0) continue;
      const source = (top + Math.floor(next / stride)) * width + left + next % stride;
      if (owners[source] <= index || pixels[source * 4 + 3] < 251) continue;
      colors[next] = colors[local];
      distances[next] = distances[local] + 1;
      queue[tail++] = next;
    }
  }
  return colors;
}

function cropBounds(layers, owners, pixels, width, height) {
  const bounds = layers.map(({pivot}) => [pivot[0], pivot[1], pivot[0], pivot[1]]);
  for (let pixel = 0; pixel < owners.length; pixel++) {
    if (!pixels[pixel * 4 + 3]) continue;
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    const current = bounds[owners[pixel]];
    current[0] = Math.min(current[0], x);
    current[1] = Math.min(current[1], y);
    current[2] = Math.max(current[2], x);
    current[3] = Math.max(current[3], y);
  }
  return bounds.map(([l, t, r, b], index) => {
    const pad = layers[index].bleed;
    return [Math.max(0, l - pad), Math.max(0, t - pad),
      Math.min(width - 1, r + pad), Math.min(height - 1, b + pad)];
  });
}

async function build(pose, layers) {
  const name = `pombo-bebe-${pose}`;
  const {data: pixels, info: {width, height}} = await sharp(resolve(repo, 'pombo/bebe', name + '.png'))
    .ensureAlpha().raw().toBuffer({resolveWithObject: true});
  const owners = await classify(layers, pixels, width, height);
  const bounds = cropBounds(layers, owners, pixels, width, height);
  const output = resolve(repo, 'video/public/rigs/bebe', name);
  await mkdir(output, {recursive: true});
  const rig = {width, height, layers: []};
  const rest = Buffer.alloc(pixels.length);
  const opaqueAtJoint = new Uint8Array(owners.length);
  const headIndex = layers.findIndex(({name: part}) => part === 'cabeza');
  const headMask = await getMask(layers[headIndex].path, width, height);
  const facePurple = sampleFacePurple(pixels, owners, headIndex);

  for (const [index, descriptor] of layers.entries()) {
    const [x, y, right, bottom] = bounds[index];
    const cropWidth = right - x + 1;
    const cropHeight = bottom - y + 1;
    const crop = Buffer.alloc(cropWidth * cropHeight * 4);
    const sources = extendJoint(owners, pixels, width, bounds[index], index, descriptor.bleed);
    let count = 0;
    for (const [local, source] of sources.entries()) {
      if (source < 0) continue;
      const originalOffset = source * 4;
      const targetOffset = ((y + Math.floor(local / cropWidth)) * width + x + local % cropWidth) * 4;
      const cropOffset = local * 4;
      const visiblePart = layers[owners[targetOffset / 4]].name;
      const isHiddenFace = index === headIndex && targetOffset !== originalOffset && isFaceDetail(visiblePart);
      if (isHiddenFace && headMask[targetOffset + 3] < 128) continue;
      pixels.copy(crop, cropOffset, originalOffset, originalOffset + 4);
      if (targetOffset === originalOffset) {
        count++;
        if (opaqueAtJoint[targetOffset / 4]) crop[cropOffset + 3] = 255;
      } else {
        if (isHiddenFace) {
          const [r, g, b] = pixels.subarray(originalOffset, originalOffset + 3);
          const weight = isPurple(r, g, b) ? 0.25 : 0;
          for (let channel = 0; channel < 3; channel++) {
            crop[cropOffset + channel] = Math.round(
              facePurple[channel] * (1 - weight) + pixels[originalOffset + channel] * weight,
            );
          }
        }
        crop[cropOffset + 3] = 255;
        opaqueAtJoint[targetOffset / 4] = 1;
      }
      crop.copy(rest, targetOffset, cropOffset, cropOffset + 4);
    }
    if (!count) throw new Error(`Capa vacía: ${name}/${descriptor.name}`);
    const file = descriptor.name + '.png';
    await sharp(crop, {raw: {width: cropWidth, height: cropHeight, channels: 4}})
      .png().toFile(resolve(output, file));
    const [pivotX, pivotY] = descriptor.pivot;
    rig.layers.push({name: descriptor.name, file, x, y, pivotX: pivotX - x, pivotY: pivotY - y,
      ...(descriptor.parent && {parent: descriptor.parent})});
  }

  for (let pixel = 0; pixel < owners.length; pixel++) {
    const offset = pixel * 4;
    if (!pixels[offset + 3]) continue;
    const colorMatches = pixels.subarray(offset, offset + 3).equals(rest.subarray(offset, offset + 3));
    const alphaDelta = rest[offset + 3] - pixels[offset + 3];
    if (!colorMatches || alphaDelta < 0 || alphaDelta > 4) {
      throw new Error(`La recomposición en reposo difiere en ${name}, píxel ${pixel}`);
    }
  }
  await writeFile(resolve(output, 'rig.json'), JSON.stringify(rig, null, 2) + '\n');
  console.log(`${name}: ${rig.layers.length} capas, color original verificado y diferencia alfa máxima de 4/255`);
}

for (const [pose, layers] of Object.entries(poses)) await build(pose, layers);
