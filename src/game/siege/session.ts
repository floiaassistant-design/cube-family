import type { Vec3 } from "../../player/physics";
import { lodgeArrow, SiegeArrows, type StuckArrow, type VisibleArrow } from "./arrows";
import {
  DEFENDER_HIT_INTERVAL,
  engageDefender,
  MAX_DEFENDER_HEALTH,
  recoilFromArrow,
  type SiegeArena,
} from "./defender-combat";
import { SiegeArmory, type ArmoryPurchase, type ArmoryState } from "./armory";
import type { FortressLocation, SiegeRoute } from "./fortress";
import {
  assaultFormation,
  INNER_GATE_MAX_HEALTH,
  MAX_SIEGE_ZOMBIES,
  OUTER_GATE_MAX_HEALTH,
  SIEGE_FRONT,
  southAssaultPath,
  type GateHealth,
  type SiegeGateId,
  type SiegeWaypoint,
} from "./assault";
import { RAVINE_APPROACH_Z, RAVINE_GATES, ravineGroundOffset } from "./ravine-layout";

export { MAX_SIEGE_ZOMBIES } from "./assault";
export type SiegePhase = "idle" | "preparation" | "wave" | "intermission" | "victory" | "defeat";
export type ZombieVariant = "normal" | "runner" | "armored" | "boss";
export { TITAN_HEIGHT, TITAN_TARGET_RADIUS } from "./arrows";
export const SIEGE_PREPARATION_SECONDS = 20;
export const SIEGE_INTERMISSION_SECONDS = 25;
export const RAVINE_RETREAT_SECONDS = 9;

export function isSiegeShopPhase(phase: SiegePhase): boolean {
  return phase === "preparation" || phase === "intermission";
}

export interface SiegeZombie {
  readonly kind: "siege-zombie";
  readonly id: string;
  position: Vec3;
  health: number;
  readonly maxHealth: number;
  readonly variant: ZombieVariant;
  moving: boolean;
  attacking?: boolean;
  facing: number;
  flinch: number;
  readonly hunts: boolean;
  readonly stuckArrows: StuckArrow[];
  route: SiegeRoute;
  readonly lane: number;
  readonly spread: number;
  readonly row: number;
  waypoint: number;
  attackClock: number;
}

export interface SiegeOptions {
  readonly waves: number;
  readonly difficulty: "easy" | "normal" | "hard";
}

export interface SiegeReport {
  readonly phase: SiegePhase;
  readonly wave: number;
  readonly totalWaves: number;
  readonly crystal: number;
  readonly maxCrystal: number;
  readonly defenderHealth: number;
  readonly maxDefenderHealth: number;
  readonly defeatReason: "crystal" | "defender" | null;
  readonly kills: number;
  readonly repairCredits: number;
  readonly pending: number;
  readonly arrows: number;
  readonly timer: number;
  readonly retreatSeconds: number;
  readonly armory: ArmoryState;
  readonly front: typeof SIEGE_FRONT;
  readonly outerGate: GateHealth;
  readonly innerGate: GateHealth;
  readonly keepGate?: GateHealth;
  readonly maxActiveZombies: number;
}

export class SiegeController {
  private readonly site: FortressLocation;
  private readonly sampler: (x: number, z: number) => number;
  private readonly enemies = new Map<
    string,
    SiegeZombie & { readonly path: readonly SiegeWaypoint[] }
  >();
  private readonly armory = new SiegeArmory();
  private readonly projectiles = new SiegeArrows();
  private readonly maxActiveZombies: number;
  private readonly gateHealth: Record<SiegeGateId, number> = {
    outer: OUTER_GATE_MAX_HEALTH,
    inner: INNER_GATE_MAX_HEALTH,
    keep: RAVINE_GATES.keep.maxHealth,
  };
  private phase: SiegePhase = "idle";
  private wave = 0;
  private clock = 0;
  private budget = 0;
  private spawned = 0;
  private nextSpawn = 0;
  private crystal = 600;
  private defenderHealth = MAX_DEFENDER_HEALTH;
  private defenderRecovery = 0;
  private defeatReason: SiegeReport["defeatReason"] = null;
  private kills = 0;
  private repairCredits = 0;
  private retreatTime = 0;
  private arrows = 32;
  private lastMelee = -1;
  private lastArrow = -1;
  private currentDifficulty: SiegeOptions["difficulty"] = "normal";
  private totalWaves = 10;
  private sequence = 0;

