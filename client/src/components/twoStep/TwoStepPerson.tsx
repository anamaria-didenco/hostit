import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useConfirm } from "@/components/ui/confirm-dialog";

/**
 * Settings → Team: whether each login or team link has two-step sign-in on,
 * and the owner's reset for someone who lost their phone (their two-step is
 * removed and they're signed out everywhere; they set it up again next time).
 */

type Kind = "login" | "team";

function useOn(kind: Kind, id: number) {
  const { data } = trpc.twoStep.people.useQuery(undefined, { staleTime: 30_000 });
  return { loaded: !!data, on: !!data?.some(p => p.kind === kind && p.id === id) };
}

export function TwoStepBadge({ kind, id, required }: { kind: Kind; id: number; required: boolean }) {
  const { loaded, on } = useOn(kind, id);
  if (!loaded) return null;
  if (on) return <span className="font-bebas tracking-widest text-[11px] px-1.5 py-0.5 rounded bg-green-100 text-green-900">TWO-STEP ON</span>;
  if (required) return <span className="font-bebas tracking-widest text-[11px] px-1.5 py-0.5 rounded bg-stone-100 text-stone-700" title="Asked to set it up at their next sign-in">TWO-STEP AT NEXT SIGN-IN</span>;
  return null;
}

export function TwoStepResetButton({ kind, id, name }: { kind: Kind; id: number; name: string }) {
  const { on } = useOn(kind, id);
  const utils = trpc.useUtils();
  const confirm = useConfirm();
  const reset = trpc.twoStep.resetFor.useMutation({
    onSuccess: () => {
      utils.twoStep.people.invalidate();
      toast.success(`${name}'s two-step sign-in is reset. They're signed out and set it up again when they next sign in.`);
    },
    onError: (e) => toast.error(e.message || "Couldn't reset. Try again."),
  });
  if (!on) return null;
  return (
    <button type="button" disabled={reset.isPending}
      onClick={async () => {
        if (await confirm({
          title: `Reset ${name}'s two-step sign-in?`,
          description: "For a lost or replaced phone. They're signed out everywhere, and set up their authenticator app again the next time they sign in.",
          confirmLabel: "Reset",
          tone: "destructive",
        })) reset.mutate({ kind, id });
      }}
      className="font-bebas tracking-widest text-[11px] px-3 py-1.5 min-h-[32px] border border-gold/30 text-ink/70 hover:bg-linen disabled:opacity-50">
      {reset.isPending ? "RESETTING…" : "RESET TWO-STEP"}
    </button>
  );
}
