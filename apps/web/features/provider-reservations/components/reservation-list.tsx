"use client";

import { Ellipsis } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toastError } from "@/lib/error-messages";
import { formatMoney } from "@/lib/money";
import type { ProviderReservation } from "@/lib/schemas/reservations";
import { formatClock, formatDate, formatInstant, todayIn, zonedParts } from "@/lib/time";
import { useNow } from "@/lib/use-now";
import { useConfirmReservation, useNoShow, useProviderCancel } from "../hooks";

/** Confirm, no-show and cancel for provider reservations, with the cancel confirmation dialog. */
export function useReservationActions(tz: string) {
  const confirm = useConfirmReservation();
  const noShow = useNoShow();
  const cancel = useProviderCancel();
  const [cancelling, setCancelling] = useState<ProviderReservation | null>(null);

  async function run(action: () => Promise<unknown>, success: string) {
    try {
      await action();
      toast.success(success);
    } catch (err) {
      toastError(err);
    }
  }

  async function confirmCancel() {
    if (!cancelling) return;
    await run(() => cancel.mutateAsync(cancelling.id), "Reservation cancelled");
    setCancelling(null);
  }

  const dialog: ReactNode = (
    <ConfirmDialog
      open={!!cancelling}
      onOpenChange={(o) => !o && setCancelling(null)}
      title="Cancel this reservation?"
      description={
        cancelling ? `${cancelling.consumer.name}'s reservation on ${formatInstant(cancelling.startAt, tz)} will be cancelled. This cannot be undone.` : ""
      }
      confirmLabel="Cancel reservation"
      destructive
      pending={cancel.isPending}
      onConfirm={confirmCancel}
    />
  );

  return {
    confirm: (r: ProviderReservation) => run(() => confirm.mutateAsync(r.id), "Reservation confirmed"),
    markNoShow: (r: ProviderReservation) => run(() => noShow.mutateAsync(r.id), "Marked as no-show"),
    requestCancel: (r: ProviderReservation) => setCancelling(r),
    confirming: confirm.isPending,
    markingNoShow: noShow.isPending,
    dialog,
  };
}
export type ReservationActions = ReturnType<typeof useReservationActions>;

/** One reservation as a row of an inset grouped list. `inlineConfirm` shows a Confirm pill for PENDING rows. */
export function ReservationRow({
  reservation: r,
  tz,
  now,
  actions,
  inlineConfirm,
}: {
  reservation: ProviderReservation;
  tz: string;
  now: number;
  actions: ReservationActions;
  inlineConfirm?: boolean;
}) {
  const started = Date.parse(r.startAt) <= now;
  // PAY_UPFRONT holds are confirmed by the payment, never by the provider.
  const awaitingPayment = r.status === "PENDING" && r.paymentMode === "PAY_UPFRONT";
  const canConfirm = r.status === "PENDING" && !awaitingPayment;
  const canNoShow = r.status === "CONFIRMED" && started;
  const canCancel = r.status === "PENDING" || r.status === "CONFIRMED";
  const menuConfirm = canConfirm && !inlineConfirm;
  const hasMenu = menuConfirm || canNoShow || canCancel;

  return (
    <li className="flex items-center gap-3 px-4 py-3.5">
      <div className="w-[4.5rem] shrink-0 tabular-nums">
        <p className="text-headline">{formatClock(r.startAt, tz)}</p>
        <p className="text-footnote text-muted-foreground">{formatClock(r.endAt, tz)}</p>
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-headline">{r.consumer.name}</p>
        <p className="truncate text-subhead text-muted-foreground">
          {r.services.map((s) => s.title).join(", ")} &middot; {formatMoney(r.price, r.currency)}
        </p>
        {r.status === "PENDING" && r.expiresAt ? (
          <p className="truncate text-footnote text-warning">
            {awaitingPayment ? "Awaiting payment until" : "Hold until"} {formatInstant(r.expiresAt, tz)}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1.5 sm:flex-row sm:items-center sm:gap-2">
        <StatusBadge status={r.status} />
        <div className="flex items-center gap-1">
          {inlineConfirm && canConfirm ? (
            <Button size="sm" disabled={actions.confirming} onClick={() => actions.confirm(r)}>
              Confirm
            </Button>
          ) : null}
          {hasMenu ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button variant="ghost" size="icon-sm" aria-label={`Actions for ${r.consumer.name}`} />}
              >
                <Ellipsis aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={6} className="min-w-44">
                {menuConfirm ? (
                  <DropdownMenuItem disabled={actions.confirming} onClick={() => actions.confirm(r)}>
                    Confirm
                  </DropdownMenuItem>
                ) : null}
                {canNoShow ? (
                  <DropdownMenuItem disabled={actions.markingNoShow} onClick={() => actions.markNoShow(r)}>
                    No-show
                  </DropdownMenuItem>
                ) : null}
                {canCancel ? (
                  <DropdownMenuItem variant="destructive" onClick={() => actions.requestCancel(r)}>
                    Cancel reservation
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>
    </li>
  );
}

export const groupedListClass = "divide-y divide-hairline overflow-hidden rounded-[22px] bg-card ring-1 ring-border";

/** Rows grouped by day in the provider's zone, each group under a sticky day header. */
export function ReservationGroups({
  rows,
  tz,
  actions,
  inlineConfirm,
}: {
  rows: ProviderReservation[];
  tz: string;
  actions: ReservationActions;
  inlineConfirm?: boolean;
}) {
  const now = useNow();
  const today = todayIn(tz);
  const groups: { date: string; rows: ProviderReservation[] }[] = [];
  for (const r of rows) {
    const date = zonedParts(r.startAt, tz).date;
    const last = groups[groups.length - 1];
    if (last && last.date === date) last.rows.push(r);
    else groups.push({ date, rows: [r] });
  }

  return (
    <div className="flex flex-col gap-2">
      {groups.map((g) => (
        <section key={g.date} aria-label={formatDate(g.date, { weekday: "long", month: "long", day: "numeric" })}>
          {/* The header band is transparent so only the pill covers rows scrolling underneath. */}
          <div className="pointer-events-none sticky top-[var(--sticky-top)] z-10 py-2">
            <h3 className="pointer-events-auto inline-flex items-center rounded-full bg-card px-3 py-1 text-footnote font-semibold text-foreground ring-1 ring-border">
              {g.date === today ? "Today" : formatDate(g.date, { weekday: "long", month: "short", day: "numeric" })}
              {g.date === today ? (
                <span className="ml-1.5 font-normal text-muted-foreground">
                  {formatDate(g.date, { month: "short", day: "numeric" })}
                </span>
              ) : null}
            </h3>
          </div>
          <ul className={groupedListClass}>
            {g.rows.map((r) => (
              <ReservationRow key={r.id} reservation={r} tz={tz} now={now} actions={actions} inlineConfirm={inlineConfirm} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
