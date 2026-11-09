import type { ReactNode } from "react";
import { RequireRole } from "@/components/require-role";

export default function ProviderLayout({ children }: { children: ReactNode }) {
  return <RequireRole role="PROVIDER">{children}</RequireRole>;
}
