"use client";

import { Briefcase, CalendarClock, CalendarDays, LayoutDashboard, CalendarOff, Settings, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { InitialsTile } from "@/components/initials-tile";
import { useMe } from "@/features/account/hooks";
import { useProviderReservations } from "@/features/provider-reservations/hooks";
import { useSettings } from "@/features/provider-settings/hooks";
import { addDays, todayIn, zonedTimeToInstant } from "@/lib/time";
import { cn } from "@/lib/utils";

type NavItem = { href: string; label: string; icon: LucideIcon; exact?: boolean };

// The UI label is "Time off"; the route and code names stay `exceptions`.
const ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Overview", icon: LayoutDashboard, exact: true },
  { href: "/dashboard/reservations", label: "Reservations", icon: CalendarDays },
  { href: "/dashboard/services", label: "Services", icon: Briefcase },
  { href: "/dashboard/schedule", label: "Schedule", icon: CalendarClock },
  { href: "/dashboard/exceptions", label: "Time off", icon: CalendarOff },
  { href: "/dashboard/settings", label: "Settings", icon: Settings },
];

/** Floating glass sidebar on md+. Phones use the tab bar and its More sheet instead. */
export function DashboardNav() {
  const pathname = usePathname();
  const me = useMe();
  const settings = useSettings();
  const tz = settings.data?.timeZone;

  return (
    <aside className="hidden md:block">
      <div className="glass sticky top-[calc(var(--sticky-top)+0.5rem)] flex max-h-[calc(100dvh-var(--sticky-top)-2rem)] flex-col gap-1 overflow-y-auto rounded-[28px] p-3 scroll-slim">
        <nav aria-label="Dashboard" className="flex flex-col gap-1">
          {ITEMS.map((item) => {
            const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-10 items-center gap-3 rounded-full px-3.5 text-[0.9375rem] font-medium outline-none transition-[background-color,color,box-shadow] duration-200 ease-out focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/85",
                  active
                    ? "glass-selected text-[color:var(--glass-selected-label)]"
                    : "text-foreground/75 hover:bg-foreground/8 hover:text-foreground",
                )}
              >
                <Icon className="size-[1.125rem] shrink-0" aria-hidden />
                <span className="truncate">{item.label}</span>
                {item.href === "/dashboard/reservations" && tz ? <PendingCount tz={tz} /> : null}
              </Link>
            );
          })}
        </nav>

        {me.data ? (
          <Link
            href={me.data.provider ? `/providers/${me.data.provider.slug}` : "/dashboard"}
            title="View your public page"
            className="mt-3 flex items-center gap-3 rounded-2xl border-t border-hairline px-2 pt-4 pb-1 outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/85"
          >
            <InitialsTile name={me.data.name} className="size-9 rounded-full text-[0.8125rem]" />
            <span className="min-w-0">
              <span className="block truncate text-[0.9375rem] font-semibold">{me.data.name}</span>
              <span className="block truncate text-footnote text-foreground/70">
                {me.data.provider ? `/providers/${me.data.provider.slug}` : "Provider"}
              </span>
            </span>
          </Link>
        ) : null}
      </div>
    </aside>
  );
}

/** Pending reservations in the next 90 days, from the same query the Reservations page uses. */
function PendingCount({ tz }: { tz: string }) {
  const today = todayIn(tz);
  const pending = useProviderReservations({
    from: zonedTimeToInstant(today, "00:00", tz).toISOString(),
    to: zonedTimeToInstant(addDays(today, 90), "00:00", tz).toISOString(),
    status: ["PENDING"],
  });
  const count = pending.data?.length ?? 0;
  if (count === 0) return null;
  return (
    <span
      className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-[#FF9F0A] px-1.5 text-xs font-semibold text-[#1D1D1F] tabular-nums"
      aria-label={`${count} waiting for confirmation`}
    >
      {count}
    </span>
  );
}
