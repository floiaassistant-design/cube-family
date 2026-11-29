import type { SiegeReport } from "../game/siege/session";
import { siegeResultText } from "./siege-briefing";

export class SiegeResultPanel {
  readonly root: HTMLDialogElement;
  private readonly title: HTMLHeadingElement;
  private readonly details: HTMLParagraphElement;
  private readonly french: boolean;

  constructor(onReplay: () => void, onDismiss: () => void, french: boolean) {
    this.french = french;
    this.root = document.createElement("dialog");
    this.root.id = "siege-result";
    this.root.setAttribute("aria-labelledby", "siege-result-title");
    this.root.setAttribute("aria-describedby", "siege-result-details");
    this.root.addEventListener("cancel", (event) => {
      event.preventDefault();
      onDismiss();
    });
    this.title = document.createElement("h2");
    this.title.id = "siege-result-title";
    this.details = document.createElement("p");
    this.details.id = "siege-result-details";
    const replay = document.createElement("button");
    replay.type = "button";
    replay.className = "btn primary";
    replay.dataset.action = "replay";
    replay.textContent = french ? "Rejouer" : "Play again";
    replay.addEventListener("click", onReplay);
    const leave = document.createElement("button");
    leave.type = "button";
    leave.className = "btn";
    leave.textContent = french ? "Retour au monde" : "Return to world";
    leave.addEventListener("click", onDismiss);
    this.root.append(this.title, this.details, replay, leave);
  }

  open(report: SiegeReport): void {
    const { title, details } = siegeResultText(report, this.french);
    this.title.textContent = title;
    this.details.textContent = details;
    this.root.showModal();
  }
}
