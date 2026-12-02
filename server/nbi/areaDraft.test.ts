import { describe, it, expect } from "vitest";
import { areasLoadAction, canRestoreDraft } from "../../client/src/lib/nbiAreaDraft";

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
    // The key was removed, or a venue was saved for the first time.
    expect(areasLoadAction({ dirty: true, loadedKey: "uat:1001", incomingKey: null })).toBe("clear_edits");
    expect(areasLoadAction({ dirty: true, loadedKey: null, incomingKey: "uat:1001" })).toBe("clear_edits");
  });

  it("brings back edits kept while away only for the same rows and the same venue and system", () => {
    const kept = { baseline: "base", key: "uat:1001", rows: "edited" };
    expect(canRestoreDraft(kept, "base", "uat:1001")).toBe(true);
    expect(canRestoreDraft(kept, "base", "uat:2002")).toBe(false);
    expect(canRestoreDraft(kept, "other", "uat:1001")).toBe(false);
    expect(canRestoreDraft({ ...kept, rows: "base" }, "base", "uat:1001")).toBe(false);
    expect(canRestoreDraft(null, "base", "uat:1001")).toBe(false);
  });
});
