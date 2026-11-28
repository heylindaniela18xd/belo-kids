import React, {useId} from 'react';
import {Img, staticFile} from 'remotion';

export function Silueta({rig, lift = 0, tilt = 0, respaldo = false}) {
  const filterId = `interior-${useId().replace(/[^a-zA-Z0-9-]/g, '')}`;
  const {width, height} = rig;
  return <>
    {respaldo && <svg width="0" height="0" style={{position: 'absolute'}} aria-hidden="true">
      <defs>
        <filter id={filterId} filterUnits="userSpaceOnUse" x="0" y="0" width={width} height={height}
          colorInterpolationFilters="sRGB">
          <feMorphology in="SourceAlpha" operator="erode" radius="12" result="interior" />
          <feComposite in="SourceGraphic" in2="interior" operator="in" />
        </filter>
      </defs>
    </svg>}
    <Img src={staticFile(`siluetas/${rig.stage}/${rig.pose}.png`)} style={{
      position: 'absolute', inset: 0, width, height, transformOrigin: '50% 86%',
      transform: `translateY(${-lift}px) rotate(${tilt}deg)`,
      filter: respaldo ? `url(#${filterId})` : undefined,
    }} />
  </>;
}

export const interactionFrames = 240;

export function interactionAt(frame) {
  const elapsed = frame / 30;
  const breath = 0.5 - 0.5 * Math.cos(elapsed * Math.PI / 2);
  const greeting = elapsed < 2 ? Math.sin(elapsed * Math.PI / 2) : 0;
  const listening = elapsed >= 2 && elapsed < 5 ? Math.sin((elapsed - 2) * Math.PI / 3) : 0;
  const response = elapsed >= 5 && elapsed < 7 ? Math.sin((elapsed - 5) * Math.PI / 2) : 0;
  return {
    lift: 3 * breath + 4 * greeting + 6 * response,
    tilt: 1.2 * greeting * Math.sin(elapsed * 2 * Math.PI) - 1.7 * listening
      + 1.2 * response * Math.sin((elapsed - 5) * Math.PI * 2),
  };
}
