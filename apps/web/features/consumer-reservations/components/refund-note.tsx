"use client";

import { RotateCcw } from "lucide-react";
import { formatMoney } from "@/lib/money";
import type { ConsumerReservation } from "@/lib/schemas/reservations";
import { useReservationPayment } from "../hooks";

/**
 * A cancelled PAY_UPFRONT booking: if money was captured it is refunded in full (payment.refunded event), shown as
 * "Refunded". Between the cancel and the refund the payment is still SUCCEEDED ("Refund on its way").
 */
export function RefundNote({ reservation: r }: { reservation: ConsumerReservation }) {
  const payment = useReservationPayment(r.id, true);
  const p = payment.data;
  if (!p) return null;
  if (p.status === "REFUNDED") {
    return (
      <p role="status" className="flex items-center gap-2 text-subhead text-muted-foreground">
        <RotateCcw className="size-4" aria-hidden /> Refunded {formatMoney(p.amount, p.currency)}
      </p>
    );
  }
  if (p.status === "SUCCEEDED") {
    return (
      <p role="status" className="flex items-center gap-2 text-subhead text-muted-foreground">
        <RotateCcw className="size-4" aria-hidden /> Refund on its way
      </p>
    );
  }
  return null;
}
