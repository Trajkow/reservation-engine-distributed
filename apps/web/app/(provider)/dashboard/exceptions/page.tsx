import { PageHeader } from "@/components/page-header";
import { ExceptionsList } from "@/features/exceptions/components/exceptions-list";

export default function DashboardExceptionsPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Time off" description="Holidays and days off that override your schedule." />
      <ExceptionsList />
    </div>
  );
}
