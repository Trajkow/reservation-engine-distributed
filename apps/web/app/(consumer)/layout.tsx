import type { ReactNode } from "react";
import { RequireRole } from "@/components/require-role";

export default function ConsumerLayout({ children }: { children: ReactNode }) {
  return <RequireRole role="CONSUMER">{children}</RequireRole>;
}