  constructor(
    site: FortressLocation,
    sampleGround: (x: number, z: number) => number,
    maxActiveZombies = MAX_SIEGE_ZOMBIES,
  ) {
    this.site = site;
    this.sampler = sampleGround;
    this.maxActiveZombies = Number.isFinite(maxActiveZombies)
      ? Math.max(12, Math.min(MAX_SIEGE_ZOMBIES, Math.floor(maxActiveZombies)))
      : 24;
  }

  get active(): boolean {
    return this.phase === "preparation" || this.phase === "wave" || this.phase === "intermission";
  }

  get zombies(): readonly SiegeZombie[] {
    return [...this.enemies.values()];
  }

  get flyingArrows(): readonly VisibleArrow[] {
    return this.projectiles.flying;
  }

  get bowPose(): { readonly draw: number; readonly release: number } {
    return { draw: this.projectiles.draw, release: this.projectiles.release };
  }

  get report(): SiegeReport {
    return {
      phase: this.phase,
      wave: this.wave,
      totalWaves: this.totalWaves,
      crystal: this.crystal,
      maxCrystal: 600,
      defenderHealth: this.defenderHealth,
      maxDefenderHealth: MAX_DEFENDER_HEALTH,
      defeatReason: this.defeatReason,
      kills: this.kills,
      repairCredits: this.repairCredits,
      pending: Math.max(0, this.budget - this.spawned) + this.enemies.size,
      arrows: this.arrows,
      timer: Math.ceil(this.clock),
      retreatSeconds: Math.ceil(this.retreatTime),
      armory: this.armory.state,
      front: SIEGE_FRONT,
      outerGate: { health: this.gateHealth.outer, maxHealth: OUTER_GATE_MAX_HEALTH },
      innerGate: { health: this.gateHealth.inner, maxHealth: INNER_GATE_MAX_HEALTH },
      ...(this.site.layout === "ravine"
        ? { keepGate: { health: this.gateHealth.keep, maxHealth: RAVINE_GATES.keep.maxHealth } }
        : {}),
      maxActiveZombies: this.maxActiveZombies,
    };
  }

  start(options: SiegeOptions = { waves: 10, difficulty: "normal" }): void {
    if (![5, 10, 20].includes(options.waves)) throw new Error("Invalid number of waves");
    if (!["easy", "normal", "hard"].includes(options.difficulty))
      throw new Error("Invalid difficulty");
    this.phase = "preparation";
    this.totalWaves = options.waves;
    this.currentDifficulty = options.difficulty;
    this.wave = 0;
    this.clock = SIEGE_PREPARATION_SECONDS;
    this.spawned = 0;
    this.budget = 0;
    this.crystal = 600;
    this.defenderHealth = MAX_DEFENDER_HEALTH;
    this.defenderRecovery = 0;
    this.defeatReason = null;
    this.kills = 0;
    this.repairCredits = 0;
    this.retreatTime = 0;
    this.arrows = 32;
    this.armory.reset();
    this.gateHealth.outer = OUTER_GATE_MAX_HEALTH;
    this.gateHealth.inner = INNER_GATE_MAX_HEALTH;
    this.gateHealth.keep = RAVINE_GATES.keep.maxHealth;
    this.lastArrow = -1;
    this.lastMelee = -1;
    this.sequence = 0;
    this.enemies.clear();
    this.projectiles.clear();
  }

  stop(): void {
    this.phase = "idle";
    this.enemies.clear();
    this.projectiles.clear();
    this.clock = 0;
    this.retreatTime = 0;
    this.armory.reset();
  }

  /** A purchase is local to this run and only allowed before/between waves. */
  buy(item: ArmoryPurchase): boolean {
    if (!isSiegeShopPhase(this.phase)) return false;
    const result = this.armory.buy(item, this.arrows);
    if (!result.success) return false;
    this.arrows = result.arrows;
    return true;
  }

