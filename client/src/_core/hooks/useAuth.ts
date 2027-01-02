import { getLoginUrl } from "@/const";
import { endKeptPage, keptMe, subscribeKeptMe } from "@/lib/sessionExpiry";
import { trpc } from "@/lib/trpc";
import { meWhileKept } from "@shared/sessionExpiry";
import { TRPCClientError } from "@trpc/client";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

type UseAuthOptions = {
  redirectOnUnauthenticated?: boolean;
  redirectPath?: string;
};

export function useAuth(options?: UseAuthOptions) {
  const { redirectOnUnauthenticated = false, redirectPath = getLoginUrl() } =
    options ?? {};
  const utils = trpc.useUtils();

  const meQuery = trpc.auth.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  // Signed out while typing: keep showing the person until they sign in again (lib/sessionExpiry).
  const kept = useSyncExternalStore(subscribeKeptMe, keptMe) as NonNullable<typeof meQuery.data> | null;

  const logoutMutation = trpc.auth.logout.useMutation({
    onSuccess: () => {
      utils.auth.me.setData(undefined, { user: null, isTeamMember: false, isStaff: false, isPlatformOwner: false, canSeeWaitlist: false });
    },
  });

  const logout = useCallback(async () => {
    endKeptPage();
    try {
      await logoutMutation.mutateAsync();
    } catch (error: unknown) {
      if (
        error instanceof TRPCClientError &&
        error.data?.code === "UNAUTHORIZED"
      ) {
        return;
      }
      throw error;
    } finally {
      utils.auth.me.setData(undefined, { user: null, isTeamMember: false, isStaff: false, isPlatformOwner: false, canSeeWaitlist: false });
      await utils.auth.me.invalidate();
    }
  }, [logoutMutation, utils]);

  const state = useMemo(() => {
    const data = meWhileKept(meQuery.data, kept);
    const user = data?.user ?? null;
    const isTeamMember = data?.isTeamMember ?? false;
    const isStaff = data?.isStaff ?? false;
    const isPlatformOwner = data?.isPlatformOwner ?? false;
    const canSeeWaitlist = data?.canSeeWaitlist ?? false;
    try {
      localStorage.setItem(
        "manus-runtime-user-info",
        JSON.stringify(user)
      );
    } catch {
      // Safari private mode / storage-disabled environments throw on access.
      // Cached user info is best-effort only; tRPC remains the source of truth.
    }
    return {
      user,
      isTeamMember,
      isStaff,
      isPlatformOwner,
      canSeeWaitlist,
      loading: meQuery.isLoading || logoutMutation.isPending,
      error: meQuery.error ?? logoutMutation.error ?? null,
      isAuthenticated: Boolean(user),
    };
  }, [
    meQuery.data,
    kept,
    meQuery.error,
    meQuery.isLoading,
    logoutMutation.error,
    logoutMutation.isPending,
  ]);

  useEffect(() => {
    if (!redirectOnUnauthenticated) return;
    if (meQuery.isLoading || logoutMutation.isPending) return;
    if (state.user) return;
    if (typeof window === "undefined") return;
    if (window.location.pathname === redirectPath) return;

    window.location.href = redirectPath
  }, [
    redirectOnUnauthenticated,
    redirectPath,
    logoutMutation.isPending,
    meQuery.isLoading,
    state.user,
  ]);

  return {
    ...state,
    refresh: () => meQuery.refetch(),
    logout,
  };
}
