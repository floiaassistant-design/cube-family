import { describe, expect, it } from "vitest";
import { BlockId } from "./blocks";
import { EditStore } from "./edit-store";
import { loadPlayerSave, playerSaveKey, storePlayerSave, type PlayerSave } from "./player-save";
import { type SaveIssue, WorldSaveStorage } from "./save-storage";

const player: PlayerSave = {
  x: 2,
  y: 70,
  z: 3,
  yaw: 0,
  pitch: 0,
  flying: false,
  time: 30,
  hotbar: [],
  slot: 0,
};

describe("WorldSaveStorage", () => {
  it("retries the latest terrain edits and keeps the warning until that write succeeds", () => {
    const key = EditStore.storageKey(1);
    const data = new Map<string, string>([[key, '{"0,0":{"0":1}}']]);
    let full = true;
    const storage = new WorldSaveStorage({
      getItem: (name) => data.get(name) ?? null,
      setItem: (name, value) => {
        if (name === key && full) throw new DOMException("test quota", "QuotaExceededError");
        data.set(name, value);
      },
    });
    const observed: (SaveIssue | null)[] = [];
    storage.observe((issue) => observed.push(issue));
    const edits = new EditStore(storage, 1);
    edits.record(1, 0, 0, BlockId.STONE);
    edits.record(2, 0, 0, BlockId.WOOD);
    storePlayerSave(storage, 1, player);
    expect(data.get(key)).toBe('{"0,0":{"0":1}}');
    expect(storage.hasIssue(key)).toBe(true);
    expect(storage.hasIssue(playerSaveKey(1))).toBe(false);
    expect(storage.hasPendingWrites).toBe(true);
    expect(observed).toEqual([null, "full"]);
    full = false;
    storage.retry();
    const reloaded = new EditStore(storage, 1);
    expect(reloaded.totalEdits).toBe(3);
    expect(reloaded.hasEdit(2, 0, 0)).toBe(true);
    expect(storage.hasPendingWrites).toBe(false);
    expect(observed).toEqual([null, "full", null]);
  });

  it("recovers valid entries without overwriting unreadable player or edit data", () => {
    const rawEdits = '{"0,0":{"0":1,"1":99999}}';
    const rawPlayer = "{incomplete";
    const data = new Map([
      [EditStore.storageKey(1), rawEdits],
      [playerSaveKey(1), rawPlayer],
    ]);
    const storage = new WorldSaveStorage({
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
    });
    expect(loadPlayerSave(storage, 1)).toBeNull();
    const edits = new EditStore(storage, 1);
    expect(edits.totalEdits).toBe(1);
    edits.record(1, 1, 1, BlockId.STONE);
    storePlayerSave(storage, 1, player);
    storage.retry();
    expect(data.get(EditStore.storageKey(1))).toBe(rawEdits);
    expect(data.get(playerSaveKey(1))).toBe(rawPlayer);
    expect(storage.hasIssue(EditStore.storageKey(1))).toBe(true);
  });

  it("protects a save when reading it is blocked even if a write could succeed", () => {
    const storage = new WorldSaveStorage({
      getItem: () => {
        throw new DOMException("test policy", "SecurityError");
      },
      setItem: () => expect.unreachable("A save that could not be read must be preserved"),
    });
    expect(loadPlayerSave(storage, 1)).toBeNull();
    storePlayerSave(storage, 1, player);
    storage.observe((issue) => {
      expect(issue).toBe("blocked");
    });
  });
});
