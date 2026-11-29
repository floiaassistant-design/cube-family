import type { Vec3 } from "../../player/physics";
import type { SiegeZombie } from "./session";

const DRAW_SECONDS = 0.17;
const RELEASE_SECONDS = 0.23;
const ARROW_SPEED = 32;
const ARROW_RANGE = 34;
const MAX_STUCK_ARROWS = 3;
export const TITAN_HEIGHT = 4.25;
export const TITAN_TARGET_RADIUS = 1.35;

export interface VisibleArrow {
  readonly tip: Vec3;
  readonly direction: Vec3;
}

interface FlyingArrow extends VisibleArrow {
  tip: Vec3;
  readonly damage: number;
  remaining: number;
}

export interface StuckArrow {
  readonly offset: Vec3;
  readonly direction: Vec3;
  readonly facing: number;
}

export type ArrowTerrain = (tip: Vec3, direction: Vec3, range: number) => number | null;

const along = (origin: Vec3, direction: Vec3, range: number): Vec3 => ({
  x: origin.x + direction.x * range,
  y: origin.y + direction.y * range,
  z: origin.z + direction.z * range,
});

function bodyHit(arrow: VisibleArrow, enemy: SiegeZombie): number {
  const boss = enemy.variant === "boss";
  const x = enemy.position.x - arrow.tip.x;
  const y = enemy.position.y + (boss ? TITAN_HEIGHT / 2 : 0.95) - arrow.tip.y;
  const z = enemy.position.z - arrow.tip.z;
  const { direction } = arrow;
  const projection = x * direction.x + y * direction.y + z * direction.z;
  const radius = boss ? TITAN_TARGET_RADIUS : 0.52;
  const span = radius * radius - (x * x + y * y + z * z - projection * projection);
  if (span < 0) return Infinity;
  const half = Math.sqrt(span);
  return projection + half < 0 ? Infinity : Math.max(0, projection - half);
}

export function lodgeArrow(enemy: SiegeZombie, hit: VisibleArrow): void {
  const tip = along(hit.tip, hit.direction, enemy.variant === "boss" ? 0.34 : 0.25);
  const offset = {
    x: tip.x - enemy.position.x,
    y: tip.y - enemy.position.y,
    z: tip.z - enemy.position.z,
  };
  enemy.stuckArrows.push({ offset, direction: hit.direction, facing: enemy.facing });
  if (enemy.stuckArrows.length > MAX_STUCK_ARROWS) enemy.stuckArrows.shift();
}

export function bodyArrow(enemy: SiegeZombie, arrow: StuckArrow): VisibleArrow {
  const turn = enemy.facing - arrow.facing;
  const sin = Math.sin(turn);
  const cos = Math.cos(turn);
  const rotate = ({ x, y, z }: Vec3): Vec3 => ({ x: x * cos + z * sin, y, z: z * cos - x * sin });
  return {
    tip: along(enemy.position, rotate(arrow.offset), 1),
    direction: rotate(arrow.direction),
  };
}

/** A shot first draws the bow, then crosses the world in swept segments. */
export class SiegeArrows {
  readonly flying: FlyingArrow[] = [];
  private pending: FlyingArrow | null = null;
  private drawTime = 0;
  private releaseTime = 0;

  get draw(): number {
    return this.pending ? 1 - this.drawTime / DRAW_SECONDS : 0;
  }

  get release(): number {
    return this.releaseTime / RELEASE_SECONDS;
  }

  queue(origin: Vec3, direction: Vec3, damage: number): boolean {
    const length = Math.hypot(direction.x, direction.y, direction.z);
    if (this.pending || !Number.isFinite(length) || length < 0.1) return false;
    this.pending = {
      tip: { ...origin },
      direction: { x: direction.x / length, y: direction.y / length, z: direction.z / length },
      damage,
      remaining: ARROW_RANGE,
    };
    this.drawTime = DRAW_SECONDS;
    this.releaseTime = 0;
    return true;
  }

  clear(): void {
    this.pending = null;
    this.flying.length = 0;
    this.releaseTime = 0;
    this.drawTime = 0;
  }

  update(
    dt: number,
    enemies: ReadonlyMap<string, SiegeZombie>,
    terrain: ArrowTerrain | undefined,
    onHit: (enemy: SiegeZombie, arrow: VisibleArrow, damage: number) => void,
  ): boolean {
    this.releaseTime = Math.max(0, this.releaseTime - dt);
    // Process existing arrows before releasing a new one at the end of this step.
    for (let index = this.flying.length - 1; index >= 0; index--) {
      const arrow = this.flying[index];
      if (!arrow) continue;
      const range = Math.min(arrow.remaining, dt * ARROW_SPEED);
      const wall = terrain?.(arrow.tip, arrow.direction, range) ?? Infinity;
      let nearest = Math.min(range, wall);
      let target: SiegeZombie | undefined;
      for (const enemy of enemies.values()) {
        const distance = bodyHit(arrow, enemy);
        if (distance <= range && distance < wall && distance <= nearest) {
          nearest = distance;
          target = enemy;
        }
      }
      arrow.tip = along(arrow.tip, arrow.direction, nearest);
      arrow.remaining -= range;
      if (target) onHit(target, arrow, arrow.damage);
      if (target || wall <= range || arrow.remaining <= 0) this.flying.splice(index, 1);
    }
    if (!this.pending) return false;
    this.drawTime -= dt;
    if (this.drawTime > 0) return false;
    this.flying.push(this.pending);
    this.pending = null;
    this.releaseTime = RELEASE_SECONDS;
    return true;
  }
}
