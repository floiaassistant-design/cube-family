import { CHUNK_HEIGHT } from "../../world/coords";
import type { KeyValueStorage } from "../../world/edit-store";
import { readSave } from "../../world/save-storage";
import { SEA_LEVEL, type ColumnProfile } from "../../world/terrain";
import { FORTRESS_CLEARANCE, FORTRESS_SIZE, type FortressLocation } from "./fortress";

/** Metadata lives outside player saves: old worlds keep exactly the same save format. */
export class FortressStore {
  private readonly key: string;
  private readonly storage: KeyValueStorage | null;

  constructor(storage: KeyValueStorage | null, seed: number) {
    this.storage = storage;
    this.key = FortressStore.storageKey(seed);
  }

  static storageKey(seed: number): string {
    return `voxel-world:fortress:v1:${seed.toString()}`;
  }

  read(): FortressLocation | null {
    return readSave(this.storage, this.key, (data) => {
      if (!data || typeof data !== "object" || Array.isArray(data)) return null;
      const location = data as Record<string, unknown>;
      if (
        typeof location.x !== "number" ||
        typeof location.z !== "number" ||
        typeof location.y !== "number" ||
        !Number.isInteger(location.x) ||
        !Number.isInteger(location.z) ||
        !Number.isInteger(location.y)
      )
        return null;
      const { x, z, y } = location as unknown as FortressLocation;
      if (
        y < 18 ||
        y + FORTRESS_CLEARANCE >= CHUNK_HEIGHT ||
        Math.abs(x) > 1e7 ||
        Math.abs(z) > 1e7
      )
        return null;
      if (location.layout === "ravine") return { x, z, y, layout: "ravine" };
      return location.layout === undefined ? { x, z, y } : null;
    });
  }

  write(site: FortressLocation): void {
    try {
      this.storage?.setItem(this.key, JSON.stringify(site));
    } catch {
      // The structure can still be explored in this session if storage is blocked.
    }
  }

  clear(): void {
    try {
      this.storage?.setItem(this.key, "");
    } catch {
      // Private browsing.
    }
  }
}

export type TerrainSampler = (x: number, z: number) => Pick<ColumnProfile, "terrainHeight">;

/** Find a defensible site without overwriting player creations. Prefer dry
 * ground, but a raised fort with supported piers can span shallow rivers. */
export function findFortressSite(
  playerX: number,
  playerZ: number,
  sample: TerrainSampler,
  hasEdits: (minX: number, maxX: number, minZ: number, maxZ: number) => boolean,
): FortressLocation | null {
  if (!Number.isFinite(playerX) || !Number.isFinite(playerZ)) return null;
  const px = Math.floor(playerX);
  const pz = Math.floor(playerZ);
  const candidates: [number, number][] = [
    [128, -48],
    [128, 96],
    [-224, -48],
    [-224, 96],
    [-48, 128],
    [96, 128],
    [-48, -224],
    [96, -224],
    [224, 0],
    [-320, 0],
    [0, 224],
    [0, -320],
    [512, 0],
    [-608, 0],
    [0, 512],
    [0, -608],
    [512, 512],
    [-608, -608],
    [512, -608],
    [-608, 512],
  ];
  // Large worlds may spawn among rivers, coastlines or mountains.
  // Search progressively farther around the player instead of failing
  // because the first handful of sites are unsuitable.
  for (const radius of [384, 512, 768, 1024, 1536, 2048]) {
    const half = radius / 2;
    candidates.push(
      [radius, 0],
      [-radius, 0],
      [0, radius],
      [0, -radius],
      [radius, radius],
      [-radius, radius],
      [radius, -radius],
      [-radius, -radius],
      [radius, half],
      [-radius, half],
      [half, radius],
      [half, -radius],
    );
  }
  let fallback: { site: FortressLocation; score: number } | null = null;
  for (const [dx, dz] of candidates) {
    const x = px + dx;
    const z = pz + dz;
    if (hasEdits(x - 12, x + FORTRESS_SIZE + 11, z - 12, z + FORTRESS_SIZE + 11)) continue;
    let low = Infinity;
    let high = -Infinity;
    // Sample the full footprint, not just the center, so tall cliffs and
    // submerged columns aren't mistaken for an even construction site.
    for (let sx = 0; sx <= FORTRESS_SIZE; sx += 8) {
      for (let sz = 0; sz <= FORTRESS_SIZE; sz += 8) {
        const elevation = sample(x + sx, z + sz).terrainHeight;
        low = Math.min(low, elevation);
        high = Math.max(high, elevation);
      }
    }
    const relief = high - low;
    // A plateau above sea level can bridge a shallow river or pond.
    // Requiring every one of 169 sampled columns to be dry made coastal
    // worlds practically impossible to build in.
    const y = high + 2;
    if (high <= SEA_LEVEL + 4 || relief > 20 || y + FORTRESS_CLEARANCE >= CHUNK_HEIGHT) continue;
    const site = { x, z, y };
    const dry = low > SEA_LEVEL + 2;
    if (dry && relief <= 7) return site;
    const score = relief + (dry ? 0 : 8);
    // Prefer naturally gentle dry ground; a supported crossing is the
    // fallback when the world is cut by rivers or ocean inlets.
    if (!fallback || score < fallback.score) fallback = { site, score };
  }
  return fallback?.site ?? null;
}
