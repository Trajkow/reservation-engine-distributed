import { PageHeader } from "@/components/page-header";
import { ServicesTable } from "@/features/services/components/services-table";

export default function DashboardServicesPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Services" description="What Consumers can book with you." />
      <ServicesTable />
    </div>
  );
}
