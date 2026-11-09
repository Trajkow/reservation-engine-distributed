"use client";

import { Star } from "lucide-react";
import { notFound } from "next/navigation";
import { useMemo } from "react";
import { ErrorState } from "@/components/error-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { InitialsTile } from "@/components/initials-tile";
import { Stars } from "@/components/stars";
import { Checkbox } from "@/components/ui/checkbox";
import { BookingPanel } from "@/features/booking/components/booking-panel";
import { useBookingStore } from "@/features/booking/store";
import { ApiError } from "@/lib/api";
import { formatMoney } from "@/lib/money";
import { formatInstant } from "@/lib/time";
import { useProviderPage, useProviderRatings } from "../hooks";

const MAX_SERVICES = 5;

export function ProviderPage({ slug }: { slug: string }) {
  const page = useProviderPage(slug);
  const ratings = useProviderRatings(slug);
  const storeSlug = useBookingStore((s) => s.providerSlug);
  const storeIds = useBookingStore((s) => s.serviceIds);
  const setServices = useBookingStore((s) => s.setServices);

  // A selection made for another provider does not carry over.
  const selectedIds = useMemo(() => (storeSlug === slug ? storeIds : []), [storeSlug, storeIds, slug]);

  if (page.isError) {
    if (page.error instanceof ApiError && page.error.status === 404) notFound();
    return <ErrorState error={page.error} onRetry={() => page.refetch()} />;
  }
  if (!page.data) return <PageSkeleton />;

  const provider = page.data;
  const selected = provider.services.filter((s) => selectedIds.includes(s.id));
  // The backend rejects mixed currencies (422 MIXED_CURRENCY), so lock the other currency once something is chosen.
  const selectedCurrency = selected[0]?.currency ?? null;

  function toggle(id: string, on: boolean) {
    if (on && selectedIds.length >= MAX_SERVICES) return;
    setServices(slug, on ? [...selectedIds, id] : selectedIds.filter((x) => x !== id));
  }

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:gap-6">
        <InitialsTile glass name={provider.name} className="size-20 rounded-[24px] text-3xl" />
        <div className="flex min-w-0 flex-col gap-2">
          <h1 className="text-large-title">{provider.name}</h1>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-subhead text-foreground/80">
            {ratings.data && ratings.data.count > 0 && ratings.data.average !== null ? (
              <span className="flex items-center gap-1.5">
                <Star className="size-4 fill-star text-star" aria-hidden />
                <span className="font-semibold text-foreground">{ratings.data.average.toFixed(1)}</span>
                <span className="text-muted-foreground">
                  ({ratings.data.count} {ratings.data.count === 1 ? "rating" : "ratings"})
                </span>
              </span>
            ) : (
              <span className="text-muted-foreground">No ratings yet</span>
            )}
            <span>Time zone: {provider.timeZone}</span>
          </div>
          {provider.bio ? <p className="max-w-2xl text-foreground/90">{provider.bio}</p> : null}
        </div>
      </header>

      <section className="flex flex-col gap-3">
        <h2 className="text-title">Services</h2>
        {provider.services.length === 0 ? (
          <p className="text-muted-foreground">This provider has not published any services yet.</p>
        ) : (
          <>
            <p className="text-subhead text-muted-foreground">
              Choose one or more services (up to {MAX_SERVICES}) to book together.
            </p>
            <ul className="divide-y divide-hairline overflow-hidden rounded-[18px] bg-card ring-1 ring-border">
              {provider.services.map((s) => {
                const checked = selectedIds.includes(s.id);
                const otherCurrency = !checked && selectedCurrency !== null && s.currency !== selectedCurrency;
                const disabled = !checked && (selectedIds.length >= MAX_SERVICES || otherCurrency);
                return (
                  <li key={s.id}>
                    <label
                      htmlFor={`svc-${s.id}`}
                      className={`flex min-h-16 items-center gap-4 px-4 py-3 transition-colors duration-150 ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-muted"}`}
                    >
                      <Checkbox
                        id={`svc-${s.id}`}
                        className="size-6 rounded-full [&>span>svg]:size-4"
                        checked={checked}
                        disabled={disabled}
                        onCheckedChange={(c) => toggle(s.id, c === true)}
                      />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="text-headline">{s.title}</span>
                        <span className="text-subhead text-muted-foreground">
                          {s.duration} min
                          {s.paymentMode === "PAY_ON_SITE" ? " · pay on site" : s.paymentMode === "PAY_UPFRONT" ? " · pay online" : ""}
                        </span>
                        {otherCurrency ? (
                          <span className="text-footnote text-muted-foreground">Can&apos;t be combined: different currency</span>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-headline">{formatMoney(s.price, s.currency)}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      {selected.length > 0 ? (
        <BookingPanel slug={slug} providerTz={provider.timeZone} services={selected} />
      ) : provider.services.length > 0 ? (
        <p className="text-subhead text-muted-foreground">Select a service to see available times.</p>
      ) : null}

      {ratings.data && ratings.data.items.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-title">Recent ratings</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {ratings.data.items.map((r, i) => (
              <div key={i} className="flex flex-col gap-2 rounded-[18px] bg-card p-4 ring-1 ring-border">
                <div className="flex items-center justify-between gap-2">
                  <Stars value={r.score} />
                  <span className="text-footnote text-muted-foreground">
                    {formatInstant(r.createdAt, "UTC", { dateStyle: "medium" })}
                  </span>
                </div>
                {r.comment ? <p className="text-subhead">{r.comment}</p> : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
