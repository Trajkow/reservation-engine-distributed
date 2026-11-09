"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { useFetchMe, useMe } from "@/features/account/hooks";
import { homeFor, safeNext } from "@/features/account/routes";
import type { Me } from "@/lib/schemas/accounts";

function destination(me: Me, next: string | null) {
  // Without a role the only useful place is onboarding; otherwise honour ?next=.
  return me.role === null ? homeFor(null) : (safeNext(next) ?? homeFor(me.role));
}

/** Routes to the right page after sign-in/up, and bounces already-signed-in visitors away from auth pages. */
export function useAfterAuth() {
  const router = useRouter();
  const next = useSearchParams().get("next");
  const me = useMe();
  const fetchMe = useFetchMe();

  useEffect(() => {
    if (me.data) router.replace(destination(me.data, next));
  }, [me.data, next, router]);

  return async function continueAfterAuth() {
    const fresh = await fetchMe();
    router.replace(fresh ? destination(fresh, next) : "/sign-in");
  };
}
