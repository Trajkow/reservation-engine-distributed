import { CalendarCheck2 } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Centred card with the Reserve mark, title and subtitle; the ambient washes come from the app layout. */
export function AuthShell({
  title,
  subtitle,
  children,
  className,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mx-auto w-full max-w-md py-6 md:py-12", className)}>
      <div className="flex flex-col gap-6 rounded-[22px] bg-card p-6 shadow-sm ring-1 ring-border sm:p-8">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <CalendarCheck2 className="size-6" aria-hidden />
          </span>
          <div className="flex flex-col gap-1">
            <h1 className="text-title">{title}</h1>
            {subtitle ? <p className="text-subhead text-muted-foreground">{subtitle}</p> : null}
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}
