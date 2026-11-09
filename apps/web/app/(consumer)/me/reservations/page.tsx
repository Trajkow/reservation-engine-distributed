import { MyReservations } from "@/features/consumer-reservations/components/my-reservations";

export default function MyReservationsPage() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <h1 className="text-large-title">Reservations</h1>
      <MyReservations />
    </div>
  );
}
