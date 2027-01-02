/**
 * Weekly enquiry & pipeline report.
 *
 * Emails a summary of the week's enquiries and the current pipeline — new
 * enquiries (by source), events confirmed this week, open enquiries still
 * needing follow-up, upcoming events, and how many confirmed events still
 * need a deposit. Sent automatically every Monday at about 8am in each
 * venue's own time zone, by the "weekly-report" background job
 * (registerEnquiryReportJob, run through server/jobs.ts like every other job).
 *
 * Recipient: the venue's notification email (Settings → Venue). Only the
 * platform owner's venue (Bar Franco) falls back to the REPORT_EMAIL env var,
 * then its own sending address. Any other venue with no notification email
 * gets no report (logged): the env address is Bar Franco's inbox.
 * Schedule overridable with REPORT_WEEKDAY (default "Mon") + REPORT_HOUR (8).
 * Never throws — failures are logged so they can't crash the server loop.
 */
import { smtpTls } from "./smtpTls";
import { SMTP_TIMEOUTS } from "@shared/emailDelivery";
import { getDb } from "./db";
import { leads, bookings, venueSettings, dataUpdates } from "../drizzle/schema";
import { and, eq, sql } from "drizzle-orm";
import { registerJob } from "./jobs";
import { bookedLeadIds, isImportedBooking, isRealEnquiry, leadOutcome } from "../shared/conversion";
import { publicBaseUrl } from "./publicUrl";
import { isPlatformOwnerId } from "./platformOwner";
import { mailPassword } from "./mailPasswords";
import { leadLink } from "./notify";
import { leadFollowUpState, leadLastActivityMs } from "../shared/followUp";
import { awaitingVenue } from "../shared/needsReply";
import { PARTIAL_LEAD_NOTE } from "../shared/leadConstants";

const NZ_TZ = "Pacific/Auckland";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const STALE_LIST_MAX = 10;

