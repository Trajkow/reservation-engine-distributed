import type { ReactNode } from "react";
import { DashboardNav } from "@/components/dashboard-nav";

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <div className="md:grid md:grid-cols-[15.5rem_minmax(0,1fr)] md:gap-8">
      {/* Soft washes behind the glass sidebar; solid content surfaces never sit on them. */}
      <div
        aria-hidden
        className="ambient pointer-events-none fixed inset-0 -z-10 hidden [mask-image:linear-gradient(to_bottom,#000_40%,transparent)] md:block"
      />
      <DashboardNav />
      <div className="flex min-w-0 flex-col gap-6">{children}</div>
    </div>
  );
}
