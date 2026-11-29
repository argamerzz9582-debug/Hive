/* The floor engine: owns character positions, paths and animation, and draws
 * the whole scene each frame. Deliberately outside React — 60fps movement
 * should not re-render components; the UI reads agent status from the store. */

import { useStore, type Agent, type StationKind, type StatusKind } from '@/store/store';
import { sceneFrameBufs, SCENE_W, SCENE_H, type SceneFrames } from '@/scene/office/portraitArt';
import { findPath, advanceAlongPath } from '@/scene/office/pathfinding';
import { loadOffice, nearestWalkable, STATION_TILES, PRIMARY_SEATS, type OfficeMap, type Point } from './tiled';

export const STATUS_COLORS: Record<StatusKind, string> = {
  idle: '#A199AB',
  thinking: '#4F9FAF',
  working: '#DCAB3C',
  waiting: '#6D87D6',
  blocked: '#D96A62',
  success: '#5CA97A'
};

interface Walker {
  agentId: string;
  x: number;            // pixel position (feet)
  y: number;
  dir: 'down' | 'up' | 'left' | 'right';
  path: Point[];
  moving: boolean;
  phase: 0 | 1 | 2;
  animT: number;
  bubble: 'none' | 'dots' | 'bang';
  name: string;
  status: StatusKind;
  station: StationKind;
  seat: number;
  character: string;
}

const WALK_SPEED = 42; // px/s
const FRAME_MS = 160;

export class FloorEngine {
  private map: OfficeMap | null = null;
  private walkers = new Map<string, Walker>();
  private framesCache = new Map<string, SceneFrames>();
  private raf = 0;
  private lastT = 0;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;

  camera = { scale: 1, x: 0, y: 0, min: 0.5, max: 5 };
  selectedId: string | null = null;
  private dpr = 1;
  private cssW = 0;
  private cssH = 0;
  private unsub: (() => void) | null = null;
  private readyPromise: Promise<void> | null = null;
  onReady: (() => void) | null = null;

  attach(canvas: HTMLCanvasElement): void {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.resize();
    this.readyPromise = loadOffice().then((map) => {
      this.map = map;
      this.fit();
      this.syncAgents();
      this.onReady?.();
    });
    this.unsub = useStore.subscribe(() => this.syncAgents());
    this.lastT = performance.now();
    const loop = (t: number) => {
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(64, t - this.lastT);
      this.lastT = t;
      this.update(dt);
      this.draw();
    };
    this.raf = requestAnimationFrame(loop);
  }

  detach(): void {
    cancelAnimationFrame(this.raf);
    this.unsub?.();
    this.unsub = null;
    this.canvas = null;
    this.ctx = null;
  }

