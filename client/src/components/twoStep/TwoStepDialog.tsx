import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { ShieldCheck } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { BackupCodes, CodeField, QrSetup, TWO_STEP_APPS } from "./TwoStepParts";

/**
 * The menu's "Two-step sign-in": your own login's status, set up on a new
 * phone, new backup codes, turn it on (or off, where it isn't required), and
 * sign out on every other device. server/auth/twoStepRouter.ts.
 */

type View =
  | { kind: "home" }
  | { kind: "phone"; qrSvg: string; secret: string; account: string }
  | { kind: "codes" }
  | { kind: "off" }
  | { kind: "saved"; codes: string[] };

const BTN = "inline-flex items-center justify-center min-h-[44px] px-4 rounded-[6px] text-sm font-semibold transition disabled:opacity-50";
const PRIMARY = `${BTN} bg-[#2f5488] text-white hover:bg-[#25426c]`;
const SECONDARY = `${BTN} border-[1.5px] border-[#e6dccb] text-[#2f5488] hover:bg-[#faf6ee]`;

export function TwoStepButton({ className, iconColor }: { className?: string; iconColor?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="Two-step sign-in" title="Two-step sign-in" className={className}>
        <ShieldCheck className="w-4 h-4" aria-hidden="true" style={iconColor ? { color: iconColor } : undefined} />
      </button>
      <TwoStepDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

export function TwoStepDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const uid = useId();
  const utils = trpc.useUtils();
  const confirm = useConfirm();
  const status = trpc.twoStep.status.useQuery(undefined, { enabled: open });
  const [view, setView] = useState<View>({ kind: "home" });
  const [code, setCode] = useState("");
  const [current, setCurrent] = useState("");
  const [error, setError] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const currentRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (!open) { setView({ kind: "home" }); setCode(""); setCurrent(""); setError(null); } }, [open]);
  useEffect(() => { setCode(""); setCurrent(""); setError(null); }, [view.kind]);

  const fail = (e: { message?: string }) => {
    setError(e.message || "That didn't work. Try again.");
    requestAnimationFrame(() => (on && view.kind === "phone" ? currentRef : codeRef).current?.focus());
  };
  const begin = trpc.twoStep.begin.useMutation({
    onSuccess: (r) => { if (r) setView({ kind: "phone", qrSvg: r.qrSvg, secret: r.secret, account: r.account }); },
    onError: (e) => toast.error(e.message || "Couldn't start. Try again."),
  });
  const finish = trpc.twoStep.finish.useMutation({
    onSuccess: (r) => { utils.twoStep.status.invalidate(); if (r) setView({ kind: "saved", codes: r.backupCodes }); },
    onError: fail,
  });
  const newCodes = trpc.twoStep.newBackupCodes.useMutation({
    onSuccess: (r) => { utils.twoStep.status.invalidate(); if (r) setView({ kind: "saved", codes: r.backupCodes }); },
    onError: fail,
  });
  const turnOff = trpc.twoStep.turnOff.useMutation({
    onSuccess: () => { utils.twoStep.status.invalidate(); toast.success("Two-step sign-in is off."); setView({ kind: "home" }); },
    onError: fail,
  });
  const everywhere = trpc.twoStep.signOutEverywhere.useMutation({
    onSuccess: () => toast.success("Signed out on every other device. This one stays signed in."),
    onError: (e) => toast.error(e.message || "Couldn't sign out the other devices. Try again."),
  });

  const s = status.data;
  const on = !!s?.on;
  const busy = begin.isPending || finish.isPending || newCodes.isPending || turnOff.isPending;

  const need = (value: string, what: string, ref: React.RefObject<HTMLInputElement | null>) => {
    if (value.trim()) return true;
    setError(`Enter ${what}.`);
    ref.current?.focus();
    return false;
  };

  let body: React.ReactNode;
  if (status.isLoading || !s) {
    body = <p className="text-sm text-[#6a6256]" role="status">{status.isError ? "Couldn't load. Close and try again." : "Loading…"}</p>;
  } else if (view.kind === "saved") {
    body = <BackupCodes codes={view.codes} continueLabel="Done" onContinue={() => setView({ kind: "home" })} />;
  } else if (view.kind === "phone") {
    body = (
      <form noValidate className="space-y-4" onSubmit={e => {
        e.preventDefault();
        if (finish.isPending) return;
        setError(null);
        if (on && !need(current, "a code from your current app (or a backup code)", currentRef)) return;
        if (!need(code, "the code from the new app", codeRef)) return;
        finish.mutate({ code: code.trim(), ...(on ? { currentCode: current.trim() } : {}) });
      }}>
        <p className="text-sm text-[#211d18]">On the {on ? "new " : ""}phone, open an authenticator app ({TWO_STEP_APPS}), add an account and scan this.</p>
        <QrSetup qrSvg={view.qrSvg} secret={view.secret} account={view.account} />
        {on && (
          <CodeField ref={currentRef} id={`${uid}-current`} label="Code from your current app (or a backup code)" value={current}
            backup={/[A-Za-z]/.test(current)} onChange={v => { setCurrent(v); setError(null); }}
            help="Proves it's you before the new phone takes over." />
        )}
        <CodeField ref={codeRef} id={`${uid}-new`} label={on ? "Code from the new app" : "Code from the app"} value={code}
          onChange={v => { setCode(v); setError(null); }} error={error} />
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className={PRIMARY}>{finish.isPending ? "Checking…" : on ? "Move to this phone" : "Turn on"}</button>
          <button type="button" onClick={() => setView({ kind: "home" })} className={SECONDARY}>Cancel</button>
        </div>
      </form>
    );
  } else if (view.kind === "codes" || view.kind === "off") {
    const forOff = view.kind === "off";
    body = (
      <form noValidate className="space-y-4" onSubmit={e => {
        e.preventDefault();
        if (busy) return;
        setError(null);
        if (!need(code, "a code from your app (or a backup code)", codeRef)) return;
        (forOff ? turnOff : newCodes).mutate({ code: code.trim() });
      }}>
        <p className="text-sm text-[#211d18]">
          {forOff ? "Your login will go back to needing only the password." : "Your old backup codes stop working and you get 10 new ones."}
        </p>
        <CodeField ref={codeRef} id={`${uid}-code`} label="Code from your app (or a backup code)" value={code}
          backup={/[A-Za-z]/.test(code)} onChange={v => { setCode(v); setError(null); }} error={error} />
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className={forOff ? `${BTN} bg-[#a02b1f] text-white hover:bg-[#82231a]` : PRIMARY}>
            {busy ? "Checking…" : forOff ? "Turn off" : "Make new backup codes"}
          </button>
          <button type="button" onClick={() => setView({ kind: "home" })} className={SECONDARY}>Cancel</button>
        </div>
      </form>
    );
  } else {
    body = (
      <div className="space-y-4">
        <p className="text-sm text-[#211d18]" role="status">
          {on
            ? <>On{s.setUpAt ? ` since ${new Date(s.setUpAt).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" })}` : ""}. {s.backupCodesLeft} backup code{s.backupCodesLeft === 1 ? "" : "s"} left.</>
            : <>Off. Your login only needs its password.</>}
        </p>
        {on && s.backupCodesLeft <= 3 && (
          <p className="text-[13px] text-amber-950 bg-amber-50 border border-amber-300 rounded px-3 py-2">
            {s.backupCodesLeft === 0 ? "You have no backup codes left." : "You're running low on backup codes."} Make new ones so a lost phone doesn't lock you out.
          </p>
        )}
        <div className="flex flex-col gap-2">
          <button type="button" onClick={() => begin.mutate()} disabled={busy} className={PRIMARY}>
            {begin.isPending ? "Getting a QR code…" : on ? "Set up on a new phone" : "Turn on two-step sign-in"}
          </button>
          {on && <button type="button" onClick={() => setView({ kind: "codes" })} className={SECONDARY}>Make new backup codes</button>}
          {on && !s.required && <button type="button" onClick={() => setView({ kind: "off" })} className={SECONDARY}>Turn off</button>}
          <button type="button" disabled={everywhere.isPending} className={SECONDARY} onClick={async () => {
            if (await confirm({
              title: "Sign out on every other device?",
              description: "Any phone or computer signed in to your login is signed out, including one someone else may be using. This one stays signed in.",
              confirmLabel: "Sign out the others",
            })) everywhere.mutate();
          }}>
            {everywhere.isPending ? "Signing out…" : "Sign out on all other devices"}
          </button>
        </div>
        {s.required && <p className="text-[12px] text-[#6a6256]">Your login must use two-step sign-in. If you lose your phone, use a backup code to sign in, then set up a new phone here.</p>}
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto bg-[#fffdf9]">
        <DialogHeader>
          <DialogTitle className="font-serif text-2xl font-semibold text-[#211d18]">
            {view.kind === "saved" ? "Save your backup codes" : view.kind === "phone" ? (on ? "Set up on a new phone" : "Turn on two-step sign-in") : view.kind === "codes" ? "New backup codes" : view.kind === "off" ? "Turn off two-step sign-in" : "Two-step sign-in"}
          </DialogTitle>
          <DialogDescription className="text-[#6a6256]">
            {s?.account ? `For ${s.account}. ` : ""}A code from your phone after your password, so a stolen password isn't enough.
          </DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}
