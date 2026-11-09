"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { ErrorState } from "@/components/error-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { homeFor } from "@/features/account/routes";
import { useMe } from "@/features/account/hooks";
import type { Role } from "@/lib/schemas/accounts";

/**
 * Client-side route guard. Not signed in -> /sign-in?next=...; no role yet -> /onboarding; wrong role -> that
 * role's home. The backend still enforces roles on every endpoint: this only decides what the UI shows.
 */
export function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const me = useMe();

  const redirectTo = me.isSuccess
    ? me.data === null
      ? `/sign-in?next=${encodeURIComponent(pathname)}`
      : me.data.role !== role
        ? homeFor(me.data.role)
        : null
    : null;

  useEffect(() => {
    if (redirectTo) router.replace(redirectTo);
  }, [redirectTo, router]);

  if (me.isError) return <ErrorState error={me.error} onRetry={() => me.refetch()} />;
  if (!me.isSuccess || redirectTo) return <PageSkeleton />;
  return <>{children}</>;
}
