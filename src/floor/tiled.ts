/* Tiled map loading + layer baking for the office floor.
 *
 * The map (office.tmj) references two external .tsx tileset descriptors that
 * are not shipped in the source repo; their metadata (firstgid, columns, tile
 * count) is the same data the desktop app's themeRegistry patches in at load
 * time, so we do the same here — the PNGs themselves are vendored. */

import officeMapRaw from '@/assets/maps/office.tmj?raw';
import officeTilesetUrl from '@/assets/tilesets/office-tileset.png?url';
import a5Url from '@/assets/tilesets/a5-office-floors-walls.png?url';
import interiorsUrl from '@/assets/tilesets/interiors.png?url';

export interface TiledObject {
  name: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
}

export interface TiledLayer {
  name: string;
  type: 'tilelayer' | 'objectgroup';
  data?: number[];
  objects?: TiledObject[];
}

export interface TiledTilesetRef {
  firstgid: number;
  source?: string;
  image?: string;
  columns?: number;
  tilewidth?: number;
  tileheight?: number;
  tilecount?: number;
}

export interface TiledMap {
  width: number;
  height: number;
  tilewidth: number;
  tileheight: number;
  layers: TiledLayer[];
  tilesets: TiledTilesetRef[];
}

export interface Point { x: number; y: number }
export interface ZoneRect { x: number; y: number; width: number; height: number }

const FLIPPED_H_FLAG = 0x80000000;
const FLIPPED_V_FLAG = 0x40000000;
const FLIPPED_D_FLAG = 0x20000000;
export const TILE_ID_MASK = 0x1fffffff;

const TILE_LAYERS_BELOW = ['floor', 'walls', 'furniture-below'] as const;
const TILE_LAYERS_ABOVE = ['furniture-above'] as const;

const WALKABLE_SPAWN_PREFIXES = ['desk-', 'pc-', 'warroom-', 'entrance'];

export interface OfficeMap {
  data: TiledMap;
  width: number;
  height: number;
  tileSize: number;
  walkable: boolean[][];
  spawns: Map<string, Point>;
  zones: Map<string, ZoneRect>;
  bakeBelow: HTMLCanvasElement;
  bakeAbove: HTMLCanvasElement;
  pxW: number;
  pxH: number;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`failed to load ${src}`));
    img.src = src;
  });
}

function parseMap(): TiledMap {
  const map = JSON.parse(officeMapRaw) as TiledMap;
  // Patch the two external tilesets with the metadata the .tsx files would
  // have carried (same values as the desktop themeRegistry).
  if (map.tilesets[1]) {
    Object.assign(map.tilesets[1], {
      firstgid: 513, image: 'a5', imagewidth: 256, imageheight: 512,
      tilewidth: 16, tileheight: 16, columns: 16, tilecount: 512
    });
  }
  if (map.tilesets[2]) {
    Object.assign(map.tilesets[2], {
      firstgid: 1025, image: 'interiors', imagewidth: 256, imageheight: 1424,
      tilewidth: 16, tileheight: 16, columns: 16, tilecount: 1424
    });
  }
  return map;
}

function drawTile(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  tileset: TiledTilesetRef,
  gid: number,
  dx: number,
  dy: number,
  tw: number,
  th: number
) {
  const tileId = gid & TILE_ID_MASK;
  if (tileId === 0) return;
  const cols = tileset.columns ?? 16;
  const local = tileId - tileset.firstgid;
  if (local < 0) return;
  const sx = (local % cols) * tw;
  const sy = Math.floor(local / cols) * th;

  const h = (gid & FLIPPED_H_FLAG) !== 0;
  const v = (gid & FLIPPED_V_FLAG) !== 0;
  const d = (gid & FLIPPED_D_FLAG) !== 0;

  if (!h && !v && !d) {
    ctx.drawImage(img, sx, sy, tw, th, dx, dy, tw, th);
    return;
  }

  ctx.save();
  ctx.translate(dx + tw / 2, dy + th / 2);
  if (d) {
    // Diagonal = transpose the tile, then apply the H/V flips.
    ctx.rotate(Math.PI / 2);
    ctx.scale(1, -1);
  }
  if (h) ctx.scale(-1, 1);
  if (v) ctx.scale(1, -1);
  ctx.drawImage(img, sx, sy, tw, th, -tw / 2, -th / 2, tw, th);
  ctx.restore();
}

