import { ARMORY_ITEMS, armoryPrice, type ArmoryPurchase } from "../game/siege/armory";
import type { SiegeReport } from "../game/siege/session";

const NAMES: Record<ArmoryPurchase, readonly [string, string]> = {
  sword: ["Épée renforcée", "Reinforced sword"],
  "sword-upgrade": ["Améliorer l'épée", "Upgrade sword"],
  bow: ["Arc renforcé", "Reinforced bow"],
  "bow-upgrade": ["Améliorer l'arc", "Upgrade bow"],
  arrows: ["32 flèches", "32 arrows"],
};

/** Local, collapsible store for the fortress event. All pricing and
 * purchase conditions are owned by the armory game module. */
export class SiegeArmoryPanel {
  readonly root: HTMLDialogElement;
  private readonly summary: HTMLDivElement;
  private readonly rows = new Map<ArmoryPurchase, HTMLButtonElement>();
  private readonly french: boolean;

  constructor(onBuy: (item: ArmoryPurchase) => void, onDismiss: () => void, french: boolean) {
    this.french = french;
    this.root = document.createElement("dialog");
    this.root.id = "siege-armory";
    this.root.setAttribute("aria-labelledby", "siege-armory-title");
    this.root.addEventListener("cancel", (event) => {
      event.preventDefault();
      onDismiss();
    });
    const title = document.createElement("h2");
    title.id = "siege-armory-title";
    title.textContent = french ? "Armurerie" : "Armory";
    this.summary = document.createElement("div");
    this.summary.className = "siege-shop-summary";
    this.summary.setAttribute("role", "status");
    const offers = document.createElement("div");
    offers.className = "siege-shop-offers";
    this.root.append(title, this.summary, offers);

    for (const item of ARMORY_ITEMS) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.offer = item;
      button.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
      });
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        onBuy(item);
      });
      this.rows.set(item, button);
      offers.append(button);
    }
    const resume = document.createElement("button");
    resume.type = "button";
    resume.className = "btn primary siege-shop-resume";
    resume.textContent = french ? "Reprendre la défense" : "Return to defense";
    resume.addEventListener("click", onDismiss);
    this.root.append(resume);
  }

  get isOpen(): boolean {
    return this.root.open;
  }

  open(report: SiegeReport): void {
    this.update(report);
    this.root.showModal();
  }

  close(): void {
    this.root.close();
  }

  update(report: SiegeReport): void {
    const { coins, swordTier, bowTier } = report.armory;
    const summary = this.french
      ? `${coins} pièces · ${report.arrows} flèches · Épée niv. ${swordTier} · Arc niv. ${bowTier}`
      : `${coins} coins · ${report.arrows} arrows · Sword Lv. ${swordTier} · Bow Lv. ${bowTier}`;
    if (this.summary.textContent !== summary) this.summary.textContent = summary;

    for (const item of ARMORY_ITEMS) {
      const button = this.rows.get(item);
      if (!button) continue;
      const price = armoryPrice(report.armory, item, report.arrows);
      const label = NAMES[item][this.french ? 0 : 1];
      const unavailable = price === null;
      const suffix = unavailable
        ? this.french
          ? "indisponible"
          : "unavailable"
        : `${price} ${this.french ? "pièces" : "coins"}`;
      const next = `${label} — ${suffix}`;
      if (button.textContent !== next) button.textContent = next;
      button.disabled = unavailable || coins < price;
    }
  }
}
