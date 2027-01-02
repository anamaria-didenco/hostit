/**
 * Mailbox passwords: outgoing mail (smtpPass) and the inbox (imapPass).
 *
 * Stored sealed with the secret box (server/nbi/secretBox.ts), bound to the
 * venue and to which password it is, so a database copy alone doesn't give
 * them away and a value copied to another row won't open. Passwords saved
 * before this are plain text: they still work, and are sealed at the next
 * save. Every place that sends or polls mail gets the password from
 * mailPassword(), never from the column. None of it goes to the browser:
 * withoutMailPasswords() leaves only whether each one is saved.
 */
import { open, seal } from "./nbi/secretBox";

export type MailPasswordKind = "smtp" | "imap";

type StoredPasswords = { ownerId: number; smtpPass?: string | null; imapPass?: string | null };

export function mailPasswordContext(ownerId: number, kind: MailPasswordKind): string {
  return `mail-password:${kind}:owner:${ownerId}`;
}

// The secret box's format: v1.<kid>.<iv>.<tag>.<ciphertext>.
const SEALED = /^v1\.[aj]\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

export function isSealedMailPassword(stored: string | null | undefined): boolean {
  return !!stored && SEALED.test(stored);
}

export function sealMailPassword(plain: string, ownerId: number, kind: MailPasswordKind): string {
  return seal(plain, mailPasswordContext(ownerId, kind));
}

/** The password as typed, from what is stored: sealed or (older rows) plain
 *  text. null when none is saved or a sealed one can't be opened. */
export function openMailPassword(stored: string | null | undefined, ownerId: number, kind: MailPasswordKind): string | null {
  if (!stored) return null;
  if (!isSealedMailPassword(stored)) return stored;
  const opened = open(stored, mailPasswordContext(ownerId, kind));
  if (opened.ok) return opened.value;
  console.warn(`[mail] owner ${ownerId}: the saved ${kind} password can't be read (${opened.reason}); it needs entering again in Settings`);
  return null;
}

/** The password to send (smtp) or poll (imap) with, for this venue row. */
export function mailPassword(vs: StoredPasswords | null | undefined, kind: MailPasswordKind): string | null {
  if (!vs) return null;
  return openMailPassword(kind === "smtp" ? vs.smtpPass : vs.imapPass, vs.ownerId, kind);
}

/** A new stored value when this one should be sealed again (plain text, or
 *  sealed under an older key), else null. */
export function resealedMailPassword(stored: string | null | undefined, ownerId: number, kind: MailPasswordKind): string | null {
  if (!stored) return null;
  if (!isSealedMailPassword(stored)) return sealMailPassword(stored, ownerId, kind);
  const opened = open(stored, mailPasswordContext(ownerId, kind));
  return opened.ok && opened.stale ? sealMailPassword(opened.value, ownerId, kind) : null;
}

/** The row for the browser: no passwords, only whether each one is saved. */
export function withoutMailPasswords<T extends { smtpPass?: unknown; imapPass?: unknown; ownerId?: number }>(row: T):
  Omit<T, "smtpPass" | "imapPass"> & { smtpPasswordSet: boolean; imapPasswordSet: boolean } {
  const { smtpPass, imapPass, ...rest } = row;
  // "Saved" only when it can still be used: one sealed under a key that has
  // since changed shows as not saved, so Settings asks for it again.
  const usable = (v: unknown, kind: MailPasswordKind) => {
    if (typeof v !== "string" || !v) return false;
    if (!isSealedMailPassword(v)) return true;
    return typeof row.ownerId === "number" && open(v, mailPasswordContext(row.ownerId, kind)).ok;
  };
  return { ...rest, smtpPasswordSet: usable(smtpPass, "smtp"), imapPasswordSet: usable(imapPass, "imap") };
}
