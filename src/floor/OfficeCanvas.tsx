import { useEffect, useRef } from 'react';
import { FloorEngine } from './engine';
import { useStore } from '@/store/store';

/** The office floor: one canvas, drag to pan, pinch/buttons to zoom,
 *  tap an agent to select. The engine owns the rAF loop; React only mounts it. */
export function OfficeCanvas() {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<FloorEngine | null>(null);
  const select = useStore((s) => s.select);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const engine = new FloorEngine();
    engineRef.current = engine;
    engine.attach(canvas);

    const ro = new ResizeObserver(() => engine.resize());
    ro.observe(wrap);

    /* ── gestures ─────────────────────────────────────────────────────── */
    const pointers = new Map<number, { x: number; y: number }>();
    let moved = 0;
    let last = { x: 0, y: 0 };
    let pinchDist = 0;
    let panStart: { x: number; y: number; camX: number; camY: number } | null = null;

    const onPointerDown = (e: PointerEvent) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        moved = 0;
        last = { x: e.clientX, y: e.clientY };
        panStart = { x: e.clientX, y: e.clientY, camX: engine.camera.x, camY: engine.camera.y };
        canvas.setPointerCapture(e.pointerId);
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
        panStart = null;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchDist > 0 && d > 0) {
          const rect = canvas.getBoundingClientRect();
          const cx = (a.x + b.x) / 2 - rect.left;
          const cy = (a.y + b.y) / 2 - rect.top;
          engine.zoomBy(d / pinchDist, cx, cy);
        }
        pinchDist = d;
        moved = 99;
        return;
      }

      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      moved += Math.abs(dx) + Math.abs(dy);
      if (panStart && moved > 4) {
        engine.panBy(dx, dy);
      }
      last = { x: e.clientX, y: e.clientY };
    };

    const onPointerUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchDist = 0;
      if (pointers.size === 0 && moved < 8) {
        const rect = canvas.getBoundingClientRect();
        const id = engine.hitTest(e.clientX - rect.left, e.clientY - rect.top);
        if (id) select(id);
      }
      if (pointers.size === 0) panStart = null;
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      engine.zoomBy(e.deltaY < 0 ? 1.12 : 0.89, e.clientX - rect.left, e.clientY - rect.top);
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      engine.detach();
      engineRef.current = null;
    };
  }, [select]);

  return (
    <div ref={wrapRef} className="floor-wrap">
      <canvas ref={canvasRef} className="floor-canvas" />
      <div className="floor-controls">
        <button
          type="button"
          className="floor-btn"
          aria-label="Zoom in"
          onClick={() => engineRef.current?.zoomBy(1.25)}
        >
          +
        </button>
        <button
          type="button"
          className="floor-btn"
          aria-label="Zoom out"
          onClick={() => engineRef.current?.zoomBy(0.8)}
        >
          −
        </button>
        <button
          type="button"
          className="floor-btn floor-btn-fit"
          onClick={() => engineRef.current?.fit()}
        >
          FIT
        </button>
        <button
          type="button"
          className="floor-btn"
          aria-label="Center on selected agent"
          onClick={() => engineRef.current?.centerOnSelected()}
        >
          ◎
        </button>
      </div>
    </div>
  );
}
