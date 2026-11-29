import React from 'react';
import {
  AbsoluteFill, Composition, Folder, Img, Series, registerRoot, staticFile,
  useCurrentFrame, useVideoConfig,
} from 'remotion';
import {z} from 'zod';
import {layerTransform, motionFor} from './motion';
import {interactionAt, interactionFrames, Silueta} from './silueta';
import {masterSequenceFrames, masterStateFrames, masterStates, PomboMaestro} from './maestro';
import {mobileFrames, mobileHeight, mobileLoopFrames, mobileWidth, PomboMovil} from './movil';
import {thinkingSeconds} from './pensando';

const descriptors = require.context('../public/rigs', true, /\/rig\.json$/);
const stages = ['bebe', 'nino', 'adolescente'];
const rigs = descriptors.keys().map((key) => {
  const [, stage, pose] = key.split('/');
  return {...descriptors(key), pose, stage, folder: `rigs/${stage}/${pose}`};
}).sort((first, second) => stages.indexOf(first.stage) - stages.indexOf(second.stage)
  || first.pose.localeCompare(second.pose));

const duration = 120;
const fps = 30;
const controls = z.object({
  intensidad: z.number().min(0).max(2),
  fondo: z.string(),
  pieza: z.string(),
  modo: z.enum(['continuo', 'capas']),
});

function Piece({layer, byName, framePhase, folder, pose, intensity}) {
  const transforms = [];
  if (layer.name !== 'sombra') {
    const lift = (1 - Math.cos(framePhase)) * intensity * 2;
    transforms.push(`translateY(${-lift}px)`);
  }
  const chain = [];
  for (let current = layer; current; current = byName.get(current.parent)) {
    chain.unshift(current);
  }
  for (const current of chain) {
    const motion = motionFor(current, pose, framePhase);
    transforms.push(layerTransform(current, {
      x: motion.x * intensity, y: motion.y * intensity, angle: motion.angle * intensity,
    }));
  }
  return <div style={{
    position: 'absolute', inset: 0, transformOrigin: '0 0', transform: transforms.join(' '),
  }}>
    <Img src={staticFile(`${folder}/${layer.file}`)} style={{
      position: 'absolute', left: layer.x, top: layer.y, opacity: layer.opacity,
    }} />
  </div>;
}

function Pombo({rig, intensidad = 1, fondo = 'transparent', pieza = '', modo = 'continuo', interaccion = false}) {
  const frame = useCurrentFrame();
  const {width, height} = useVideoConfig();
  const scale = Math.min(width / rig.width, height / rig.height);
  const phase = (frame % duration) * 2 * Math.PI / duration;
  const breath = (1 - Math.cos(phase)) * intensidad;
  const motion = interaccion ? interactionAt(frame) : {
    lift: breath * 2, tilt: Math.sin(phase) * intensidad * 0.75,
  };
  const byName = new Map(rig.layers.map((layer) => [layer.name, layer]));

  return <AbsoluteFill style={{backgroundColor: fondo}}>
    <div style={{
      position: 'absolute', width: rig.width, height: rig.height,
      left: Math.floor((width - rig.width) / 2), top: Math.floor((height - rig.height) / 2),
      transform: `scale(${scale})`,
    }}>
      {modo === 'continuo' && !pieza ? <Silueta rig={rig} {...motion} /> : <>
        {!pieza && <Silueta rig={rig} lift={breath * 2} respaldo />}
        {rig.layers.filter((layer) => !pieza || layer.name === pieza).map((layer) => <Piece
          key={layer.name} layer={layer} byName={byName}
          framePhase={phase} folder={rig.folder} pose={rig.pose}
          intensity={intensidad} />)}
      </>}
    </div>
  </AbsoluteFill>;
}

function Muestrario() {
  return <Series>{rigs.map((rig) => <Series.Sequence key={rig.pose} durationInFrames={duration}>
    <Pombo rig={rig} fondo="#f4eddf" />
  </Series.Sequence>)}</Series>;
}

