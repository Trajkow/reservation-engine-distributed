import { PageHeader } from "@/components/page-header";
import { SettingsFormCard } from "@/features/provider-settings/components/settings-form";

export default function DashboardSettingsPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Settings" description="Your public profile and booking rules." />
      <SettingsFormCard />
    </div>
  );
}
