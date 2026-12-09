import { forwardRef, useState } from "react";
import { toast } from "sonner";
import { Copy, Download } from "lucide-react";

/**
 * Pieces shared by the sign-in page (/two-step) and the menu's Two-step
 * sign-in dialog: the QR code with its typed-in key, a code box, and the
 * backup codes shown once.
 */

export const TWO_STEP_APPS = "Google Authenticator, Microsoft Authenticator or 1Password";

const INPUT = "w-full px-3 py-2.5 min-h-[44px] rounded-[4px] border-[1.5px] border-[#e6dccb] text-base tracking-[0.2em] text-[#211d18] placeholder-[#7e7466] placeholder:tracking-normal focus:outline-none focus:ring-[3px] focus:ring-[#2f5488]/20 focus:border-[#2f5488] bg-white";
const LABEL = "block font-sans text-[12px] font-bold text-[#4a443b] mb-1.5";

/** "JBSW Y3DP EHPK 3PXP …": easier to type from the screen. */
export function groupKey(secret: string): string {
  return secret.replace(/(.{4})/g, "$1 ").trim();
}

export function QrSetup({ qrSvg, secret, account }: { qrSvg: string; secret: string; account: string }) {
  const [showKey, setShowKey] = useState(false);
  const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg)}`;
  return (
    <div className="space-y-3">
      <div className="flex justify-center">
        <img src={src} alt={`QR code to add VenueFlow (${account}) to your authenticator app`} width={192} height={192}
          className="w-48 h-48 bg-white p-2 rounded border border-[#e6dccb]" />
      </div>
      <p className="text-[13px] text-[#4a443b] text-center">
        It shows in the app as <b>VenueFlow</b> ({account}).
      </p>
      <div className="text-center">
        <button type="button" onClick={() => setShowKey(v => !v)} aria-expanded={showKey}
          className="text-[13px] font-semibold text-[#2f5488] underline underline-offset-2 min-h-[44px] px-2">
          {showKey ? "Hide the key" : "Can't scan it? Type a key instead"}
        </button>
      </div>
      {showKey && (
        <div className="rounded border border-[#e6dccb] bg-[#faf6ee] p-3 space-y-2">
          <p className="text-[13px] text-[#4a443b]">In the app, choose to enter a key. Account: <b>VenueFlow</b>. Key (time-based):</p>
          <p className="font-mono text-[15px] text-[#211d18] break-all select-all" aria-label="Key">{groupKey(secret)}</p>
          <button type="button" onClick={() => { void navigator.clipboard?.writeText(secret).then(() => toast.success("Key copied.")).catch(() => toast.error("Couldn't copy. Select the key and copy it.")); }}
            className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#2f5488] min-h-[44px]">
            <Copy className="w-4 h-4" aria-hidden="true" /> Copy the key
          </button>
        </div>
      )}
    </div>
  );
}

type CodeFieldProps = {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  /** A backup code (letters and numbers) rather than the app's 6 digits. */
  backup?: boolean;
  error?: string | null;
  help?: string;
  disabled?: boolean;
};

export const CodeField = forwardRef<HTMLInputElement, CodeFieldProps>(function CodeField({ id, label, value, onChange, backup, error, help, disabled }, ref) {
  const describedBy = [help ? `${id}-help` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <div>
      <label htmlFor={id} className={LABEL}>{label}</label>
      <input
        ref={ref}
        id={id}
        value={value}
        onChange={e => onChange(backup ? e.target.value.toUpperCase().slice(0, 12) : e.target.value.replace(/[^\d\s-]/g, "").slice(0, 7))}
        inputMode={backup ? "text" : "numeric"}
        autoComplete={backup ? "off" : "one-time-code"}
        autoCapitalize={backup ? "characters" : "off"}
        spellCheck={false}
        placeholder={backup ? "XXXX-XXXX" : "123456"}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        disabled={disabled}
        className={INPUT}
      />
      {help && <p id={`${id}-help`} className="text-[12px] text-[#6a6256] mt-1">{help}</p>}
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-[#a02b1f] bg-[#f9e3e0] rounded-[4px] px-3 py-2 mt-2">{error}</p>}
    </div>
  );
});

/** Backup codes, shown once: copy, download, and say they're saved. */
export function BackupCodes({ codes, continueLabel, onContinue }: { codes: string[]; continueLabel: string; onContinue: () => void }) {
  const [saved, setSaved] = useState(false);
  const text = `VenueFlow backup codes\nEach works once, if you can't use your phone.\n\n${codes.join("\n")}\n`;
  return (
    <div className="space-y-4">
      <p className="text-sm text-[#4a443b]">
        If you lose your phone, each of these codes signs you in once. Keep them somewhere safe and private: a password manager, or printed and put away. They won't be shown again.
      </p>
      <ol className="grid grid-cols-2 gap-x-4 gap-y-1.5 font-mono text-[15px] text-[#211d18] bg-[#faf6ee] border border-[#e6dccb] rounded p-3" aria-label="Backup codes">
        {codes.map(c => <li key={c} className="list-none">{c}</li>)}
      </ol>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => { void navigator.clipboard?.writeText(text).then(() => toast.success("Backup codes copied.")).catch(() => toast.error("Couldn't copy. Download them instead.")); }}
          className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-[6px] border-[1.5px] border-[#e6dccb] text-sm font-semibold text-[#2f5488] hover:bg-[#faf6ee]">
          <Copy className="w-4 h-4" aria-hidden="true" /> Copy
        </button>
        <button type="button" onClick={() => {
          const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
          const a = document.createElement("a");
          a.href = url; a.download = "venueflow-backup-codes.txt";
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}
          className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-[6px] border-[1.5px] border-[#e6dccb] text-sm font-semibold text-[#2f5488] hover:bg-[#faf6ee]">
          <Download className="w-4 h-4" aria-hidden="true" /> Download
        </button>
      </div>
      <label className="flex items-start gap-3 min-h-[44px] py-1 cursor-pointer text-sm text-[#211d18]">
        <input type="checkbox" checked={saved} onChange={e => setSaved(e.target.checked)} className="w-5 h-5 mt-0.5 accent-[#2f5488] flex-shrink-0" />
        I've saved these codes somewhere safe
      </label>
      <button type="button" onClick={() => { if (saved) onContinue(); else toast.error("Tick the box once you've saved the codes."); }}
        aria-disabled={!saved || undefined}
        className={`w-full bg-[#2f5488] text-white font-sans font-bold py-2.5 min-h-[44px] rounded-[6px] text-sm transition ${saved ? "hover:bg-[#25426c]" : "opacity-50 cursor-not-allowed"}`}>
        {continueLabel}
      </button>
    </div>
  );
}
