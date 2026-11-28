import React from 'react';
import {useCurrentFrame, useVideoConfig} from 'remotion';
import {useSvgMaster} from './maestro';

const source = 'maestros/pombo-adolescente-pensando.svg';
const groups = [
  'pensando-cola[data-pivot]', 'pensando-pata[data-pivot]', 'pensando-ojos',
  'pensando-parpados', 'pensando-pupila-cerca', 'pensando-pupila-lejos', 'pensando-cejas',
];
export const thinkingSeconds = 4;

function draw(master, time) {
  const svg = master.cloneNode(true);
  const find = (id) => svg.querySelector(`#pensando-${id}`);
  const phase = time * 2 * Math.PI / thinkingSeconds;
  const drift = Math.sin(phase);
  const bob = 0.5 - 0.5 * Math.cos(phase);
  const blink = (time > 1.27 && time < 1.41) || (time > 3.05 && time < 3.19);
  const body = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'g');
  const parts = Array.from(svg.children).filter((child) => child.localName === 'g');
  svg.append(body);
  body.append(...parts);
  body.setAttribute('transform', `translate(0 ${-2.5 * bob}) rotate(${-1.6 * bob} 628 887)`);

  for (const [id, angle] of [['cola', 2.4 * drift], ['pata', 1.4 * Math.sin(phase * 2)]]) {
    const group = find(id);
    const [x, y] = group.getAttribute('data-pivot').split(',');
    group.setAttribute('transform', `rotate(${angle} ${x} ${y})`);
  }
  for (const id of ['pupila-cerca', 'pupila-lejos']) {
    find(id).setAttribute('transform', `translate(${5 * drift} ${-5 * bob})`);
  }
  find('cejas').setAttribute('transform', `translate(0 ${-4 * bob})`);
  if (blink) {
    find('ojos').setAttribute('display', 'none');
    find('parpados').removeAttribute('display');
  }
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  return new XMLSerializer().serializeToString(svg);
}

export function PomboPensando() {
  const master = useSvgMaster(source, groups);
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  return master && <div role="img" aria-label="Pombo adolescente pensando"
    style={{width: '100%', height: '100%', lineHeight: 0}}
    dangerouslySetInnerHTML={{__html: draw(master, frame / fps % thinkingSeconds)}} />;
}
