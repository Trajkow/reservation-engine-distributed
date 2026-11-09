import { PageHeader } from "@/components/page-header";
import { ScheduleEditor } from "@/features/schedule/components/schedule-editor";

export default function DashboardSchedulePage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Weekly schedule" description="When you are open for bookings each week." />
      <ScheduleEditor />
    </div>
  );
}
