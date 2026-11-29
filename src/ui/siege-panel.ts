import { isSiegeShopPhase, type SiegeReport } from "../game/siege/session";
import type { ArmoryPurchase } from "../game/siege/armory";
import { SiegeArmoryPanel } from "./siege-armory-panel";
import { ravineDefenseLine, siegeResultText } from "./siege-briefing";
import { SiegeResultPanel } from "./siege-result-panel";

export interface SiegePanelCallbacks {
  readonly build: () => void;
  readonly visit: () => void;
  readonly start: () => void;
  readonly stop: () => void;
  readonly shoot: () => void;
  readonly repair: () => void;
  readonly buy: (item: ArmoryPurchase) => void;
  readonly openArmory: () => void;
  readonly dismissDialog: () => void;
}

export interface SiegePanelState {
  readonly creative: boolean;
  readonly playing: boolean;
  readonly hasFortress: boolean;
  readonly nearby: boolean;
  readonly canUseControls: boolean;
  readonly report: SiegeReport | null;
}

/** Small accessible action panel: no extra navigation screens or desktop-only bindings. */
export class SiegePanel {
  private readonly root: HTMLDivElement;
  private readonly title: HTMLDivElement;
  private readonly reportText: HTMLDivElement;
  private readonly buildButton: HTMLButtonElement;
  private readonly visitButton: HTMLButtonElement;
  private readonly startButton: HTMLButtonElement;
  private readonly stopButton: HTMLButtonElement;
  private readonly shootButton: HTMLButtonElement;
  private readonly repairButton: HTMLButtonElement;
  private readonly armoryButton: HTMLButtonElement;
  private readonly armoryPanel: SiegeArmoryPanel;
  private readonly resultPanel: SiegeResultPanel;
  private readonly french: boolean;
  private readonly touch: boolean;

