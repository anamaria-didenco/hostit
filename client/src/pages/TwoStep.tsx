import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { BackupCodes, CodeField, QrSetup, TWO_STEP_APPS } from "@/components/twoStep/TwoStepParts";

/**
 * /two-step: the second step of signing in, after the password (or a team
 * access link). Either sets up an authenticator app (first time) or asks for
 * its code. The session only starts once the code is right
 * (server/auth/twoStepRoutes.ts).
 */

type State =
  | { kind: "loading" }
  | { kind: "expired"; message: string }
  | { kind: "setup"; account: string; qr: { qrSvg: string; secret: string } | null }
  | { kind: "verify"; account: string; backupCodesLeft: number }
  | { kind: "codes"; codes: string[] };

/** Where to go after: the welcome screen for a new account, else the dashboard. */
function nextPath(): string {
  const next = new URLSearchParams(window.location.search).get("next");
  return next === "/welcome" ? "/welcome" : "/dashboard";
}

async function post(path: string, body: unknown) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "include" });
  let data: any = {};
  try { data = await res.json(); } catch { /* no body */ }
  return { ok: res.ok, status: res.status, data };
}

export default function TwoStep() {
  const [, navigate] = useLocation();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [useBackup, setUseBackup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/auth/two-step", { credentials: "include" })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!alive) return;
        if (!res.ok) { setState({ kind: "expired", message: data.error ?? "Your sign-in timed out. Sign in again." }); return; }
        setState(data.stage === "verify"
          ? { kind: "verify", account: data.account, backupCodesLeft: data.backupCodesLeft ?? 0 }
          : { kind: "setup", account: data.account, qr: null });
      })
      .catch(() => { if (alive) setState({ kind: "expired", message: "Network error. Check your connection and sign in again." }); });
    return () => { alive = false; };
  }, []);

  // Each new step starts at its heading (screen readers hear where they are).
  useEffect(() => { if (state.kind !== "loading") headingRef.current?.focus(); }, [state.kind]);

  const failed = (data: any, status: number) => {
    if (status === 401) { setState({ kind: "expired", message: data.error ?? "Your sign-in timed out. Sign in again." }); return; }
    setError(data.error ?? "That didn't work. Try again.");
    setCode("");
    requestAnimationFrame(() => codeRef.current?.focus());
  };

  const showQr = async () => {
    if (busy || state.kind !== "setup") return;
    setBusy(true); setError(null);
    try {
      const r = await post("/api/auth/two-step/setup", {});
      if (!r.ok) {
        if (r.data.code === "already_on") { setState({ kind: "verify", account: state.account, backupCodesLeft: 0 }); return; }
        failed(r.data, r.status); return;
      }
      setState({ ...state, qr: { qrSvg: r.data.qrSvg, secret: r.data.secret } });
    } catch { setError("Network error. Try again."); } finally { setBusy(false); }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    const typed = code.trim();
    if (!typed) { setError(useBackup ? "Enter one of your backup codes." : "Enter the 6-digit code from your app."); codeRef.current?.focus(); return; }
    setBusy(true);
    try {
      if (state.kind === "setup") {
        const r = await post("/api/auth/two-step/confirm", { code: typed });
        if (!r.ok) { failed(r.data, r.status); return; }
        setState({ kind: "codes", codes: r.data.backupCodes });
        return;
      }
      const r = await post("/api/auth/two-step/verify", { code: typed });
      if (!r.ok) { failed(r.data, r.status); return; }
      if (r.data.usedBackupCode) {
        const left = r.data.backupCodesLeft ?? 0;
        toast.warning(left <= 3
          ? `That backup code is now used. ${left === 0 ? "You have none left" : `${left} left`}: make new ones in the menu → Two-step sign-in.`
          : `That backup code is now used. ${left} left.`, { duration: 10_000 });
      }
      navigate(nextPath());
    } catch { setError("Network error. Try again."); } finally { setBusy(false); }
  };

  const cancel = async () => {
    await post("/api/auth/two-step/cancel", {}).catch(() => {});
    navigate("/login");
  };

  const shell = (title: string, sub: React.ReactNode, body: React.ReactNode) => (
    <div role="main" className="min-h-screen bg-[#fffdf9] flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="text-center mb-6">
          <div className="flex items-center justify-center mb-4">
            <img src="/logo-icon.png" alt="VenueFlow" className="h-12 w-auto" />
          </div>
          <div className="font-sans text-[10px] font-extrabold uppercase tracking-[0.32em] text-[#2f5488] mb-2">Two-step sign-in</div>
          <h1 ref={headingRef} tabIndex={-1} className="font-serif text-3xl font-semibold tracking-[-0.01em] text-[#211d18] focus:outline-none">{title}</h1>
          {sub && <p className="text-[#6a6256] text-sm mt-2">{sub}</p>}
        </div>
        <div className="bg-[#fffdf9] rounded-lg border-[1.5px] border-[#e6dccb] p-6 space-y-4">{body}</div>
      </div>
    </div>
  );

  const primary = "w-full bg-[#2f5488] text-white font-sans font-bold py-2.5 min-h-[44px] rounded-[6px] text-sm hover:bg-[#25426c] transition disabled:opacity-50 disabled:cursor-not-allowed";
  const cancelLink = (
    <button type="button" onClick={cancel} className="w-full text-center text-sm text-[#6a6256] underline underline-offset-2 min-h-[44px]">
      Cancel and go back to sign in
    </button>
  );

  if (state.kind === "loading") {
    return shell("One moment…", null, <p className="text-sm text-[#6a6256]" role="status">Loading…</p>);
  }

  if (state.kind === "expired") {
    return shell("Sign in again", null, (
      <>
        <p className="text-sm text-[#211d18]" role="alert">{state.message}</p>
        <Link href="/login" className={`${primary} flex items-center justify-center`}>Go to sign in</Link>
      </>
    ));
  }

  if (state.kind === "codes") {
    return shell("Save your backup codes", "Two-step sign-in is on.", (
      <BackupCodes codes={state.codes} continueLabel="Continue to VenueFlow" onContinue={() => navigate(nextPath())} />
    ));
  }

  if (state.kind === "setup") {
    return shell("Set up two-step sign-in",
      "VenueFlow now asks for a code from your phone when you sign in, so a stolen password isn't enough to get in.",
      <>
        <ol className="space-y-3 text-sm text-[#211d18] list-decimal pl-5">
          <li>On your phone, install an authenticator app: {TWO_STEP_APPS}.</li>
          <li>In the app, add an account and scan the QR code.</li>
          <li>Enter the 6-digit code the app shows.</li>
        </ol>
        {state.qr ? (
          <form onSubmit={submit} noValidate className="space-y-4">
            <QrSetup qrSvg={state.qr.qrSvg} secret={state.qr.secret} account={state.account} />
            <CodeField ref={codeRef} id="two-step-code" label="Code from the app" value={code} onChange={v => { setCode(v); setError(null); }}
              error={error} help="It changes every 30 seconds. Any code still showing works." />
            <button type="submit" disabled={busy} className={primary}>{busy ? "Checking…" : "Turn on two-step sign-in"}</button>
          </form>
        ) : (
          <>
            {error && <p role="alert" className="text-sm text-[#a02b1f] bg-[#f9e3e0] rounded-[4px] px-3 py-2">{error}</p>}
            <button type="button" onClick={showQr} disabled={busy} className={primary}>{busy ? "Getting it ready…" : "Show the QR code"}</button>
          </>
        )}
        {cancelLink}
      </>
    );
  }

  return shell("Enter your code",
    useBackup ? "Type one of the backup codes you saved. Each works once." : "Open your authenticator app and enter the 6-digit code for VenueFlow.",
    <form onSubmit={submit} noValidate className="space-y-4">
      <CodeField ref={codeRef} id="two-step-code" label={useBackup ? "Backup code" : "Code from the app"} value={code} backup={useBackup}
        onChange={v => { setCode(v); setError(null); }} error={error} />
      <button type="submit" disabled={busy} className={primary}>{busy ? "Checking…" : "Sign in"}</button>
      <button type="button" onClick={() => { setUseBackup(b => !b); setCode(""); setError(null); requestAnimationFrame(() => codeRef.current?.focus()); }}
        className="w-full text-center text-sm font-semibold text-[#2f5488] underline underline-offset-2 min-h-[44px]">
        {useBackup ? "Use the code from my app instead" : "Lost your phone? Use a backup code"}
      </button>
      {useBackup && state.backupCodesLeft === 0 && (
        <p className="text-[12px] text-[#6a6256]">No backup codes left? Ask the venue owner to reset your two-step sign-in.</p>
      )}
      {cancelLink}
    </form>
  );
}
