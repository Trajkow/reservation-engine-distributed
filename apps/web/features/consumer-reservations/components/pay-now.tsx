"use client";

import { CreditCard, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/money";
import type { ConsumerReservation } from "@/lib/schemas/reservations";
import { useReservationPayment } from "../hooks";

/**
 * Payment step of a PENDING PAY_UPFRONT hold: amount, then a Pay now pill that leaves for the provider's checkout page.
 * The payment is created asynchronously (reservation.held event), so it shows "Preparing payment…" until it exists.
 */
export function PayNow({ reservation: r }: { reservation: ConsumerReservation }) {
  const payment = useReservationPayment(r.id, true);
  const ready = payment.data?.status === "PENDING" && !!payment.data.checkoutUrl;
  const amount = payment.data ? formatMoney(payment.data.amount, payment.data.currency) : formatMoney(r.price, r.currency);

  return (
    <div className="flex flex-col gap-2 rounded-2xl bg-muted/60 p-4">
      <p className="text-subhead text-foreground/80">
        Amount due: <span className="font-semibold tabular-nums">{amount}</span>. Pay to keep this time.
      </p>
      {ready ? (
        <div>
          <Button onClick={() => window.location.assign(payment.data!.checkoutUrl!)}>
            <CreditCard aria-hidden /> Pay now
          </Button>
        </div>
      ) : payment.data?.status === "SUCCEEDED" ? (
        <p role="status" className="flex items-center gap-2 text-subhead text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Payment received, confirming…
        </p>
      ) : (
        <p role="status" className="flex items-center gap-2 text-subhead text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Preparing payment…
        </p>
      )}
    </div>
  );
}
