const still = {x: 0, y: 0, angle: 0};

export function motionFor({name, pivotY, parent}, pose, phase) {
  const wave = Math.sin(phase);
  const side = name.includes('derech') ? -1 : 1;
  if (name === 'cabeza') {
    return {...still, angle: wave * (pose.endsWith('-husmeando') ? 2.2 : 1.5)};
  }
  if (name === 'cola' || name.startsWith('oreja')) {
    return {...still, angle: Math.sin(phase - 0.55) * 3 * side};
  }
  if (/^(brazo|pata|pierna)/.test(name)) {
    const arm = name.startsWith('brazo');
    const waving = pose.endsWith('-saludando') && arm && pivotY > 85;
    const active = arm && /-(celebrando|estudiando|protegiendo)$/.test(pose);
    const waveAngle = pose.startsWith('pombo-adolescente-') ? 5 : 3;
    return {...still, angle: Math.sin(phase * (waving ? 2 : 1)) * side *
      (waving ? waveAngle : active ? 2.5 : 1.25)};
  }
  if (/^(efecto|destello|rayo|sueno|lagrima|huella|acento)/.test(name)) {
    const offset = name.endsWith('-2') ? 0.4 : name.endsWith('-3') ? 0.8 : 0;
    const float = Math.sin(phase + offset) - Math.sin(offset);
    return {...still, y: float * (name.startsWith('sueno') ? -12 : 5)};
  }
  if (/^(escudo|lapiz|lupa|libro)/.test(name) && !parent) {
    return {...still, angle: wave * 2};
  }
  return still;
}

export function layerTransform(layer, motion) {
  const x = layer.x + layer.pivotX;
  const y = layer.y + layer.pivotY;
  return `translate(${x + motion.x}px, ${y + motion.y}px) rotate(${motion.angle}deg) translate(${-x}px, ${-y}px)`;
}
