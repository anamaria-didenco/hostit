import { describe, expect, it } from "vitest";
import { describeTaskRule, parseTaskRules, replaceTaskRule, taskRuleFormValues, taskRuleKey, type SavedTaskRule } from "../shared/automatedTasks";

describe("editing an automated task rule", () => {
  const withId: SavedTaskRule = { id: "rule-abc", name: "Confirm numbers", trigger: "days_before_event", daysOffset: "7", priority: "high" };
  const legacy: SavedTaskRule = { name: "Send menu", trigger: "on_booking_confirmed", daysOffset: "2", priority: "medium" };
  const broken: SavedTaskRule = { name: "Old thing", trigger: "on_something_gone", daysOffset: "1", priority: "low" };

  it("opens the form with the rule's values", () => {
    expect(taskRuleFormValues(withId)).toEqual({ name: "Confirm numbers", trigger: "days_before_event", daysOffset: "7", priority: "high", status: "", doneWhenReplied: false });
    expect(taskRuleFormValues(legacy)).toMatchObject({ priority: "medium", trigger: "on_booking_confirmed" });
    expect(taskRuleFormValues({ name: "Pack", trigger: "on_function_pack_sent", daysOffset: "5", priority: "normal" }))
      .toEqual({ name: "Pack", trigger: "on_status_change", daysOffset: "5", priority: "medium", status: "function_pack_sent", doneWhenReplied: false });
  });

  it("keeps the rule's id, so it doesn't fire again for records it already made a task for", () => {
    const next = replaceTaskRule([withId, legacy], { key: "rule-abc", index: 0 }, { name: "Confirm final numbers", trigger: "days_before_event", daysOffset: "10", priority: "low" })!;
    expect(next[0]).toEqual({ id: "rule-abc", name: "Confirm final numbers", trigger: "days_before_event", daysOffset: "10", priority: "low" });
    expect(next[1]).toBe(legacy);
    expect(parseTaskRules(next)[0].key).toBe("rule-abc");
  });

  it("gives a rule saved before ids its old legacy key as its id", () => {
    const oldKey = taskRuleKey(legacy)!;
    expect(oldKey).toMatch(/^legacy:/);
    const next = replaceTaskRule([withId, legacy], { key: oldKey, index: 1 }, { name: "Send the menu", trigger: "on_booking_confirmed", daysOffset: "3", priority: "medium" })!;
    expect(next[1].id).toBe(oldKey);
    expect(parseTaskRules(next)[1].key).toBe(oldKey);
  });

  it("finds the rule by its key even if the list moved, and says when it's gone", () => {
    const moved = [legacy, withId];
    const next = replaceTaskRule(moved, { key: "rule-abc", index: 0 }, { name: "X", trigger: "days_before_event", daysOffset: "1", priority: "low" })!;
    expect(next[0]).toBe(legacy);
    expect(next[1].id).toBe("rule-abc");
    expect(replaceTaskRule([legacy], { key: "rule-abc", index: 0 }, { name: "X" })).toBeNull();
  });

  it("lets a rule that can't run be fixed, with a new id", () => {
    expect(taskRuleKey(broken)).toBeNull();
    const next = replaceTaskRule([broken], { key: null, index: 0 }, { name: "Old thing", trigger: "on_enquiry_received", daysOffset: "1", priority: "low" })!;
    expect(next[0].id).toMatch(/^rule-/);
    expect(parseTaskRules(next)).toHaveLength(1);
  });

  it("'tick it off once you've replied': on by default for new-enquiry rules only, and kept when edited", () => {
    const reply: SavedTaskRule = { id: "r-reply", name: "Reply to enquiry", trigger: "on_enquiry_received", daysOffset: "0", priority: "high" };
    const [parsed] = parseTaskRules([reply]);
    expect(parsed.doneWhenReplied).toBe(true);
    expect(taskRuleFormValues(reply).doneWhenReplied).toBe(true);
    // Every other trigger defaults to off.
    for (const r of [withId, legacy, { id: "s", name: "Chase", trigger: "on_status_change", status: "negotiating" }]) {
      expect(parseTaskRules([r as SavedTaskRule])[0].doneWhenReplied).toBe(false);
    }
    // An explicit choice is kept, both ways.
    const off: SavedTaskRule = { ...reply, doneWhenReplied: false };
    expect(parseTaskRules([off])[0].doneWhenReplied).toBe(false);
    expect(taskRuleFormValues(off).doneWhenReplied).toBe(false);
    expect(parseTaskRules([{ ...legacy, doneWhenReplied: true }])[0].doneWhenReplied).toBe(true);
    // Editing keeps the flag the form saved, and the rule keeps its key.
    const next = replaceTaskRule([reply], { key: "r-reply", index: 0 }, { name: "Reply to enquiry", trigger: "on_enquiry_received", daysOffset: "0", priority: "high", doneWhenReplied: false })!;
    expect(next[0]).toMatchObject({ id: "r-reply", doneWhenReplied: false });
    expect(parseTaskRules(next)[0]).toMatchObject({ key: "r-reply", doneWhenReplied: false });
    // A legacy rule's key ignores the flag, so turning it off doesn't re-fire it.
    const legacyReply: SavedTaskRule = { name: "Reply", trigger: "on_enquiry_received", daysOffset: "1" };
    expect(taskRuleKey({ ...legacyReply, doneWhenReplied: false })).toBe(taskRuleKey(legacyReply));
  });

  it("the settings table says when a rule ticks itself off", () => {
    const [on] = parseTaskRules([{ id: "a", name: "Reply", trigger: "on_enquiry_received", daysOffset: "0" }]);
    expect(describeTaskRule(on)).toBe("New enquiry · due the same day · ticked off when you reply");
    const [off] = parseTaskRules([{ id: "b", name: "Reply", trigger: "on_enquiry_received", daysOffset: "1", doneWhenReplied: false }]);
    expect(describeTaskRule(off)).toBe("New enquiry · due 1 day later");
    const [status] = parseTaskRules([{ id: "c", name: "x", trigger: "on_status_change", status: "negotiating", daysOffset: "1" }]);
    expect(describeTaskRule(status, () => "Negotiating")).toBe("Moved to Negotiating · due 1 day later");
  });
});