function esc(s: any): string {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function titleCase(s: string): string {
  return s.replace(/[_-]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}
/** Exported for tests. The venue's notification inbox. Only for the platform
 *  owner's venue, then the REPORT_EMAIL env var, then `ownAddress` (its own
 *  SMTP address). Empty when none applies. */
export function reportRecipients(
  notificationEmail: string | null | undefined,
  opts: { platformVenue: boolean; ownAddress?: string | null },
): string[] {
  const raw = (notificationEmail ?? "").trim()
    || (opts.platformVenue ? (process.env.REPORT_EMAIL ?? "").trim() || (opts.ownAddress ?? "").trim() : "");
  return raw.split(/[,;]+/).map(s => s.trim()).filter(Boolean);
}

/** Build the report data + rendered HTML/text for one venue, or null if no DB. */
export async function buildReport(ownerId: number, vs: any) {
  const db = await getDb();
  if (!db) return null;
  const now = Date.now();
  const weekAgo = now - WEEK_MS;
  const in30 = now + 30 * 24 * 60 * 60 * 1000;

  // Counted with the shared conversion rules (shared/conversion.ts): no
  // half-finished form autosaves, healthchecks or NowBookIt diary imports.
  const allLeads = (await db.select().from(leads).where(eq(leads.ownerId, ownerId))).filter(isRealEnquiry);
  const allBookings = await db.select().from(bookings).where(eq(bookings.ownerId, ownerId));
  const t = (d: any) => (d ? new Date(d).getTime() : 0);

  const newEnquiries = allLeads.filter(l => { const c = t(l.createdAt); return c >= weekAgo && c <= now; });
  const confirmedThisWeek = allBookings.filter(b => {
    const c = t((b as any).createdAt);
    return c >= weekAgo && c <= now && (b as any).status !== "cancelled" && !isImportedBooking(b);
  });
  const booked = bookedLeadIds(allBookings);
  const openEnquiries = allLeads.filter(l => leadOutcome(l, booked) === "open");
  const upcoming = allBookings
    .filter(b => { const e = t(b.eventDate); return e >= now && e <= in30 && (b as any).status !== "cancelled"; })
    .sort((a, b) => t(a.eventDate) - t(b.eventDate));
  const depositsOutstanding = upcoming.filter(b => (b as any).depositRequired !== false && !(b as any).depositPaid);
  const upcomingGuests = upcoming.reduce((s, b) => s + (Number(b.guestCount) || 0), 0);

  const bySource: Record<string, number> = {};
  for (const l of newEnquiries) { const s = String(l.source || "other"); bySource[s] = (bySource[s] || 0) + 1; }

  // Leads that need action this week — the same rule as the dashboard's
  // "Needs follow-up" tile: overdue follow-ups first, then gone quiet.
  const stale = openEnquiries
    .map(l => ({ lead: l, fu: leadFollowUpState(l, now) }))
    .filter(x => x.fu.needs)
    .sort((a, b) => {
      if (a.fu.reason !== b.fu.reason) return a.fu.reason === "overdue" ? -1 : 1;
      const ka = a.lead.followUpDate ? t(a.lead.followUpDate) : (leadLastActivityMs(a.lead) ?? 0);
      const kb = b.lead.followUpDate ? t(b.lead.followUpDate) : (leadLastActivityMs(b.lead) ?? 0);
      return ka - kb;
    });

  const venueName = vs?.name || "Your venue";
  const fmtDate = (d: any) =>
    new Intl.DateTimeFormat("en-NZ", { weekday: "short", day: "numeric", month: "short", timeZone: NZ_TZ }).format(new Date(d));
  const rangeLabel = `${new Intl.DateTimeFormat("en-NZ", { day: "numeric", month: "short", timeZone: NZ_TZ }).format(new Date(weekAgo))} – ${new Intl.DateTimeFormat("en-NZ", { day: "numeric", month: "short", timeZone: NZ_TZ }).format(new Date(now))}`;

  // ── Stat cards ──
  const stat = (n: number | string, label: string, color: string) =>
    `<td style="padding:6px"><div style="background:${color}10;border:1px solid ${color}33;border-radius:8px;padding:14px 10px;text-align:center">
      <div style="font-size:30px;font-weight:800;color:${color};line-height:1">${n}</div>
      <div style="font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:0.5px;margin-top:4px">${label}</div></div></td>`;
  const statsRow = `<table style="width:100%;border-collapse:separate;border-spacing:0;margin:4px -6px"><tr>
    ${stat(newEnquiries.length, "New enquiries", "#6b98e7")}
    ${stat(confirmedThisWeek.length, "Confirmed", "#16a34a")}
    ${stat(openEnquiries.length, "Open pipeline", "#d97706")}
  </tr></table>`;

  // ── Sources ──
  const sourceRows = Object.entries(bySource).sort((a, b) => b[1] - a[1])
    .map(([s, n]) => `<tr><td style="padding:3px 0;font-size:13px;color:#374151">${esc(titleCase(s))}</td><td style="padding:3px 0;font-size:13px;font-weight:700;text-align:right">${n}</td></tr>`).join("");
  const sourcesBlock = sourceRows
    ? `<div style="margin-top:18px"><div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#9ca3af;margin-bottom:6px">Where this week's enquiries came from</div><table style="width:100%;border-collapse:collapse">${sourceRows}</table></div>`
    : "";

  // ── Upcoming events ──
  const upRows = upcoming.slice(0, 12).map(b => {
    const name = `${esc(b.firstName ?? "")}${b.lastName ? " " + esc(b.lastName) : ""}`.trim() || "—";
    const dep = ((b as any).depositRequired !== false && !(b as any).depositPaid)
      ? `<span style="background:#fef3c7;color:#92400e;font-size:10px;font-weight:700;padding:1px 6px;border-radius:3px">deposit due</span>`
      : `<span style="color:#16a34a;font-size:11px">✓ deposit</span>`;
    return `<tr style="border-bottom:1px solid #f3f4f6">
      <td style="padding:6px 8px;font-size:13px;white-space:nowrap">${esc(fmtDate(b.eventDate))}</td>
      <td style="padding:6px 8px;font-size:13px">${name}</td>
      <td style="padding:6px 8px;font-size:13px;color:#6b7280">${esc(b.eventType || "—")}</td>
      <td style="padding:6px 8px;font-size:13px;text-align:center">${b.guestCount ?? "—"}</td>
      <td style="padding:6px 8px;font-size:12px;text-align:right">${dep}</td>
    </tr>`;
  }).join("");
  const upcomingBlock = upcoming.length
    ? `<div style="margin-top:22px">
        <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#9ca3af;margin-bottom:6px">Upcoming events — next 30 days (${upcoming.length}${upcomingGuests ? `, ${upcomingGuests} guests` : ""})</div>
        <table style="width:100%;border-collapse:collapse"><thead><tr style="background:#f9fafb">
          <th style="padding:5px 8px;font-size:10px;text-align:left;color:#9ca3af;text-transform:uppercase">Date</th>
          <th style="padding:5px 8px;font-size:10px;text-align:left;color:#9ca3af;text-transform:uppercase">Client</th>
          <th style="padding:5px 8px;font-size:10px;text-align:left;color:#9ca3af;text-transform:uppercase">Type</th>
          <th style="padding:5px 8px;font-size:10px;text-align:center;color:#9ca3af;text-transform:uppercase">Pax</th>
          <th style="padding:5px 8px;font-size:10px;text-align:right;color:#9ca3af;text-transform:uppercase">Deposit</th>
        </tr></thead><tbody>${upRows}</tbody></table>
        ${upcoming.length > 12 ? `<div style="font-size:11px;color:#9ca3af;margin-top:4px">…and ${upcoming.length - 12} more</div>` : ""}
      </div>`
    : `<div style="margin-top:22px;font-size:13px;color:#9ca3af">No events in the next 30 days yet.</div>`;

  // ── Stale leads: who to chase this week ──
  const base = publicBaseUrl();
  const fmtShort = (d: any) =>
    new Intl.DateTimeFormat("en-NZ", { day: "numeric", month: "short", timeZone: NZ_TZ }).format(new Date(d));
  const staleWhy = (x: (typeof stale)[number]) => {
    if (x.fu.reason === "overdue") return `Follow-up was due ${fmtShort(x.lead.followUpDate)}`;
    const last = leadLastActivityMs(x.lead);
    const days = last ? Math.floor((now - last) / DAY_MS) : null;
    return days ? `Gone quiet — nothing for ${days} days` : "Gone quiet";
  };
  const staleName = (l: any) => [l.firstName, l.lastName].filter(Boolean).join(" ").trim() || "Unnamed enquiry";
  const staleRows = stale.slice(0, STALE_LIST_MAX).map(x => {
    const l: any = x.lead;
    const what = [l.eventType, l.eventDate ? fmtDate(l.eventDate) : null].filter(Boolean).join(" · ");
    return `<tr style="border-bottom:1px solid #f3f4f6">
      <td style="padding:6px 8px;font-size:13px"><a href="${esc(`${base}${leadLink(l.id)}`)}" style="color:#1f2937;font-weight:600">${esc(staleName(l))}</a>${what ? `<div style="font-size:12px;color:#6b7280">${esc(what)}</div>` : ""}</td>
      <td style="padding:6px 8px;font-size:12px;color:${x.fu.reason === "overdue" ? "#b91c1c" : "#92400e"};text-align:right">${esc(staleWhy(x))}</td>
    </tr>`;
  }).join("");
  const staleBlock = stale.length
    ? `<div style="margin-top:22px">
        <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#9ca3af;margin-bottom:6px">To chase this week (${stale.length})</div>
        <table style="width:100%;border-collapse:collapse"><tbody>${staleRows}</tbody></table>
        ${stale.length > STALE_LIST_MAX ? `<div style="font-size:11px;color:#9ca3af;margin-top:4px">…and ${stale.length - STALE_LIST_MAX} more — see Needs follow-up on the dashboard.</div>` : ""}
      </div>`
    : "";

  // ── Action callouts ──
  const callouts: string[] = [];
  if (depositsOutstanding.length) callouts.push(`💰 <strong>${depositsOutstanding.length}</strong> confirmed event${depositsOutstanding.length > 1 ? "s" : ""} still need a deposit sent.`);
  if (openEnquiries.length) {
    // Waiting on a reply by the enquiry list's rule: no first reply yet, or a
    // client email nobody has answered (by email or Mark as replied).
    const { replyStatusFor } = await import("./venueReply");
    const wrote = new Map((await replyStatusFor(ownerId)).filter(r => r.direction === "in").map(r => [r.leadId, r.at]));
    const waiting = openEnquiries.filter(l => awaitingVenue(l, wrote.get(l.id) ?? null, { partial: l.internalNotes === PARTIAL_LEAD_NOTE }) != null).length;
    callouts.push(`📨 <strong>${openEnquiries.length}</strong> open enquir${openEnquiries.length > 1 ? "ies" : "y"}, ${waiting ? `<strong>${waiting}</strong>` : "none"} waiting on a reply.`);
  }
  const calloutBlock = callouts.length
    ? `<div style="margin-top:18px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:12px 14px;font-size:13px;color:#78350f;line-height:1.7">${callouts.join("<br>")}</div>`
    : "";

  const html = `<div style="font-family:sans-serif;max-width:560px;margin:0 auto">
  <div style="background:#1f2937;color:#fff;padding:20px 24px;border-radius:8px 8px 0 0">
    <div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;opacity:0.7">${esc(venueName)} · Weekly Report</div>
    <div style="font-size:22px;font-weight:bold;margin-top:4px">This week in your pipeline</div>
    <div style="font-size:13px;opacity:0.8;margin-top:2px">${rangeLabel}</div>
  </div>
  <div style="background:#fff;border:1px solid #e5e7eb;border-top:none;padding:18px 20px 22px;border-radius:0 0 8px 8px">
    ${statsRow}
    ${calloutBlock}
    ${staleBlock}
    ${sourcesBlock}
    ${upcomingBlock}
    <div style="margin-top:20px;text-align:center">
      <a href="${base}/dashboard" style="display:inline-block;background:#6b98e7;color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 20px;border-radius:6px">Open dashboard</a>
    </div>
    <div style="margin-top:16px;padding-top:14px;border-top:1px solid #f3f4f6;font-size:12px;color:#9ca3af">
      Automatic weekly summary from VenueFlowHQ.
    </div>
  </div>
</div>`;

  const text = `${venueName} — weekly report (${rangeLabel})\n\n`
    + `New enquiries: ${newEnquiries.length}\nConfirmed this week: ${confirmedThisWeek.length}\nOpen pipeline: ${openEnquiries.length}\n`
    + `Deposits still to send: ${depositsOutstanding.length}\nUpcoming events (next 30 days): ${upcoming.length}\n\n`
    + upcoming.slice(0, 12).map(b => `• ${fmtDate(b.eventDate)} — ${(b.firstName ?? "")} ${(b.lastName ?? "")} (${b.guestCount ?? "?"} pax)`).join("\n")
    + (stale.length
      ? `\n\nTo chase this week (${stale.length}):\n` + stale.slice(0, STALE_LIST_MAX)
        .map(x => `• ${staleName(x.lead)} — ${staleWhy(x)}\n  ${base}${leadLink(x.lead.id)}`).join("\n")
      : "")
    + `\n\nOpen dashboard: ${base}/dashboard`;

  const subject = `📊 Weekly report — ${venueName}: ${newEnquiries.length} new enquir${newEnquiries.length === 1 ? "y" : "ies"}, ${confirmedThisWeek.length} confirmed`;
  return { html, text, subject };
}

/** Send the report for one venue. Returns whether it sent + why not. */
export async function sendEnquiryReport(
  ownerId: number,
  opts: { source: string } = { source: "manual" }
): Promise<{ sent: boolean; reason?: string }> {
  try {
    const db = await getDb();
    if (!db) return { sent: false, reason: "db_unavailable" };
    const [vs] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ownerId)).limit(1);
    const smtpPass = mailPassword(vs, "smtp");
    if (!vs?.smtpHost || !vs?.smtpUser || !smtpPass) {
      console.log(`[EnquiryReport:${opts.source}] owner ${ownerId} — SMTP not configured, skip`);
      return { sent: false, reason: "smtp_not_configured" };
    }
    const built = await buildReport(ownerId, vs);
    if (!built) return { sent: false, reason: "no_data" };

    const nodemailer = await import("nodemailer");
    const port = vs.smtpPort ?? 587;
    const secure = (vs.smtpSecure ?? 0) === 1 || port === 465;
    const transporter = nodemailer.default.createTransport({
      host: vs.smtpHost, port, secure,
      auth: { user: vs.smtpUser, pass: smtpPass },
      tls: smtpTls(),
      // A mail server that doesn't answer fails in seconds, not minutes.
      ...SMTP_TIMEOUTS,
    } as any);
    const fromName = vs.smtpFromName ?? vs.name ?? "VenueFlowHQ";
    const fromEmail = vs.smtpFromEmail ?? vs.smtpUser;
    const platformVenue = await isPlatformOwnerId(ownerId);
    const recipients = reportRecipients(vs.notificationEmail, { platformVenue, ownAddress: vs.smtpFromEmail || vs.smtpUser });
    if (recipients.length === 0) {
      console.log(`[EnquiryReport:${opts.source}] owner ${ownerId} — no notification email set, nothing sent`);
      return { sent: false, reason: "no_recipient" };
    }

    await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: recipients,
      subject: built.subject,
      html: built.html,
      text: built.text,
    });
    console.log(`[EnquiryReport:${opts.source}] owner ${ownerId} — sent to ${recipients.join(", ")}`);
    return { sent: true };
  } catch (err: any) {
    console.error(`[EnquiryReport:${opts.source}] owner ${ownerId} failed:`, err?.message ?? err);
    return { sent: false, reason: "exception" };
  }
}