  constructor(
    parent: HTMLElement,
    callbacks: SiegePanelCallbacks,
    french: boolean,
    touch: boolean,
  ) {
    this.french = french;
    this.touch = touch;
    this.root = document.createElement("div");
    this.root.id = "siege-panel";
    this.root.setAttribute("aria-label", french ? "Défense de forteresse" : "Fortress defense");
    this.title = document.createElement("div");
    this.title.className = "siege-title";

    this.reportText = document.createElement("div");
    this.reportText.className = "siege-status";
    const button = (label: string, action: () => void): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
      });
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        action();
      });
      return b;
    };
    this.buildButton = button(french ? "Construire (B)" : "Build (B)", callbacks.build);
    this.visitButton = button(french ? "Visiter (V)" : "Visit (V)", callbacks.visit);
    this.startButton = button(
      french ? "Lancer les vagues (N)" : "Start waves (N)",
      callbacks.start,
    );
    this.startButton.dataset.action = "start";
    this.stopButton = button(french ? "Arrêter (X)" : "Stop (X)", callbacks.stop);
    this.shootButton = button(french ? "Tirer (G)" : "Fire (G)", callbacks.shoot);
    this.shootButton.dataset.action = "shoot";
    this.repairButton = button(
      french ? "Réparer (H) : 5 éliminations" : "Repair (H): 5 kills",
      callbacks.repair,
    );
    this.armoryPanel = new SiegeArmoryPanel(callbacks.buy, callbacks.dismissDialog, french);
    this.resultPanel = new SiegeResultPanel(callbacks.start, callbacks.dismissDialog, french);
    const armory = french ? "Armurerie" : "Armory";
    this.armoryButton = button(touch ? armory : `${armory} (U)`, callbacks.openArmory);
    this.armoryButton.className = "siege-armory-button";
    this.armoryButton.setAttribute("aria-controls", "siege-armory");
    this.armoryButton.setAttribute("aria-expanded", "false");
    this.root.append(
      this.title,
      this.reportText,
      this.buildButton,
      this.visitButton,
      this.startButton,
      this.armoryButton,
      this.shootButton,
      this.repairButton,
      this.stopButton,
    );
    this.root.hidden = true;
    parent.append(this.root, this.armoryPanel.root, this.resultPanel.root);
  }

  get isArmoryOpen(): boolean {
    return this.armoryPanel.isOpen;
  }

  get isResultOpen(): boolean {
    return this.resultPanel.root.open;
  }

  get isDialogOpen(): boolean {
    return this.isArmoryOpen || this.isResultOpen;
  }

  openArmory(report: SiegeReport): void {
    this.armoryPanel.open(report);
    this.armoryButton.setAttribute("aria-expanded", "true");
  }

  openResult(report: SiegeReport): void {
    this.resultPanel.open(report);
  }

  closeDialog(): void {
    this.armoryPanel.close();
    this.armoryButton.setAttribute("aria-expanded", "false");
    this.resultPanel.root.close();
  }

  update(state: SiegePanelState): void {
    const { report, playing, nearby, creative, hasFortress, canUseControls } = state;
    const show = playing && (hasFortress || creative);
    if (this.root.hidden === show) this.root.hidden = !show;
    if (!show) return;
    const legacy = hasFortress && report && !report.keepGate;
    const title = legacy
      ? this.french
        ? "Forteresse des Cinq Bastions"
        : "Five Bastions Fortress"
      : this.french
        ? "Forteresse des Hautes Gorges"
        : "High Gorge Fortress";
    if (this.title.textContent !== title) this.title.textContent = title;
    const shopPhase = report ? isSiegeShopPhase(report.phase) : false;
    const active = report?.phase === "wave" || shopPhase;
    const finished = report?.phase === "victory" || report?.phase === "defeat";
    this.buildButton.hidden = hasFortress || !creative;
    this.visitButton.hidden = !hasFortress || nearby || active;
    this.startButton.hidden = !hasFortress || !canUseControls || active;
    const startLabel = finished
      ? this.french
        ? "Rejouer (N)"
        : "Play again (N)"
      : this.french
        ? "Lancer les vagues (N)"
        : "Start waves (N)";
    if (this.startButton.textContent !== startLabel) this.startButton.textContent = startLabel;
    this.stopButton.hidden = !active;
    this.armoryButton.hidden = !canUseControls || !shopPhase;
    if (this.isArmoryOpen && report) this.armoryPanel.update(report);
    this.shootButton.hidden = report?.phase !== "wave";
    this.repairButton.hidden = report?.phase !== "intermission";
    this.repairButton.disabled =
      !report || report.repairCredits < 5 || report.crystal === report.maxCrystal;

    let status: string;
    if (!hasFortress) {
      status = this.french
        ? "Mode Libre : construire sur un terrain vierge"
        : "Creative: build on an empty site";
    } else if (!report || report.phase === "idle") {
      status = this.french ? "Arène prête · 1 joueur" : "Arena ready · 1 player";
    } else if (report.phase === "victory" || report.phase === "defeat") {
      const { title, details } = siegeResultText(report, this.french);
      status = `${title} · ${details}`;
    } else {
      const phase =
        report.phase === "preparation"
          ? this.french
            ? "Préparation"
            : "Preparation"
          : report.phase === "intermission"
            ? this.french
              ? "Entre les vagues"
              : "Intermission"
            : this.french
              ? "Assaut"
              : "Attack";
      status = `${phase} ${report.wave.toString()}/${report.totalWaves.toString()} · ${this.french ? "Cristal" : "Crystal"} ${report.crystal.toString()}/${report.maxCrystal.toString()} · ${this.french ? "Flèches" : "Arrows"} ${report.arrows.toString()} · ${this.french ? "Élim." : "Kills"} ${report.kills.toString()}`;
      if (report.phase !== "wave") status += ` · ${report.timer.toString()}s`;
      else status += ` · ${report.pending.toString()} ${this.french ? "restants" : "remaining"}`;
    }
    if (report && active) {
      status += this.french
        ? ` · Toi ${report.defenderHealth}/${report.maxDefenderHealth} PV · ${report.armory.coins} pièces`
        : ` · You ${report.defenderHealth}/${report.maxDefenderHealth} HP · ${report.armory.coins} coins`;
    }
    if (
      report?.phase === "wave" ||
      report?.phase === "preparation" ||
      report?.phase === "intermission"
    ) {
      const gateLabel = this.french ? "Assaut sud" : "South assault";
      const intact = (health: number): string =>
        health > 0 ? health.toString() : this.french ? "brisée" : "breached";
      if (report.keepGate) {
        if (report.retreatSeconds > 0) {
          status += this.french
            ? ` · Repli : ${report.retreatSeconds} s`
            : ` · Fall back: ${report.retreatSeconds} s`;
        }
        status += ` · ${ravineDefenseLine(report, this.french)}`;
      } else {
        status += ` · ${gateLabel} · ${this.french ? "Ext" : "Outer"} ${intact(report.outerGate.health)}/${report.outerGate.maxHealth} · ${this.french ? "Int" : "Inner"} ${intact(report.innerGate.health)}/${report.innerGate.maxHealth}`;
      }
    }
    if (!this.touch && !active) status += this.french ? " · M : souris" : " · M: mouse";
    if (this.reportText.textContent !== status) this.reportText.textContent = status;
  }
}
