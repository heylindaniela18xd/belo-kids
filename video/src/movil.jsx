import React from 'react';
import {AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {PomboMaestro} from './maestro';
import {PomboPensando} from './pensando';
import {PomboMovilCapas} from './movil-capas';

export const mobileWidth = 1080;
export const mobileHeight = 1920;
export const mobileLoopFrames = 120;

const greetingStart = 200;
export const mobileFrames = greetingStart + 2 * mobileLoopFrames;
const characterSize = 1120;
const centerX = (mobileWidth - characterSize) / 2;
const hiddenY = mobileHeight + 40;
// El saludo completo cabe dentro del lienzo; antes se cortaban las patas.
const greetingY = 760;
const jumpStart = 111;
const jumpEnd = 174;

function transition(frame, start, end, easing = Easing.inOut(Easing.sin)) {
  return interpolate(frame, [start, end], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing});
}

function position(frame) {
  if (frame < 51) {
    const appear = transition(frame, 3, 19, Easing.out(Easing.cubic));
    const lean = transition(frame, 13, 28);
    const retreat = transition(frame, 36, 51, Easing.in(Easing.quad));
    const peek = appear * (1 - retreat);
    return {
      x: 1110 - (402 + 55 * lean) * peek,
      y: hiddenY - (521 + 97 * lean) * peek,
      angle: (-8 - 6 * lean) * peek,
    };
  }
  // Frames 51–110 are two full seconds offscreen at 30 fps.
  if (frame < jumpEnd) {
    const progress = transition(frame, jumpStart + 4, jumpEnd - 4, Easing.linear);
    const height = 4 * progress * (1 - progress);
    const angle = -4.2 * Math.sin(Math.PI * progress) + 0.7 * Math.sin(2 * Math.PI * progress);
    return {x: centerX, y: hiddenY - 1230 * height, angle};
  }
  const arrive = transition(frame, 180, greetingStart, Easing.out(Easing.cubic));
  return {x: centerX, y: hiddenY + (greetingY - hiddenY) * arrive, angle: 0};
}

export function PomboMovil({fondo = 'transparent', bucle = false, pensando = false, rig}) {
  const frame = useCurrentFrame();
  const {width, height} = useVideoConfig();
  const {x, y, angle} = bucle || pensando ? {x: centerX, y: greetingY, angle: 0} : position(frame);
  let estado = 'reposo';
  let inicio = 0;
  if (bucle || frame >= greetingStart) {
    estado = 'saludo-continuo';
    inicio = bucle ? 0 : greetingStart;
  } else if (frame < 51) {
    estado = 'vistazo';
  } else if (frame >= jumpStart && frame < jumpEnd) {
    estado = 'salto';
    inicio = jumpStart;
  }
  // Match the viewport width and keep the actor anchored to the bottom.
  const scale = width / mobileWidth;
  return <AbsoluteFill style={{backgroundColor: fondo, overflow: 'hidden'}}>
    <div style={{
      position: 'absolute', width: mobileWidth, height: mobileHeight,
      left: 0, top: height - mobileHeight * scale, transform: `scale(${scale})`,
      transformOrigin: 'top left',
    }}>
      <div style={{
        position: 'absolute', left: x, top: y, width: characterSize, height: characterSize,
        transform: `rotate(${angle}deg)`, transformOrigin: '50% 90%',
      }}>
        {rig ? <PomboMovilCapas rig={rig} estado={estado} inicio={inicio} /> : pensando ? <PomboPensando /> : <PomboMaestro estado={estado} inicio={inicio} sombra={false} />}
      </div>
    </div>
  </AbsoluteFill>;
}