// ── Weekly job ──────────────────────────────────────────────────────────────
// A background job (server/jobs.ts), so DISABLE_BACKGROUND_JOBS stops it like
// every other. Each venue gets its report once on the set weekday and hour in
// its own time zone. "Sent this week" is a data_updates row claimed before
// sending (one per venue and day), not memory: a deploy or restart inside the
// hour, or two servers running at once during one, can't send it twice.
const NZ = NZ_TZ;

/** The weekday ("mon"), hour and date ("YYYY-MM-DD") at `now` in `tz`. */
export function localClock(now: Date, tz: string): { weekday: string; hour: number; ymd: string } {
  let zone = tz || NZ;
  try { new Intl.DateTimeFormat("en-NZ", { timeZone: zone }); } catch { zone = NZ; }
  const parts = new Intl.DateTimeFormat("en-NZ", {
    timeZone: zone, weekday: "short", hour: "2-digit", hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const g = (t: string) => parts.find(p => p.type === t)?.value ?? "";
  return { weekday: g("weekday").slice(0, 3).toLowerCase(), hour: Number(g("hour")) % 24, ymd: `${g("year")}-${g("month")}-${g("day")}` };
}

/** Is it the report's weekday and hour where the venue is? */
export function reportDue(now: Date, tz: string, target = { weekday: "mon", hour: 8 }): { due: boolean; ymd: string } {
  const c = localClock(now, tz);
  return { due: c.weekday === target.weekday && c.hour === target.hour, ymd: c.ymd };
}

const reportKey = (ymd: string) => `weekly_report:${ymd}`;

/**
 * Take the right to send this venue's report for `ymd`. First claim wins; a
 * send that failed earlier can be claimed once more (by one caller).
 */
async function claimReport(ownerId: number, ymd: string): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const key = reportKey(ymd);
  const claimed = await db.insert(dataUpdates).values({ ownerId, key, summary: { state: "sending" } })
    .onConflictDoNothing().returning({ id: dataUpdates.id });
  if (claimed.length > 0) return true;
  const retried = await db.update(dataUpdates).set({ summary: { state: "sending" }, appliedAt: new Date() })
    .where(and(eq(dataUpdates.ownerId, ownerId), eq(dataUpdates.key, key), sql`${dataUpdates.summary}->>'state' = 'failed'`))
    .returning({ id: dataUpdates.id });
  return retried.length > 0;
}

async function recordReport(ownerId: number, ymd: string, state: "sent" | "skipped" | "failed", reason?: string) {
  const db = await getDb();
  if (!db) return;
  await db.update(dataUpdates).set({ summary: { state, ...(reason ? { reason } : {}) } })
    .where(and(eq(dataUpdates.ownerId, ownerId), eq(dataUpdates.key, reportKey(ymd))));
}

/** One pass: send every venue whose report is due now. Exported for tests. */
export async function runWeeklyReports(now: Date = new Date(), opts: { ownerIds?: number[] } = {}): Promise<{ sent: number[] }> {
  const sent: number[] = [];
  const target = {
    weekday: (process.env.REPORT_WEEKDAY || "Mon").slice(0, 3).toLowerCase(),
    hour: Number(process.env.REPORT_HOUR ?? 8),
  };
  const db = await getDb();
  if (!db) return { sent };
  const venues = await db.select({
    ownerId: venueSettings.ownerId, timezone: venueSettings.timezone,
    smtpHost: venueSettings.smtpHost, smtpUser: venueSettings.smtpUser, smtpPass: venueSettings.smtpPass,
  }).from(venueSettings);
  for (const vs of venues) {
    if (opts.ownerIds && !opts.ownerIds.includes(vs.ownerId)) continue;
    if (!vs.smtpHost || !vs.smtpUser || !vs.smtpPass) continue;
    const { due, ymd } = reportDue(now, vs.timezone || NZ, target);
    if (!due) continue;
    if (!(await claimReport(vs.ownerId, ymd))) continue;
    const r = await sendEnquiryReport(vs.ownerId, { source: "scheduler" });
    await recordReport(vs.ownerId, ymd, r.sent ? "sent" : r.reason === "exception" ? "failed" : "skipped", r.reason);
    if (r.sent) sent.push(vs.ownerId);
  }
  return { sent };
}

/** Every 15 minutes, so the hour is never missed; the claim keeps it to one send. */
export function registerEnquiryReportJob() {
  registerJob("weekly-report", 15 * 60_000, async () => { await runWeeklyReports(); }, 60_000);
}