function Interaccion({etapa, fondo}) {
  const rig = rigs.find(({pose}) => pose === `pombo-${etapa}-saludando`);
  return <Pombo rig={rig} fondo={fondo} interaccion />;
}

const individual = rigs.map((rig) => {
  function Pose(props) {
    return <Pombo {...props} rig={rig} />;
  }
  return {rig, Pose};
});

function Root() {
  return <>
    <Folder name="Pombo-movil">
      {['bebe', 'nino'].map(stage => {
        const rig = rigs.find(rig => rig.pose === `pombo-${stage}-saludando`);
        return <Folder key={stage} name={`Movil-${stage}`}>
          <Composition id={`Pombo-${stage}-Entrada`} component={PomboMovil} durationInFrames={mobileFrames}
            fps={fps} width={mobileWidth} height={mobileHeight} defaultProps={{fondo: 'transparent', rig, bucle: false}} />
          <Composition id={`Pombo-${stage}-Bucle`} component={PomboMovil} durationInFrames={mobileLoopFrames}
            fps={fps} width={mobileWidth} height={mobileHeight} defaultProps={{fondo: 'transparent', rig, bucle: true}} />
        </Folder>;
      })}
      <Composition id="Pombo-Movil-Entrada" component={PomboMovil} durationInFrames={mobileFrames}
        fps={fps} width={mobileWidth} height={mobileHeight} schema={z.object({fondo: z.string(), bucle: z.literal(false)})}
        defaultProps={{fondo: 'transparent', bucle: false}} />
      <Composition id="Pombo-Movil-Bucle" component={PomboMovil} durationInFrames={mobileLoopFrames}
        fps={fps} width={mobileWidth} height={mobileHeight} schema={z.object({fondo: z.string(), bucle: z.literal(true)})}
        defaultProps={{fondo: 'transparent', bucle: true}} />
      <Composition id="Pombo-Movil-Pensando" component={PomboMovil} durationInFrames={thinkingSeconds * fps}
        fps={fps} width={mobileWidth} height={mobileHeight} schema={z.object({fondo: z.string(), pensando: z.literal(true)})}
        defaultProps={{fondo: 'transparent', pensando: true}} />
    </Folder>
    <Folder name="Pombo-vectorial">
      <Composition id="Pombo-Maestro-Secuencia" component={PomboMaestro} durationInFrames={masterSequenceFrames}
        fps={fps} width={1080} height={1080} schema={z.object({estado: z.literal('secuencia'), fondo: z.string()})}
        defaultProps={{estado: 'secuencia', fondo: 'transparent'}} />
      {masterStates.map((estado) => <Composition key={estado} id={`Pombo-Maestro-${estado}`}
        component={PomboMaestro} durationInFrames={masterStateFrames} fps={fps} width={1080} height={1080}
        schema={z.object({estado: z.literal(estado), fondo: z.string()})}
        defaultProps={{estado, fondo: 'transparent'}} />)}
    </Folder>
    {rigs.length > 0 && <Composition id="Pombo-Muestrario" component={Muestrario}
      durationInFrames={duration * rigs.length} fps={fps} width={1080} height={1080} />}
    <Composition id="Pombo-Interaccion-IA" component={Interaccion} durationInFrames={interactionFrames}
      fps={fps} width={1080} height={1080}
      schema={z.object({etapa: z.enum(stages), fondo: z.string()})}
      defaultProps={{etapa: 'nino', fondo: 'transparent'}} />
    {stages.map((stage) => <Folder key={stage} name={stage}>
      {individual.filter(({rig}) => rig.stage === stage).map(({rig, Pose}) => <Composition
        key={rig.pose} id={rig.pose} component={Pose} fps={fps}
        durationInFrames={duration} width={Math.ceil(rig.width / 2) * 2}
        height={Math.ceil(rig.height / 2) * 2}
        schema={controls} defaultProps={{intensidad: 1, fondo: 'transparent', pieza: '', modo: 'continuo'}} />)}
    </Folder>)}
  </>;
}

registerRoot(Root);