  private beginWave(): void {
    this.phase = "wave";
    this.wave++;
    const factor =
      this.currentDifficulty === "easy" ? 0.72 : this.currentDifficulty === "hard" ? 1.35 : 1;
    // Large, gradually escalating hordes; a bounded active pool protects
    // mobile devices while the rest of the attackers queue their turn.
    this.budget = Math.ceil((16 + this.wave * 12) * factor);
    this.spawned = 0;
    this.nextSpawn = 0;
    this.clock = 0;
    this.arrows = Math.min(128, this.arrows + 24);
  }

  private spawn(): void {
    const route: SiegeRoute = SIEGE_FRONT;
    const formation = assaultFormation(this.sequence);
    const variant: ZombieVariant =
      (this.wave === 5 || this.wave === this.totalWaves) && this.spawned === this.budget - 1
        ? "boss"
        : this.wave >= 6 && this.spawned % 4 === 0
          ? "armored"
          : this.wave >= 3 && this.spawned % 3 === 0
            ? "runner"
            : "normal";
    const path = southAssaultPath(this.site, formation.lane, formation.spread, formation.row);
    const firstPoint = path[0];
    if (!firstPoint) return;
    const { x, z } = firstPoint;
    const maxHealth =
      variant === "boss" ? 35 : variant === "armored" ? 12 : variant === "runner" ? 5 : 8;
    const id = `siege:${this.sequence.toString()}`;
    this.enemies.set(id, {
      id,
      kind: "siege-zombie",
      health: maxHealth,
      maxHealth,
      variant,
      position: { x, y: this.sampler(x, z) + 1, z },
      moving: false,
      facing: 0,
      flinch: 0,
      hunts: this.sequence % 3 === 0 || variant === "runner",
      stuckArrows: [],
      route,
      ...formation,
      path,
      waypoint: 1,
      attackClock: 0,
    });
    this.sequence++;
    this.spawned++;
  }

  /** Non-blocking fixed-budget enemies, no edits to the permanent voxel world. */
  update(dt: number, arena?: SiegeArena): void {
    if (!this.active) return;
    const step = Math.max(0, Math.min(dt, 0.1));
    if (isSiegeShopPhase(this.phase)) {
      this.clock -= step;
      if (this.clock <= 0) this.beginWave();
      return;
    }
    const released = this.projectiles.update(
      step,
      this.enemies,
      arena?.wallDistance,
      (enemy, shot, damage) => {
        this.damage(enemy, damage);
        if (enemy.health > 0) {
          lodgeArrow(enemy, shot);
          recoilFromArrow(enemy, shot.direction, arena);
        }
        arena?.arrowSound?.("hit");
      },
    );
    if (released) arena?.arrowSound?.("release");
    this.defenderRecovery = Math.max(0, this.defenderRecovery - step);
    for (const enemy of this.enemies.values()) enemy.flinch = Math.max(0, enemy.flinch - step);
    if (this.retreatTime > 0) {
      this.retreatTime = Math.max(0, this.retreatTime - step);
      return;
    }
    this.clock += step;
    this.nextSpawn -= step;
    if (
      this.spawned < this.budget &&
      this.enemies.size < this.maxActiveZombies &&
      this.nextSpawn <= 0
    ) {
      this.spawn();
      this.nextSpawn = 0.2;
    }
    for (const enemy of this.enemies.values()) {
      if (enemy.flinch > 0) continue;
      const pace = enemy.variant === "runner" ? 2.2 : enemy.variant === "boss" ? 0.85 : 1.35;
      enemy.attackClock = Math.max(0, enemy.attackClock - step);
      const contact = arena ? engageDefender(enemy, arena, step, pace) : null;
      if (contact !== null) {
        if (contact > 0 && this.defenderRecovery === 0) {
          this.defenderHealth = Math.max(0, this.defenderHealth - contact);
          this.defenderRecovery = DEFENDER_HIT_INTERVAL;
          if (this.defenderHealth === 0) break;
        }
        continue;
      }
      const target = enemy.path[enemy.waypoint];
      if (!target) {
        enemy.moving = false;
        enemy.attacking = true;
        if (enemy.attackClock <= 0) {
          enemy.attackClock = 1.3;
          this.crystal = Math.max(0, this.crystal - (enemy.variant === "boss" ? 22 : 9));
        }
        continue;
      }
      const gate = target.gate;
      if (gate && this.gateHealth[gate] > 0) {
        enemy.moving = false;
        enemy.attacking = true;
        if (enemy.attackClock <= 0) {
          const force = enemy.variant === "boss" ? 20 : enemy.variant === "armored" ? 8 : 6;
          this.gateHealth[gate] = Math.max(0, this.gateHealth[gate] - force);
          enemy.attackClock = 1.05;
          if (this.site.layout === "ravine" && this.gateHealth[gate] === 0) {
            this.retreatTime = RAVINE_RETREAT_SECONDS;
            for (const resting of this.enemies.values()) {
              resting.moving = false;
              resting.attacking = false;
            }
            break;
          }
        }
        continue;
      }
      const dx = target.x - enemy.position.x;
      const dz = target.z - enemy.position.z;
      const distance = Math.hypot(dx, dz);
      const speed = pace * step;
      if (distance > 0.01) enemy.facing = Math.atan2(dx, dz);
      if (distance <= speed + 0.05) {
        enemy.position = {
          x: target.x,
          z: target.z,
          y: this.ground(target.x, target.z),
        };
        enemy.waypoint++;
      } else {
        const x = enemy.position.x + (dx / distance) * speed;
        const z = enemy.position.z + (dz / distance) * speed;
        enemy.position = { x, z, y: this.ground(x, z) };
      }
      enemy.moving = true;
      enemy.attacking = false;
    }
    if (this.crystal <= 0 || this.defenderHealth <= 0) {
      this.phase = "defeat";
      this.defeatReason = this.defenderHealth <= 0 ? "defender" : "crystal";
      this.enemies.clear();
      this.projectiles.clear();
    } else if (this.spawned >= this.budget && this.enemies.size === 0) {
      this.armory.awardWave();
      this.projectiles.clear();
      if (this.wave >= this.totalWaves) this.phase = "victory";
      else {
        this.phase = "intermission";
        this.clock = SIEGE_INTERMISSION_SECONDS;
        this.defenderHealth = Math.min(MAX_DEFENDER_HEALTH, this.defenderHealth + 4);
      }
    }
  }

