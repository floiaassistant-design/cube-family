import type { Vec3 } from "../../player/physics";
import type { ArrowTerrain } from "./arrows";
import type { SiegeZombie } from "./session";

export const MAX_DEFENDER_HEALTH = 20;
export const DEFENDER_HIT_INTERVAL = 1.1;
export const ARROW_FLINCH_SECONDS = 0.24;

export interface SiegeArena {
  readonly defender: Vec3;
  readonly clear: (from: Vec3, to: Vec3) => boolean;
  readonly stand: (x: number, z: number, height: number) => number | null;
  readonly wallDistance: ArrowTerrain;
  readonly arrowSound?: (event: "release" | "hit") => void;
}

/** A few zombies leave the column to chase. Any zombie can hit at close range. */
export function engageDefender(
  enemy: SiegeZombie,
  arena: SiegeArena,
  step: number,
  speed: number,
): number | null {
  const { position } = enemy;
  const { defender } = arena;
  const dx = defender.x - position.x;
  const dz = defender.z - position.z;
  const distance = Math.hypot(dx, dz);
  const boss = enemy.variant === "boss";
  const reach = boss ? 2.25 : 1.45;
  if (distance > (enemy.hunts ? 5.5 : reach) || Math.abs(defender.y - position.y) > 1.25)
    return null;
  if (!arena.clear({ ...position, y: position.y + 0.95 }, { ...defender, y: defender.y + 0.95 }))
    return null;
  if (distance > 0.04) enemy.facing = Math.atan2(dx, dz);
  if (distance <= reach) {
    enemy.moving = false;
    enemy.attacking = true;
    if (enemy.attackClock > 0) return 0;
    enemy.attackClock = boss ? 1.55 : 1.25;
    return boss ? 4 : 2;
  }
  const travel = Math.min(distance - reach, speed * step * 1.2);
  const x = position.x + (dx / distance) * travel;
  const z = position.z + (dz / distance) * travel;
  const y = arena.stand(x, z, position.y);
  if (y === null) return null;
  enemy.position = { x, y, z };
  enemy.moving = true;
  enemy.attacking = false;
  return 0;
}

/** Recoil is clipped at walls and ledges; the visual flinch still plays. */
export function recoilFromArrow(enemy: SiegeZombie, direction: Vec3, arena?: SiegeArena): void {
  enemy.flinch = ARROW_FLINCH_SECONDS;
  enemy.attacking = false;
  enemy.moving = false;
  const horizontal = Math.hypot(direction.x, direction.z);
  if (!arena || horizontal < 0.01) return;
  const scale = (enemy.variant === "boss" ? 0.16 : 0.42) / horizontal;
  const { position } = enemy;
  const x = position.x + direction.x * scale;
  const z = position.z + direction.z * scale;
  const y = arena.stand(x, z, position.y);
  if (y === null || Math.abs(position.y - y) > 0.6) return;
  enemy.position = { x, y, z };
}
