import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { PageSkeleton } from "@/components/page-skeleton";
import { ReservationsTable } from "@/features/provider-reservations/components/reservations-table";

export default function DashboardReservationsPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Reservations" description="Confirm, cancel and track bookings." />
      {/* ReservationsTable reads ?status= with useSearchParams, which needs a Suspense boundary. */}
      <Suspense fallback={<PageSkeleton />}>
        <ReservationsTable />
      </Suspense>
    </div>
  );
}
