import * as THREE from "three";

const profile = [
  [-0.09, 0.35],
  [0.035, 0.245],
  [0.09, 0.1],
  [0.092, -0.1],
  [0.035, -0.245],
  [-0.09, -0.35],
] as const;
const UP = new THREE.Vector3(0, 1, 0);
const BOX = new THREE.BoxGeometry();

/** An original voxel bow in camera space, with a lightweight canvas fallback. */
export class SiegeBowView {
  private readonly root = new THREE.Group();
  private readonly canvas: HTMLCanvasElement | null;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly wood = new THREE.MeshBasicMaterial({
    color: "#c0894e",
    depthTest: false,
    depthWrite: false,
  });
  private readonly string = this.wood.clone();
  private readonly grip = this.wood.clone();
  private readonly shaft = this.wood.clone();
  private readonly beams: THREE.Mesh[] = [];
  private readonly points = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ] as const;
  private readonly arrowRest = new THREE.Vector3();
  private readonly nockedTip = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();

  constructor(parent: HTMLElement, camera: THREE.PerspectiveCamera, webgl: boolean) {
    this.camera = camera;
    this.root.name = "siege-bow";
    this.root.visible = false;
    this.canvas = webgl ? null : document.createElement("canvas");
    this.ctx = this.canvas?.getContext("2d") ?? null;
    if (this.canvas) {
      this.canvas.id = "siege-bow";
      this.canvas.width = 180;
      this.canvas.height = 220;
      this.canvas.hidden = true;
      this.canvas.setAttribute("aria-hidden", "true");
      parent.append(this.canvas);
      return;
    }
    this.string.color.set("#ece0bf");
    this.grip.color.set("#50342a");
    this.shaft.color.set("#f1bf79");
    for (const material of [
      this.wood,
      this.wood,
      this.grip,
      this.wood,
      this.wood,
      this.string,
      this.string,
      this.shaft,
    ]) {
      const mesh = new THREE.Mesh(BOX, material);
      mesh.renderOrder = 50;
      mesh.frustumCulled = false;
      this.beams.push(mesh);
      this.root.add(mesh);
    }
    camera.add(this.root);
  }

  get visible(): boolean {
    return this.canvas ? !this.canvas.hidden : this.root.visible;
  }

  update(visible: boolean, draw: number, release: number, reinforced: boolean): void {
    this.root.visible = visible && !this.canvas;
    if (this.canvas?.hidden === visible) this.canvas.hidden = !visible;
    if (!visible) return;
    for (const [index, [x, y]] of profile.entries()) {
      this.points[index]?.set(
        x - draw * Math.abs(y) * 0.22,
        y * (1 - draw * 0.12),
        -Math.abs(y) * 0.1,
      );
    }
    this.arrowRest.set(-0.09 - draw * 0.2 + release * 0.031, -0.01, draw * 0.17);
    this.nockedTip.set(0.16 - draw * 0.07, 0.025, -0.14);
    if (this.ctx) {
      this.drawCanvas(this.ctx, draw, release, reinforced);
      return;
    }
    this.wood.color.set(reinforced ? "#e79c4c" : "#c0894e");
    const offset = Math.min(1, this.camera.aspect / 0.9);
    this.root.position.set(
      (0.32 + draw * 0.025) * offset,
      -0.21 - release * 0.03,
      -0.84 + release * 0.045,
    );
    this.root.rotation.set(0.1 + release * 0.11, -0.38, -0.18 - release * 0.045);
    for (let index = 0; index < this.points.length - 1; index++) {
      const start = this.points[index];
      const end = this.points[index + 1];
      if (start && end) this.beam(index, start, end, index === 2 ? 0.074 : 0.055);
    }
    this.beam(5, this.points[0], this.arrowRest, 0.011);
    this.beam(6, this.arrowRest, this.points[5], 0.011);
    const arrow = this.beams[7];
    if (arrow) arrow.visible = draw > 0;
    if (draw > 0) this.beam(7, this.arrowRest, this.nockedTip, 0.024);
  }

  private beam(index: number, start: THREE.Vector3, end: THREE.Vector3, width: number): void {
    const mesh = this.beams[index];
    if (!mesh) return;
    mesh.position.copy(start).lerp(end, 0.5);
    this.direction.subVectors(end, start);
    mesh.scale.set(width, this.direction.length(), width);
    mesh.quaternion.setFromUnitVectors(UP, this.direction.normalize());
  }

  private drawCanvas(
    ctx: CanvasRenderingContext2D,
    draw: number,
    release: number,
    reinforced: boolean,
  ): void {
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.save();
    ctx.translate(91 + draw * 6, 111 + release * 9);
    ctx.rotate(0.2 + release * 0.07);
    const line = (points: readonly THREE.Vector3[], color: string, thickness: number): void => {
      ctx.beginPath();
      points.forEach((point, index) => {
        const x = point.x * 230;
        const y = -point.y * 230;
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = thickness;
      ctx.stroke();
    };
    line([this.points[0], this.arrowRest, this.points[5]], "#ece0bf", 2.5);
    line(this.points, "#50342a", 17);
    line(this.points, reinforced ? "#e79c4c" : "#c0894e", 11);
    line(this.points.slice(2, 4), "#49352d", 16);
    if (draw > 0) line([this.arrowRest, this.nockedTip], "#f1bf79", 4);
    ctx.restore();
  }
}