  resize(): void {
    if (!this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    this.cssW = rect.width;
    this.cssH = rect.height;
    this.canvas.width = Math.max(1, Math.round(rect.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * this.dpr));
  }

  /** Fit the whole office into the viewport (contain). */
  fit(): void {
    if (!this.map || !this.cssW || !this.cssH) return;
    const pad = 12;
    const s = Math.min((this.cssW - pad * 2) / this.map.pxW, (this.cssH - pad * 2) / this.map.pxH);
    this.camera.scale = Math.max(this.camera.min, Math.min(this.camera.max, s));
    this.camera.x = (this.cssW - this.map.pxW * this.camera.scale) / 2;
    this.camera.y = (this.cssH - this.map.pxH * this.camera.scale) / 2;
  }

  zoomBy(factor: number, cx?: number, cy?: number): void {
    const c = this.camera;
    const prev = c.scale;
    c.scale = Math.max(c.min, Math.min(c.max, c.scale * factor));
    const ax = cx ?? this.cssW / 2;
    const ay = cy ?? this.cssH / 2;
    c.x = ax - ((ax - c.x) / prev) * c.scale;
    c.y = ay - ((ay - c.y) / prev) * c.scale;
  }

  panBy(dx: number, dy: number): void {
    this.camera.x += dx;
    this.camera.y += dy;
  }

  centerOnSelected(): void {
    const w = this.selectedId ? this.walkers.get(this.selectedId) : null;
    if (!w || !this.map) return;
    this.camera.x = this.cssW / 2 - w.x * this.camera.scale;
    this.camera.y = this.cssH / 2 - w.y * this.camera.scale;
  }

  /** Screen (css px) → agent under the point, if any. */
  hitTest(sx: number, sy: number): string | null {
    const wx = (sx - this.camera.x) / this.camera.scale;
    const wy = (sy - this.camera.y) / this.camera.scale;
    let best: { id: string; d: number } | null = null;
    for (const w of this.walkers.values()) {
      const dx = wx - w.x;
      const dy = wy - (w.y - SCENE_H * 0.6);
      const d = Math.hypot(dx, dy);
      if (d < 22 && (!best || d < best.d)) best = { id: w.agentId, d };
    }
    return best?.id ?? null;
  }

  /* ── state sync ─────────────────────────────────────────────────────── */

  private syncAgents(): void {
    if (!this.map) return;
    const { agents, selectedId } = useStore.getState();
    this.selectedId = selectedId;

    const seen = new Set<string>();
    for (const agent of agents) {
      seen.add(agent.id);
      let w = this.walkers.get(agent.id);
      if (!w) {
        const seatName = PRIMARY_SEATS[agent.seat % PRIMARY_SEATS.length];
        const seatPx = this.map.spawns.get(seatName) ?? { x: 4, y: 4 };
        w = {
          agentId: agent.id,
          x: seatPx.x * this.map.tileSize,
          y: seatPx.y * this.map.tileSize,
          dir: 'down',
          path: [],
          moving: false,
          phase: 0,
          animT: 0,
          bubble: 'none',
          name: agent.name,
          status: agent.status,
          station: agent.station,
          seat: agent.seat,
          character: agent.character
        };
        this.walkers.set(agent.id, w);
      }
      const changed =
        w.status !== agent.status || w.station !== agent.station || w.name !== agent.name;
      w.status = agent.status;
      w.station = agent.station;
      w.name = agent.name;
      w.character = agent.character;
      // A walker that starts mid-work (restored state) heads to its station.
      if (changed || (w.path.length === 0 && !w.moving && agent.station !== 'desk' && agent.status !== 'idle')) {
        this.retarget(w, agent);
      }
    }
    for (const id of [...this.walkers.keys()]) {
      if (!seen.has(id)) this.walkers.delete(id);
    }
  }

  private retarget(w: Walker, agent: Agent): void {
    const map = this.map!;
    let goalTile: Point;
    if (w.station === 'desk' || agent.status === 'idle' || agent.status === 'success' || agent.status === 'blocked') {
      const seatName = PRIMARY_SEATS[agent.seat % PRIMARY_SEATS.length];
      goalTile = map.spawns.get(seatName) ?? { x: 4, y: 4 };
    } else {
      goalTile = STATION_TILES[w.station] ?? STATION_TILES.board;
    }
    const goal = nearestWalkable(map, goalTile.x, goalTile.y);
    const start = { x: Math.floor(w.x / map.tileSize), y: Math.floor(w.y / map.tileSize) };
    const walkable = {
      width: map.width,
      height: map.height,
      isWalkable: (x: number, y: number) => map.walkable[y]?.[x] ?? false
    };
    const path = findPath(walkable, start, goal);
    w.path = path ?? [];
    w.moving = w.path.length > 0;
    if (!w.moving) w.path = [];
    w.bubble =
      agent.status === 'working' ? 'dots'
      : agent.status === 'thinking' ? 'dots'
      : agent.status === 'blocked' ? 'bang'
      : 'none';
  }

  /* ── per-frame ──────────────────────────────────────────────────────── */

  private update(dt: number): void {
    if (!this.map) return;
    const sec = dt / 1000;
    for (const w of this.walkers.values()) {
      if (w.path.length > 0) {
        const map = this.map;
        const step = advanceAlongPath(w.x, w.y, w.path, (tile) => ({
          x: tile.x * map.tileSize + map.tileSize / 2,
          y: tile.y * map.tileSize + map.tileSize
        }), WALK_SPEED * sec);
        const dx = step.x - w.x;
        const dy = step.y - w.y;
        if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
          w.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
        }
        w.x = step.x;
        w.y = step.y;
        w.path.splice(0, step.consumed);
        w.moving = w.path.length > 0;
        w.animT += dt;
        while (w.animT >= FRAME_MS) {
          w.animT -= FRAME_MS;
          w.phase = ((w.phase + 1) % 3) as 0 | 1 | 2;
        }
        if (!w.moving) w.phase = 0;
      } else {
        w.moving = false;
        w.phase = 0;
      }
    }
  }

  private framesFor(character: string): SceneFrames {
    let f = this.framesCache.get(character);
    if (!f) {
      f = sceneFrameBufs(character);
      this.framesCache.set(character, f);
    }
    return f;
  }

  /** Blit an RGBA scene buffer at (wx, wy) feet-anchor, scaled by camera. */
  private blitFrame(buf: Uint8ClampedArray, wx: number, wy: number, flip: boolean): void {
    const ctx = this.ctx!;
    const stage = this.stageCanvas(SCENE_W, SCENE_H);
    const sctx = stage.getContext('2d')!;
    const img = sctx.createImageData(SCENE_W, SCENE_H);
    img.data.set(buf);
    sctx.putImageData(img, 0, 0);

    const s = this.camera.scale * this.dpr;
    const px = (this.camera.x + wx * this.camera.scale) * this.dpr;
    const py = (this.camera.y + wy * this.camera.scale) * this.dpr - SCENE_H * s;
    ctx.imageSmoothingEnabled = false;
    if (flip) {
      ctx.save();
      ctx.translate(px + (SCENE_W * s) / 2, py);
      ctx.scale(-1, 1);
      ctx.drawImage(stage, -(SCENE_W * s) / 2, 0, SCENE_W * s, SCENE_H * s);
      ctx.restore();
    } else {
      ctx.drawImage(stage, px, py, SCENE_W * s, SCENE_H * s);
    }
  }

