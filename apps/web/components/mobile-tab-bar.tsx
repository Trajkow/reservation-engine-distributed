"use client";

import { CalendarDays, Ellipsis, IdCard, LayoutDashboard, Search, Briefcase, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useMe } from "@/features/account/hooks";
import { cn } from "@/lib/utils";

type Tab = { href: string; label: string; icon: LucideIcon; exact?: boolean };

const CONSUMER_TABS: Tab[] = [
  { href: "/providers", label: "Browse", icon: Search },
  { href: "/me/reservations", label: "Reservations", icon: CalendarDays },
  { href: "/me/profile", label: "Profile", icon: IdCard },
];

const PROVIDER_TABS: Tab[] = [
  { href: "/dashboard", label: "Overview", icon: LayoutDashboard, exact: true },
  { href: "/dashboard/reservations", label: "Reservations", icon: CalendarDays },
  { href: "/dashboard/services", label: "Services", icon: Briefcase },
];

// Labels follow the plan: the route and code names stay `exceptions`.
const PROVIDER_MORE: { href: string; label: string }[] = [
  { href: "/dashboard/schedule", label: "Schedule" },
  { href: "/dashboard/exceptions", label: "Time off" },
  { href: "/dashboard/settings", label: "Settings" },
];

const itemClass =
  "flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 text-[0.6875rem] font-medium transition-colors duration-200 ease-out outline-none focus-visible:ring-3 focus-visible:ring-ring/85";
const activeClass = "bg-primary/15 text-accent-on-tint";
const idleClass = "text-foreground/70 hover:text-foreground";

export function MobileTabBar() {
  const pathname = usePathname();
  const me = useMe();
  const [moreOpen, setMoreOpen] = useState(false);

  const role = me.data?.role;
  if (role !== "CONSUMER" && role !== "PROVIDER") return null;

  const tabs = role === "CONSUMER" ? CONSUMER_TABS : PROVIDER_TABS;
  const moreActive = role === "PROVIDER" && PROVIDER_MORE.some((m) => pathname.startsWith(m.href));

  return (
    <nav
      aria-label="Tabs"
      className="glass fixed inset-x-3 bottom-[var(--tabbar-bottom)] z-40 mx-auto flex h-[var(--tabbar-height)] max-w-md items-center gap-1 rounded-full p-1 md:hidden"
    >
      {tabs.map((t) => {
        const active = t.exact ? pathname === t.href : pathname.startsWith(t.href);
        const Icon = t.icon;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={cn(itemClass, active ? activeClass : idleClass)}
          >
            <Icon className="size-5" aria-hidden />
            {t.label}
          </Link>
        );
      })}

      {role === "PROVIDER" ? (
        <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
          <SheetTrigger
            render={
              <button type="button" className={cn(itemClass, moreActive ? activeClass : idleClass)} />
            }
          >
            <Ellipsis className="size-5" aria-hidden />
            More
          </SheetTrigger>
          <SheetContent side="bottom" showCloseButton={false}>
            <SheetHeader>
              <SheetTitle>More</SheetTitle>
            </SheetHeader>
            <ul className="mx-4 mb-4 divide-y divide-hairline overflow-hidden rounded-xl bg-card ring-1 ring-border">
              {PROVIDER_MORE.map((m) => (
                <li key={m.href}>
                  <Link
                    href={m.href}
                    onClick={() => setMoreOpen(false)}
                    aria-current={pathname.startsWith(m.href) ? "page" : undefined}
                    className={cn(
                      "flex min-h-12 items-center px-4 text-[1.0625rem]",
                      pathname.startsWith(m.href) && "font-semibold text-accent-link",
                    )}
                  >
                    {m.label}
                  </Link>
                </li>
              ))}
            </ul>
          </SheetContent>
        </Sheet>
      ) : null}
    </nav>
  );
}
