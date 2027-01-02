import { describe, it, expect, afterEach } from "vitest";
import { depositPromptRecipient } from "./depositPrompt";

const prev = process.env.DEPOSIT_PROMPT_EMAIL;
afterEach(() => {
  if (prev === undefined) delete process.env.DEPOSIT_PROMPT_EMAIL; else process.env.DEPOSIT_PROMPT_EMAIL = prev;
});

describe("deposit reminder recipient", () => {
  it("any venue: only its own notification email", () => {
    delete process.env.DEPOSIT_PROMPT_EMAIL;
    expect(depositPromptRecipient({ notificationEmail: "events@a.example.test", smtpFromEmail: "from@a.example.test" }, { platformVenue: false })).toBe("events@a.example.test");
    expect(depositPromptRecipient({ smtpFromEmail: "from@a.example.test", smtpUser: "u@a.example.test" }, { platformVenue: false })).toBe("");
  });
  it("never sends another venue's reminder to the env address", () => {
    process.env.DEPOSIT_PROMPT_EMAIL = "owner@platform.example.test";
    expect(depositPromptRecipient({ notificationEmail: "events@a.example.test" }, { platformVenue: false })).toBe("events@a.example.test");
    expect(depositPromptRecipient({ smtpUser: "u@a.example.test" }, { platformVenue: false })).toBe("");
  });
  it("the platform owner's venue: the env var first, then its own addresses", () => {
    process.env.DEPOSIT_PROMPT_EMAIL = "owner@platform.example.test";
    expect(depositPromptRecipient({ notificationEmail: "events@p.example.test" }, { platformVenue: true })).toBe("owner@platform.example.test");
    delete process.env.DEPOSIT_PROMPT_EMAIL;
    expect(depositPromptRecipient({ notificationEmail: "events@p.example.test", smtpFromEmail: "from@p.example.test" }, { platformVenue: true })).toBe("events@p.example.test");
    expect(depositPromptRecipient({ smtpFromEmail: "from@p.example.test", smtpUser: "u@p.example.test" }, { platformVenue: true })).toBe("from@p.example.test");
    expect(depositPromptRecipient({ smtpUser: "u@p.example.test" }, { platformVenue: true })).toBe("u@p.example.test");
  });
  it("is empty when nothing is known, never a hard-coded address", () => {
    delete process.env.DEPOSIT_PROMPT_EMAIL;
    expect(depositPromptRecipient({}, { platformVenue: true })).toBe("");
    expect(depositPromptRecipient({ notificationEmail: "  ", smtpUser: null }, { platformVenue: false })).toBe("");
  });
});
