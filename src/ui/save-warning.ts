import type { TextKey, Translator } from "../i18n";
import type { SaveIssue } from "../world/save-storage";

const messageByIssue = {
  blocked: "saveBlocked",
  corrupt: "saveCorrupt",
  failed: "saveFailed",
  full: "saveFull",
} as const satisfies Record<SaveIssue, TextKey>;

export function mountSaveWarning(
  parent: HTMLElement,
  t: Translator,
): (issue: SaveIssue | null) => void {
  const warning = document.createElement("p");
  warning.id = "world-save-warning";
  warning.setAttribute("role", "status");
  warning.hidden = true;
  parent.append(warning);
  return (issue) => {
    warning.hidden = issue === null;
    warning.textContent = issue === null ? "" : t(messageByIssue[issue]);
  };
}
