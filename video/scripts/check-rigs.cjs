const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const video = path.resolve(__dirname, '..');
const originals = path.join(video, '..', 'pombo');
const rigs = path.join(video, 'public', 'rigs');
const stages = ['bebe', 'nino', 'adolescente'];
let poses = 0;
let pieces = 0;

function pngInfo(filename) {
  const buffer = fs.readFileSync(filename);
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', filename);
  return {width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), colorType: buffer[25]};
}

for (const stage of stages) {
  const sourceFiles = fs.readdirSync(path.join(originals, stage)).filter((file) => file.endsWith('.png'));
  assert(sourceFiles.length > 0, stage);
  const stageRigs = path.join(rigs, stage);
  assert.deepEqual(
    fs.readdirSync(stageRigs, {withFileTypes: true}).filter((item) => item.isDirectory()).map((item) => item.name).sort(),
    sourceFiles.map((file) => path.parse(file).name).sort(),
    stage,
  );
  for (const file of sourceFiles) {
    const pose = path.parse(file).name;
    const folder = path.join(stageRigs, pose);
    const rig = JSON.parse(fs.readFileSync(path.join(folder, 'rig.json'), 'utf8'));
    const source = pngInfo(path.join(originals, stage, file));
    const silhouette = pngInfo(path.join(video, 'public', 'siluetas', stage, file));
    assert.equal(rig.width, source.width, pose);
    assert.equal(rig.height, source.height, pose);
    assert.deepEqual([silhouette.width, silhouette.height, silhouette.colorType], [rig.width, rig.height, 6], pose);
    assert(rig.layers.length >= 4, pose);
    const names = new Map(rig.layers.map((layer) => [layer.name, layer]));
    assert.equal(names.size, rig.layers.length, pose);
    for (const layer of rig.layers) {
      const label = `${pose}/${layer.name}`;
      assert.equal(path.basename(layer.file), layer.file, label);
      const image = pngInfo(path.join(folder, layer.file));
      assert([4, 6].includes(image.colorType), label);
      assert([layer.x, layer.y].every(Number.isInteger), label);
      assert([layer.pivotX, layer.pivotY].every(Number.isFinite), label);
      assert(layer.x >= 0 && layer.x + image.width <= rig.width, label);
      assert(layer.y >= 0 && layer.y + image.height <= rig.height, label);
      const ancestors = new Set([layer.name]);
      let parent = layer.parent;
      while (parent) {
        assert(names.has(parent) && !ancestors.has(parent), label);
        ancestors.add(parent);
        parent = names.get(parent).parent;
      }
      pieces++;
    }
    poses++;
  }
}

console.log(`Validadas ${poses} poses y ${pieces} piezas PNG.`);
