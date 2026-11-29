import type { KeyValueStorage } from "./edit-store";

const issues = ["corrupt", "blocked", "full", "failed"] as const;
export type SaveIssue = (typeof issues)[number];

function writeIssue(error: unknown): SaveIssue {
  if (error instanceof DOMException) {
    if (error.name === "QuotaExceededError") return "full";
    if (error.name === "SecurityError") return "blocked";
  }
  return "failed";
}

/** Keeps failed in-game writes retryable and protects unreadable data from autosave. */
export class WorldSaveStorage implements KeyValueStorage {
  private readonly protectedKeys = new Map<string, SaveIssue>();
  private readonly pending = new Map<string, { value: string; issue: SaveIssue }>();
  private issue: SaveIssue | null = null;
  private onChange: (issue: SaveIssue | null) => void = () => undefined;

  private readonly storage: KeyValueStorage | null;

  constructor(storage: KeyValueStorage | null) {
    this.storage = storage;
    if (!storage) this.issue = "blocked";
  }

  observe(onChange: (issue: SaveIssue | null) => void): void {
    this.onChange = onChange;
    onChange(this.issue);
  }

  hasIssue(...keys: string[]): boolean {
    return (
      !this.storage || keys.some((key) => this.protectedKeys.has(key) || this.pending.has(key))
    );
  }

  getItem(key: string): string | null {
    if (!this.storage) return null;
    try {
      return this.storage.getItem(key);
    } catch {
      this.protectedKeys.set(key, "blocked");
      this.pending.delete(key);
      this.updateIssue();
      return null;
    }
  }

  markCorrupt(key: string): void {
    this.protectedKeys.set(key, "corrupt");
    this.pending.delete(key);
    this.updateIssue();
  }

  setItem(key: string, value: string): boolean {
    return this.write(key, value, true);
  }

  /** A caller that rolls back on failure should never queue the reverted change. */
  writeNow(key: string, value: string): boolean {
    return this.write(key, value, false);
  }

  private write(key: string, value: string, retry: boolean): boolean {
    if (!this.storage || this.protectedKeys.has(key)) return false;
    try {
      this.storage.setItem(key, value);
      if (this.pending.delete(key)) this.updateIssue();
      return true;
    } catch (error) {
      if (retry) {
        this.pending.set(key, { value, issue: writeIssue(error) });
        this.updateIssue();
      }
      return false;
    }
  }

  get hasPendingWrites(): boolean {
    return this.pending.size > 0;
  }

  retry(...refreshedKeys: string[]): void {
    for (const [key, { value }] of this.pending) {
      if (!refreshedKeys.includes(key)) this.setItem(key, value);
    }
  }

  private updateIssue(): void {
    const active = [
      ...this.protectedKeys.values(),
      ...[...this.pending.values()].map((p) => p.issue),
    ];
    const next = issues.find((issue) => active.includes(issue)) ?? null;
    if (this.issue === next) return;
    this.issue = next;
    this.onChange(next);
  }
}

/** Use the caller's decoder so validation stays with the owner of each save format. */
export function readSave<T>(
  storage: KeyValueStorage | null,
  key: string,
  decode: (value: unknown) => T | null,
): T | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const value = decode(JSON.parse(raw));
    if (value !== null) return value;
  } catch {
    // The game may still start with defaults or recover individual valid records.
  }
  storage?.markCorrupt?.(key);
  return null;
}
