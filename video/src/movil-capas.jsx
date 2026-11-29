import React from 'react';
import {Img, staticFile, useCurrentFrame} from 'remotion';
import {layerTransform} from './motion';

// Solo articula piezas existentes. Niño conserva la cara original, sin parpadeo.
export function PomboMovilCapas({rig, estado, inicio}) {
  const frame = useCurrentFrame() - inicio;
  const byName = new Map(rig.layers.map(layer => [layer.name, layer]));
  const phase = (frame % 120) * Math.PI * 2 / 120;
  const greeting = estado === 'saludo-continuo';
  const jumping = estado === 'salto';
  function motion(layer) {
    const {name, pivotY} = layer;
    if (name === 'cabeza') return {x: 0, y: 0, angle: greeting ? 1.2 * Math.sin(phase) : jumping ? -2 * Math.sin(Math.PI * frame / 63) : -2};
    if (name.startsWith('brazo')) {
      const waves = pivotY > 85;
      return {x: 0, y: 0, angle: greeting && waves ? Math.sin(2 * phase) * 4 : jumping ? Math.sin(Math.PI * frame / 63) * (waves ? -4 : 4) : 0};
    }
    if (name === 'cola') return {x: 0, y: 0, angle: greeting ? 1.8 * Math.sin(phase) : 0};
    if (/^(pierna|pata)/.test(name) && jumping) return {x: 0, y: 0, angle: Math.sin(Math.PI * frame / 63) * (name.includes('derech') ? -3 : 3)};
    return {x: 0, y: 0, angle: 0};
  }
  const scale = Math.min(1120 / rig.width, 1120 / rig.height);
  const blinkAt = ((frame % 120) + 120) % 120;
  const eyelid = greeting && blinkAt >= 78 && blinkAt <= 84 ? Math.max(0.08, Math.abs(blinkAt - 81) / 3) : 1;
  return <div style={{position: 'absolute', width: rig.width, height: rig.height,
    left: (1120 - rig.width * scale) / 2, top: (1120 - rig.height * scale) / 2,
    transform: `scale(${scale})`, transformOrigin: '0 0'}}>
    {rig.layers.filter(layer => layer.name !== 'sombra').map(layer => {
      const chain = [];
      for (let current = layer; current; current = byName.get(current.parent)) chain.unshift(current);
      const transform = chain.map(current => layerTransform(current, motion(current))).join(' ');
      return <div key={layer.name} style={{position: 'absolute', inset: 0, transformOrigin: '0 0', transform}}>
        <Img src={staticFile(`${rig.folder}/${layer.file}`)} style={{position: 'absolute', left: layer.x, top: layer.y,
          opacity: layer.opacity, transformOrigin: `${layer.pivotX}px ${layer.pivotY}px`,
          transform: layer.name.startsWith('ojo-') ? `scaleY(${eyelid})` : undefined}} />
      </div>;
    })}
  </div>;
}
