import { Badge } from "@/components/ui/badge";
import { STATUS_LABELS, STATUS_TONES } from "@/lib/reservation-status";
import type { ReservationStatus } from "@/lib/schemas/reservations";

export function StatusBadge({ status }: { status: ReservationStatus }) {
  return <Badge variant={STATUS_TONES[status]}>{STATUS_LABELS[status]}</Badge>;
}
