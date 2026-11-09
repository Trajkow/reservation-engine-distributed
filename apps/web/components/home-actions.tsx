"use client";

import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/features/account/hooks";

export function HomeActions() {
  const me = useMe();
  if (me.isPending) return <Skeleton className="h-11 w-72 rounded-full" />;

  const account = me.data;
  return (
    <div className="flex flex-wrap justify-center gap-3">
      <Link href="/providers" className={buttonVariants({ size: "lg" })}>
        Find a provider
      </Link>
      {!account ? (
        <Link href="/sign-up" className={buttonVariants({ size: "lg", variant: "glass" })}>
          Offer your services
        </Link>
      ) : account.role === "PROVIDER" ? (
        <Link href="/dashboard" className={buttonVariants({ size: "lg", variant: "glass" })}>
          Go to your dashboard
        </Link>
      ) : account.role === "CONSUMER" ? (
        <Link href="/me/reservations" className={buttonVariants({ size: "lg", variant: "glass" })}>
          My reservations
        </Link>
      ) : account.role === null ? (
        <Link href="/onboarding" className={buttonVariants({ size: "lg", variant: "glass" })}>
          Finish setting up
        </Link>
      ) : null}
    </div>
  );
}