  private stageCache: HTMLCanvasElement | null = null;
  private stageCanvas(w: number, h: number): HTMLCanvasElement {
    if (!this.stageCache) this.stageCache = document.createElement('canvas');
    if (this.stageCache.width !== w || this.stageCache.height !== h) {
      this.stageCache.width = w;
      this.stageCache.height = h;
    }
    return this.stageCache;
  }

  private draw(): void {
    const ctx = this.ctx;
    const map = this.map;
    if (!ctx || !map || !this.canvas) return;

    const dpr = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    // App ground behind the map.
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--cth-cream-200').trim() || '#F4E9C7';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    const s = this.camera.scale * dpr;
    const ox = this.camera.x * dpr;
    const oy = this.camera.y * dpr;

    ctx.drawImage(map.bakeBelow, ox, oy, map.pxW * s, map.pxH * s);

    // Characters, painter's order (back-to-front by feet y).
    const sorted = [...this.walkers.values()].sort((a, b) => a.y - b.y);
    for (const w of sorted) this.drawWalker(w);

    ctx.drawImage(map.bakeAbove, ox, oy, map.pxW * s, map.pxH * s);
  }

  private drawWalker(w: Walker): void {
    const ctx = this.ctx!;
    const frames = this.framesFor(w.character);
    const back = w.dir === 'up';
    const arr = back ? frames.back : frames.front;
    const buf = arr[w.moving ? w.phase : 0] ?? arr[0];
    const flip = w.dir === 'left' || w.dir === 'right';

    const s = this.camera.scale * this.dpr;
    const px = this.camera.x + w.x * this.camera.scale;
    const py = this.camera.y + w.y * this.camera.scale;

    // Selection ring.
    if (w.agentId === this.selectedId) {
      ctx.save();
      ctx.strokeStyle = '#4F9FAF';
      ctx.lineWidth = Math.max(2, 2 * s);
      ctx.beginPath();
      ctx.ellipse(px * this.dpr, py * this.dpr, 14 * s, 6 * s, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    this.blitFrame(buf, w.x, w.y, flip);

    // Status dot.
    ctx.fillStyle = STATUS_COLORS[w.status];
    ctx.strokeStyle = '#1A1320';
    ctx.lineWidth = Math.max(1, this.dpr);
    const dx = (px + 11) * this.dpr;
    const dy = (py - SCENE_H * this.camera.scale - 2) * this.dpr;
    const r = Math.max(3, 3.5 * s);
    ctx.beginPath();
    ctx.arc(dx, dy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Thought / blocked bubble.
    if (w.bubble !== 'none') {
      const bw = 22 * s;
      const bh = 14 * s;
      const bx = (px - bw / 2) * this.dpr;
      const by = (py - SCENE_H * this.camera.scale - 16) * this.dpr;
      ctx.fillStyle = '#FFFDF5';
      ctx.strokeStyle = '#1A1320';
      ctx.lineWidth = Math.max(1, this.dpr);
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeRect(bx, by, bw, bh);
      ctx.fillStyle = w.bubble === 'bang' ? '#D96A62' : '#3D2E4A';
      const t = Math.floor(performance.now() / 300) % 3;
      if (w.bubble === 'bang') {
        ctx.font = `${Math.max(9, 10 * s)}px "Press Start 2P", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('!', bx + bw / 2, by + bh / 2 + 1);
      } else {
        for (let i = 0; i < 3; i++) {
          const on = i <= t;
          const r = Math.max(1.5, 2 * s);
          ctx.globalAlpha = on ? 1 : 0.3;
          ctx.beginPath();
          ctx.arc(bx + bw * (0.25 + i * 0.25), by + bh / 2, r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }

    // Nameplate for selected / blocked agents.
    if (w.agentId === this.selectedId || w.status === 'blocked') {
      const label = w.name.toUpperCase();
      ctx.font = `${Math.max(8, 7 * Math.max(1, this.camera.scale))}px "Press Start 2P", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const tw = ctx.measureText(label).width;
      const nx = px * this.dpr;
      const ny = (py - SCENE_H * this.camera.scale - (w.bubble !== 'none' ? 34 : 18)) * this.dpr;
      ctx.fillStyle = '#FFF8E7';
      ctx.strokeStyle = '#1A1320';
      ctx.lineWidth = Math.max(1, this.dpr);
      ctx.fillRect(nx - tw / 2 - 4, ny - 12, tw + 8, 14);
      ctx.strokeRect(nx - tw / 2 - 4, ny - 12, tw + 8, 14);
      ctx.fillStyle = '#1A1320';
      ctx.fillText(label, nx, ny - 1);
    }
  }
}
