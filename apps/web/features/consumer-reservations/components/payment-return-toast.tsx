"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";
import { toast } from "sonner";

/** MockPay (the payment service) sends the browser back with `?paid=<id>` or `?declined=<id>`: toast once, then clean the URL. */
function Inner() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const paid = params.get("paid");
  const declined = params.get("declined");

  useEffect(() => {
    if (!paid && !declined) return;
    if (paid) toast.success("Payment received. Confirming your reservation…");
    else toast.error("Payment declined. Your reservation was not paid for and the time is free again.");
    router.replace(pathname);
  }, [paid, declined, pathname, router]);

  return null;
}

export function PaymentReturnToast() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
