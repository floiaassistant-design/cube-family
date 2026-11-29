import * as THREE from "three";
import { bodyArrow, type VisibleArrow } from "../game/siege/arrows";
import { MAX_SIEGE_ZOMBIES, type SiegeZombie } from "../game/siege/session";
import type { Vec3 } from "../player/physics";

const PARTS = [
  { offset: 0.43, length: 0.75, width: 0.043, color: new THREE.Color("#e4ad6c") },
  { offset: 0.053, length: 0.106, width: 0.075, color: new THREE.Color("#e7dac5") },
  { offset: 0.74, length: 0.19, width: 0.14, color: new THREE.Color("#fff0d0") },
] as const;
const FORWARD = new THREE.Vector3(0, 0, 1);

/** Batched world arrows with an occluded 2D projection for the software renderer. */
export class SiegeArrowView {
  private readonly instances: THREE.InstancedMesh | null;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly clear: (from: Vec3, to: Vec3) => boolean;
  private readonly matrix = new THREE.Matrix4();
  private readonly direction = new THREE.Vector3();
  private readonly tip = new THREE.Vector3();
  private readonly tail = new THREE.Vector3();
  private readonly center = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private count = 0;

  constructor(
    parent: HTMLElement,
    camera: THREE.PerspectiveCamera,
    scene: THREE.Scene | null,
    clear: SiegeArrowView["clear"],
  ) {
    this.camera = camera;
    this.clear = clear;
    this.ctx = null;
    this.instances = null;
    if (scene) {
      this.instances = new THREE.InstancedMesh(
        new THREE.BoxGeometry(),
        new THREE.MeshBasicMaterial(),
        (MAX_SIEGE_ZOMBIES * 3 + 6) * PARTS.length,
      );
      this.instances.name = "siege-arrows";
      this.instances.frustumCulled = false;
      this.instances.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.instances.visible = false;
      scene.add(this.instances);
    } else {
      const overlay = document.createElement("canvas");
      overlay.id = "siege-arrows";
      overlay.hidden = true;
      overlay.setAttribute("aria-hidden", "true");
      parent.append(overlay);
      this.ctx = overlay.getContext("2d");
    }
  }

  get visibleArrows(): number {
    return this.instances ? this.count / PARTS.length : this.count;
  }

  render(flying: readonly VisibleArrow[], zombies: readonly SiegeZombie[]): void {
    this.count = 0;
    this.instances?.position.copy(this.camera.position);
    const hasArrows = flying.length > 0 || zombies.some((zombie) => zombie.stuckArrows.length > 0);
    if (this.ctx) {
      const { canvas } = this.ctx;
      canvas.hidden = !hasArrows;
      if (!hasArrows) return;
      if (canvas.width !== canvas.clientWidth) canvas.width = canvas.clientWidth;
      if (canvas.height !== canvas.clientHeight) canvas.height = canvas.clientHeight;
      this.ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    for (const arrow of flying) this.draw(arrow);
    for (const zombie of zombies) {
      for (const arrow of zombie.stuckArrows) this.draw(bodyArrow(zombie, arrow));
    }
    if (!this.instances) return;
    this.instances.count = this.count;
    this.instances.visible = this.count > 0;
    if (this.count === 0) return;
    this.instances.instanceMatrix.needsUpdate = true;
    if (this.instances.instanceColor) this.instances.instanceColor.needsUpdate = true;
  }

  private draw(arrow: VisibleArrow): void {
    this.direction.copy(arrow.direction);
    if (this.instances) {
      this.quaternion.setFromUnitVectors(FORWARD, this.direction);
      for (const { offset, length, width, color } of PARTS) {
        this.center
          .copy(arrow.tip)
          .sub(this.camera.position)
          .addScaledVector(this.direction, -offset);
        this.scale.set(width, width, length);
        this.matrix.compose(this.center, this.quaternion, this.scale);
        this.instances.setMatrixAt(this.count, this.matrix);
        this.instances.setColorAt(this.count++, color);
      }
      return;
    }
    const ctx = this.ctx;
    if (!ctx) return;
    this.tip.copy(arrow.tip);
    this.tail.copy(arrow.tip).addScaledVector(this.direction, -0.82);
    if (!this.clear(this.camera.position, this.tip)) return;
    this.tip.project(this.camera);
    this.tail.project(this.camera);
    if (Math.abs(this.tip.x) > 1.2 || Math.abs(this.tip.y) > 1.2 || Math.abs(this.tip.z) > 1)
      return;
    const x = ((this.tip.x + 1) * ctx.canvas.width) / 2;
    const y = ((1 - this.tip.y) * ctx.canvas.height) / 2;
    const tx = ((this.tail.x + 1) * ctx.canvas.width) / 2;
    const ty = ((1 - this.tail.y) * ctx.canvas.height) / 2;
    ctx.strokeStyle = "#edb97c";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.fillStyle = "#fff0d0";
    ctx.fillRect(tx - 1.5, ty - 1.5, 3, 3);
    this.count++;
  }
}