  private ground(x: number, z: number): number {
    if (this.site.layout === "ravine") {
      const localZ = Math.floor(z - this.site.z);
      return localZ >= RAVINE_APPROACH_Z
        ? this.site.y + ravineGroundOffset(localZ) + 1
        : this.sampler(x, z) + 1;
    }
    // Courtyard and approach roads belong to the fortress's level.
    if (
      x >= this.site.x - 9 &&
      x <= this.site.x + 104 &&
      z >= this.site.z - 9 &&
      z <= this.site.z + 104
    )
      return this.site.y + 1;
    return this.sampler(x, z) + 1;
  }

  /** Player sword — existing interaction's close-range raycast selects the enemy. */
  melee(enemy: SiegeZombie, damage: number, now: number): boolean {
    if (this.phase !== "wave" || now - this.lastMelee < 0.45 || !this.enemies.has(enemy.id))
      return false;
    this.lastMelee = now;
    this.damage(enemy, Math.max(1, Math.min(16, Math.max(damage, this.armory.state.swordDamage))));
    return true;
  }

  /** Spend the ammunition once, when the bow begins drawing. */
  shoot(origin: Vec3, direction: Vec3, now: number): boolean {
    if (
      this.phase !== "wave" ||
      now - this.lastArrow < this.armory.state.bowCooldown ||
      this.arrows <= 0 ||
      !this.projectiles.queue(origin, direction, this.armory.state.bowDamage)
    )
      return false;
    this.lastArrow = now;
    this.arrows--;
    return true;
  }

  /** A simple shared-resource repair between waves. */
  repair(): boolean {
    if (this.phase !== "intermission" || this.repairCredits < 5 || this.crystal >= 600)
      return false;
    this.repairCredits -= 5;
    this.crystal = Math.min(600, this.crystal + 90);
    return true;
  }

  private damage(enemy: SiegeZombie, amount: number): void {
    enemy.health -= amount;
    if (enemy.health > 0) return;
    this.enemies.delete(enemy.id);
    this.kills++;
    this.repairCredits++;
    this.armory.awardKill(enemy.variant);
  }
}