function bakeLayers(
  map: TiledMap,
  imgs: HTMLImageElement[],
  names: readonly string[]
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = map.width * map.tilewidth;
  canvas.height = map.height * map.tileheight;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;

  for (const name of names) {
    const layer = map.layers.find((l) => l.name === name && l.type === 'tilelayer');
    if (!layer?.data) continue;
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        const raw = layer.data[y * map.width + x];
        if (!raw) continue;
        const tileId = raw & TILE_ID_MASK;
        if (tileId === 0) continue;
        // Resolve tileset: last firstgid <= gid.
        let tsIndex = 0;
        for (let i = map.tilesets.length - 1; i >= 0; i--) {
          if (tileId >= map.tilesets[i].firstgid) { tsIndex = i; break; }
        }
        const ts = map.tilesets[tsIndex];
        const img = imgs[tsIndex];
        if (!img) continue;
        drawTile(ctx, img, ts, raw, x * map.tilewidth, y * map.tileheight, map.tilewidth, map.tileheight);
      }
    }
  }
  return canvas;
}

let cached: OfficeMap | null = null;

export async function loadOffice(): Promise<OfficeMap> {
  if (cached) return cached;

  const data = parseMap();
  const imgs = await Promise.all([
    loadImage(officeTilesetUrl),
    loadImage(a5Url),
    loadImage(interiorsUrl)
  ]);

  const walkable: boolean[][] = Array.from({ length: data.height }, () =>
    Array<boolean>(data.width).fill(true)
  );
  const collision = data.layers.find((l) => l.name === 'collision' && l.type === 'tilelayer');
  if (collision?.data) {
    for (let y = 0; y < data.height; y++) {
      for (let x = 0; x < data.width; x++) {
        const raw = collision.data[y * data.width + x] ?? 0;
        if ((raw & TILE_ID_MASK) !== 0) walkable[y][x] = false;
      }
    }
  }

  const spawns = new Map<string, Point>();
  const spawnLayer = data.layers.find((l) => l.name === 'spawn-points' && l.type === 'objectgroup');
  for (const obj of spawnLayer?.objects ?? []) {
    spawns.set(obj.name, {
      x: Math.floor(obj.x / data.tilewidth),
      y: Math.floor(obj.y / data.tileheight)
    });
  }
  // Seats are furniture — force them walkable so agents can path onto them.
  for (const [name, p] of spawns) {
    if (WALKABLE_SPAWN_PREFIXES.some((pre) => name.startsWith(pre)) && p.y >= 0 && p.y < data.height && p.x >= 0 && p.x < data.width) {
      walkable[p.y][p.x] = true;
    }
  }

  const zones = new Map<string, ZoneRect>();
  const zoneLayer = data.layers.find((l) => l.name === 'zones' && l.type === 'objectgroup');
  for (const obj of zoneLayer?.objects ?? []) {
    zones.set(obj.name, {
      x: Math.floor(obj.x / data.tilewidth),
      y: Math.floor(obj.y / data.tileheight),
      width: Math.floor((obj.width ?? 0) / data.tilewidth),
      height: Math.floor((obj.height ?? 0) / data.tileheight)
    });
  }

  const bakeBelow = bakeLayers(data, imgs, TILE_LAYERS_BELOW);
  const bakeAbove = bakeLayers(data, imgs, TILE_LAYERS_ABOVE);

  cached = {
    data,
    width: data.width,
    height: data.height,
    tileSize: data.tilewidth,
    walkable,
    spawns,
    zones,
    bakeBelow,
    bakeAbove,
    pxW: data.width * data.tilewidth,
    pxH: data.height * data.tileheight
  };
  return cached;
}

/** Desk seat list in claim order — seat 0 is Michael (desk-ceo). */
export const PRIMARY_SEATS = [
  'desk-ceo',
  'pc-1', 'pc-2', 'pc-3', 'pc-4', 'pc-5', 'pc-6',
  'desk-chief-architect', 'desk-product-manager', 'desk-team-lead',
  'desk-backend-engineer', 'desk-ui-ux-expert', 'desk-data-engineer',
  'desk-project-manager', 'desk-market-researcher', 'desk-agent-organizer'
];

/** Where each station lives on the map (tiles). Resolved through
 *  nearestWalkable at path time so a blocked tile never dead-ends a walk. */
export const STATION_TILES: Record<string, Point> = {
  shelf: { x: 30, y: 20 },      // café shelf errand
  terminal: { x: 19, y: 13 },   // the pc row
  web: { x: 10, y: 3 },         // the public window
  board: { x: 6, y: 11 },       // the task boards on the wall
  cafe: { x: 27, y: 14 },       // café table seat
  desk: { x: 4, y: 4 }          // replaced by the agent's seat at runtime
};

export function nearestWalkable(map: OfficeMap, tx: number, ty: number): Point {
  const inBounds = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < map.width && y < map.height;
  if (inBounds(tx, ty) && map.walkable[ty][tx]) return { x: tx, y: ty };
  for (let r = 1; r < 12; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
        const x = tx + dx, y = ty + dy;
        if (inBounds(x, y) && map.walkable[y][x]) return { x, y };
      }
    }
  }
  return { x: tx, y: ty };
}
