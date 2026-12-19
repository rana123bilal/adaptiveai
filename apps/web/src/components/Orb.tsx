import './Orb.css';
import { useEffect, useRef } from 'react';
import { mountOrb } from './orbRenderer';

export function Orb() {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    return element ? mountOrb(element) : undefined;
  }, []);

  return (
    <div className="orb-scene" aria-hidden="true">
      <div className="orb-halo" />
      <div className="orb-fallback" />
      <canvas ref={canvas} className="orb-canvas" />
    </div>
  );
}
