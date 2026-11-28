import React, {useEffect, useLayoutEffect, useState} from 'react';
import {AbsoluteFill, Easing, interpolate, staticFile, useCurrentFrame, useDelayRender, useVideoConfig} from 'remotion';

const source = 'maestros/pombo-adolescente-maestro.svg';
const ns = 'http://www.w3.org/2000/svg';
export const masterStates = ['saludo', 'escucha', 'respuesta', 'reposo'];
export const masterSequenceFrames = 240;
export const masterStateFrames = 120;

function ease(time, start, end) {
  return interpolate(time, [start, end], [0, 1], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.inOut(Easing.sin),
  });
}

function poseAt(time, state, total) {
  const lift = state === 'saludo' ? ease(time, 0.08, 0.6) * (1 - ease(time, 1.45, 2)) : 0;
  const wave = Math.sin((time - 0.6) * 2 * Math.PI * 2.4) * lift;
  const wristWave = Math.sin((time - 0.67) * 2 * Math.PI * 2.4) * lift;
  const listen = state === 'escucha' ? Math.sin(Math.PI * ease(time, 0, 3)) : 0;
  const emphasis = state === 'respuesta' ? Math.sin(Math.PI * ease(time, 0, 1.9)) : 0;
  const peek = state === 'vistazo' ? ease(time, 0.19, 0.85) * (1 - ease(time, 1.23, 1.68)) : 0;
  const jumping = state === 'salto';
  const push = jumping ? ease(time, 0.11, 0.48) * (1 - ease(time, 0.56, 0.93)) : 0;
  const tuck = jumping ? ease(time, 0.38, 0.94) * (1 - ease(time, 1.12, 1.58)) : 0;
  const land = jumping ? ease(time, 1.15, 1.65) * (1 - ease(time, 1.7, 1.97)) : 0;
  const idle = Math.sin(total * 2 * Math.PI / 4);
  return {
    vistaPata: lift > 0.65 ? 'palmar' : lift > 0.32 ? 'perfil' : 'dorso',
    feliz: jumping,
    ojosFelices: jumping && tuck > 0.2,
    blink: !jumping && (Math.abs(total % 4 - 1.27) < 0.065 || Math.abs(total % 4 - 3.42) < 0.065),
    rot: {
      cola: 2.6 * idle + 2.5 * lift,
      cabeza: -4.5 * listen + 2.6 * emphasis * Math.sin(time * Math.PI * 2) - 2 * lift - 5 * peek
        - 3 * push + 2 * land,
      brazo_derecho: -55 * lift + 3 * wave - 9 * emphasis - 47 * push - 78 * tuck - 29 * land,
      antebrazo_derecho: -68 * lift + 13 * wave - 7 * emphasis - 18 * push - 36 * tuck + 10 * land,
      mano_derecha: -27 * lift + 14 * wristWave + 4 * emphasis - 12 * tuck,
      brazo_izquierdo: 2 * idle + 9 * emphasis + 55 * push + 110 * tuck + 32 * land,
      pierna_izquierda: -5 * push + 17 * tuck - 9 * land,
      pierna_derecha: 8 * push - 25 * tuck + 6 * land,
      pata_izquierda: -11 * tuck + 7 * land,
      pata_derecha: 15 * tuck - 4 * land,
    },
    xMirada: 4 * listen - 10 * peek,
    yMirada: 2 * emphasis - 7 * push - 3 * tuck + 7 * land,
    bodyY: -(1 - Math.cos(total * Math.PI / 2)) - 3 * emphasis,
  };
}

function timeline(time) {
  if (time < 2) return {state: 'saludo', time};
  if (time < 5) return {state: 'escucha', time: time - 2};
  if (time < 7) return {state: 'respuesta', time: time - 5};
  return {state: 'reposo', time: time - 7};
}

