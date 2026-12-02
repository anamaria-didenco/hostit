import { describe, it, expect } from "vitest";
import { areasLoadAction, canRestoreDraft, saveAnswer } from "../../client/src/lib/nbiAreaDraft";

describe("Areas card: unsaved edits when the saved areas arrive", () => {
  it("loads when nothing is being edited", () => {
    expect(areasLoadAction({ dirty: false, loadedKey: undefined, incomingKey: "uat:1001" })).toBe("load");
    expect(areasLoadAction({ dirty: false, loadedKey: "uat:1001", incomingKey: "production:1001" })).toBe("load");
  });

  it("keeps unsaved edits through a reload for the same venue and system", () => {
    expect(areasLoadAction({ dirty: true, loadedKey: "uat:1001", incomingKey: "uat:1001" })).toBe("keep_edits");
    expect(areasLoadAction({ dirty: true, loadedKey: null, incomingKey: null })).toBe("keep_edits");
  });

  it("clears unsaved edits after a change of venue or system", () => {
    expect(areasLoadAction({ dirty: true, loadedKey: "uat:1001", incomingKey: "uat:2002" })).toBe("clear_edits");
    expect(areasLoadAction({ dirty: true, loadedKey: "uat:1001", incomingKey: "production:1001" })).toBe("clear_edits");
    expect(areasLoadAction({ dirty: true, loadedKey: "uat:1001", incomingKey: null })).toBe("clear_edits");
  });

  it("keeps area IDs typed before the first venue was saved, for that venue", () => {
    // With no venue there are no lists, so every area was typed by hand for
    // the venue the owner is setting up.
    expect(areasLoadAction({ dirty: true, loadedKey: null, incomingKey: "uat:1001" })).toBe("adopt_edits");
    expect(areasLoadAction({ dirty: true, loadedKey: null, incomingKey: "production:1001" })).toBe("adopt_edits");
    expect(areasLoadAction({ dirty: false, loadedKey: null, incomingKey: "uat:1001" })).toBe("load");
  });

  it("brings back edits kept while away only for the same rows and the same venue and system", () => {
    const kept = { baseline: "base", key: "uat:1001", rows: "edited" };
    expect(canRestoreDraft(kept, "base", "uat:1001")).toBe(true);
    expect(canRestoreDraft(kept, "base", "uat:2002")).toBe(false);
    expect(canRestoreDraft(kept, "other", "uat:1001")).toBe(false);
    expect(canRestoreDraft({ ...kept, rows: "base" }, "base", "uat:1001")).toBe(false);
    expect(canRestoreDraft(null, "base", "uat:1001")).toBe(false);
  });

  it("brings back area IDs typed before any venue was saved, for the first venue saved while the owner was away", () => {
    const typed = { baseline: "base", key: null, rows: "edited" };
    expect(canRestoreDraft(typed, "base", null)).toBe(true);
    expect(canRestoreDraft(typed, "base", "uat:1001")).toBe(true);
    expect(canRestoreDraft(typed, "base", "production:1001")).toBe(true);
    // Areas were saved meanwhile (another tab): not brought back.
    expect(canRestoreDraft(typed, "other", "uat:1001")).toBe(false);
    // Edits for a venue don't come back once its key is removed.
    expect(canRestoreDraft({ ...typed, key: "uat:1001" }, "base", null)).toBe(false);
  });

  it("a save that answers after a change of venue leaves the reloaded rows as they are, and says which venue it was for", () => {
    expect(saveAnswer({ sentKey: "uat:1001", loadedKey: "uat:1001", saved: 1 }))
      .toEqual({ current: true, message: "Saved: 1 space goes to Now Book It" });
    expect(saveAnswer({ sentKey: "uat:1001", loadedKey: "uat:1001", saved: 3 }).message).toBe("Saved: 3 spaces go to Now Book It");
    expect(saveAnswer({ sentKey: "uat:1001", loadedKey: "uat:2002", saved: 1 })).toEqual({
      current: false,
      message: "Saved for venue 1001 on Now Book It's test system, which was connected before. Check the areas below for the venue connected now.",
    });
    expect(saveAnswer({ sentKey: "production:1001", loadedKey: "uat:1001", saved: 1 }).message)
      .toMatch(/^Saved for venue 1001 on the live Now Book It, which was connected before\./);
    // The key was removed meanwhile.
    expect(saveAnswer({ sentKey: "uat:1001", loadedKey: null, saved: 1 }).current).toBe(false);
  });
});