function draw(master, pose, sombra) {
  const svg = master.cloneNode(true);
  if (!sombra) svg.querySelector('#sombra')?.remove();
  const body = svg.ownerDocument.createElementNS(ns, 'g');
  const artwork = Array.from(svg.children).filter((node) => node.tagName === 'g' && node.id !== 'sombra');
  svg.append(body);
  body.append(...artwork);
  body.setAttribute('transform', `translate(0 ${pose.bodyY})`);
  for (const [id, degrees] of Object.entries(pose.rot)) {
    const group = svg.querySelector(`#${id}`);
    const [x, y] = group.getAttribute('data-pivot').split(',');
    group.setAttribute('transform', `rotate(${degrees} ${x} ${y})`);
  }
  for (const view of ['dorso', 'perfil', 'palmar']) {
    svg.querySelector(`#mano_derecha_${view}`).setAttribute('display', view === pose.vistaPata ? 'inline' : 'none');
  }
  if (pose.feliz) svg.querySelector('#sonrisa_salto').removeAttribute('display');
  if (pose.ojosFelices) svg.querySelector('#ojos_salto').removeAttribute('display');
  for (const [side, pupil, eyelid] of [
    ['izquierdo', 'izquierda', 'M458 370 Q510 418 562 370'],
    ['derecho', 'derecha', 'M705 370 Q757 418 809 370'],
  ]) {
    svg.querySelector(`#pupila_${pupil}`).setAttribute('transform', `translate(${pose.xMirada} ${pose.yMirada})`);
    if (pose.ojosFelices) {
      svg.querySelector(`#ojo_${side}`).setAttribute('visibility', 'hidden');
      continue;
    }
    if (!pose.blink) continue;
    const eye = svg.querySelector(`#ojo_${side}`);
    eye.setAttribute('visibility', 'hidden');
    const line = svg.ownerDocument.createElementNS(ns, 'path');
    line.setAttribute('d', eyelid);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', '#10203e');
    line.setAttribute('stroke-width', '16');
    line.setAttribute('stroke-linecap', 'round');
    eye.after(line);
  }
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  return new XMLSerializer().serializeToString(svg);
}

const masterNodes = [
  'cola[data-pivot]', 'cabeza[data-pivot]', 'brazo_derecho[data-pivot]',
  'antebrazo_derecho[data-pivot]', 'mano_derecha[data-pivot]',
  'mano_derecha_dorso', 'mano_derecha_perfil', 'mano_derecha_palmar',
  'pierna_izquierda[data-pivot]', 'pierna_derecha[data-pivot]',
  'pata_izquierda[data-pivot]', 'pata_derecha[data-pivot]', 'sonrisa_salto', 'ojos_salto',
  'brazo_izquierdo[data-pivot]', 'ojo_izquierdo',
  'ojo_derecho', 'pupila_izquierda', 'pupila_derecha',
];

export function useSvgMaster(sourcePath, requiredNodes) {
  const [master, setMaster] = useState(null);
  const {delayRender, continueRender, cancelRender} = useDelayRender();
  useEffect(() => {
    const pending = delayRender('Cargando SVG maestro de Pombo');
    const request = new AbortController();
    fetch(staticFile(sourcePath), {signal: request.signal}).then((response) => {
      if (!response.ok) throw new Error(`No se pudo leer el maestro SVG (${response.status})`);
      return response.text();
    }).then((text) => {
      if (request.signal.aborted) return;
      const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
      if (doc.documentElement.localName !== 'svg' || requiredNodes.some((id) => !doc.querySelector(`#${id}`))) {
        throw new Error('Al maestro SVG le faltan grupos o pivotes para la animación');
      }
      setMaster({element: doc.documentElement, pending});
    }).catch((error) => {
      if (!request.signal.aborted) cancelRender(error);
    });
    return () => {
      request.abort();
      continueRender(pending);
    };
  }, [delayRender, continueRender, cancelRender, sourcePath, requiredNodes]);
  useLayoutEffect(() => {
    if (master) continueRender(master.pending);
  }, [master, continueRender]);
  return master?.element ?? null;
}

export function PomboMaestro({estado = 'secuencia', fondo = 'transparent', inicio = 0, sombra = true}) {
  const master = useSvgMaster(source, masterNodes);
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const time = Math.max(frame - inicio, 0) / fps;
  const current = estado === 'secuencia' ? timeline(time) : {
    state: estado === 'saludo-continuo' ? 'saludo' : estado,
    time: estado === 'saludo-continuo' ? time % 4 : time,
  };
  return <AbsoluteFill style={{backgroundColor: fondo, padding: sombra ? 42 : 0}}>
    {master && <div role="img" aria-label="Pombo adolescente"
      style={{width: '100%', height: '100%', lineHeight: 0}}
      dangerouslySetInnerHTML={{__html: draw(master, poseAt(current.time, current.state, time), sombra)}} />}
  </AbsoluteFill>;
}
