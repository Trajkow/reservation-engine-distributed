"use client";

import { CalendarCheck2 } from "lucide-react";
import { useTheme } from "next-themes";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe, useSignOut } from "@/features/account/hooks";
import { homeFor } from "@/features/account/routes";
import { cn } from "@/lib/utils";

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0][0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? "") : "";
  return (first + last).toUpperCase();
}

const THEMES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;

function NavLink({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        buttonVariants({ variant: "ghost", size: "sm" }),
        active
          ? "glass-selected text-[color:var(--glass-selected-label)] hover:bg-[var(--glass-selected)] hover:text-[color:var(--glass-selected-label)] focus-visible:text-[color:var(--glass-selected-label)]"
          : "text-foreground/70",
      )}
    >
      {children}
    </Link>
  );
}

export function AppNav() {
  const router = useRouter();
  const pathname = usePathname();
  const me = useMe();
  const signOut = useSignOut();
  const { theme, setTheme } = useTheme();

  const account = me.data;

  function handleSignOut() {
    signOut.mutate(undefined, {
      // Deliberate full page load: a client-side replace races the route guard's redirect to /sign-in,
      // and a reload also drops everything cached for the previous account.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      onSuccess: () => window.location.assign("/"),
      onError: () => toast.error("Could not sign out. Please try again."),
    });
  }

  return (
    <header className="sticky top-[var(--nav-top)] z-40 px-3">
      <nav
        className="glass mx-auto flex h-[var(--nav-height)] max-w-5xl items-center gap-1 rounded-full pr-2 pl-4"
        aria-label="Main"
      >
        <Link
          href={account ? homeFor(account.role) : "/"}
          className="mr-2 flex items-center gap-2 rounded-full text-headline text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/85 max-md:min-h-11 md:mr-4"
        >
          <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <CalendarCheck2 className="size-4" aria-hidden />
          </span>
          Reserve
        </Link>

        {/* Phones show the mark and the account menu; signed-in navigation lives in the tab bar. */}
        <div className="hidden items-center gap-1 md:flex">
          <NavLink href="/providers" active={pathname.startsWith("/providers")}>
            Providers
          </NavLink>
          {account?.role === "PROVIDER" ? (
            <NavLink href="/dashboard" active={pathname.startsWith("/dashboard")}>
              Dashboard
            </NavLink>
          ) : null}
          {account?.role === "CONSUMER" ? (
            <NavLink href="/me/reservations" active={pathname.startsWith("/me/reservations")}>
              My reservations
            </NavLink>
          ) : null}
        </div>

        <div className="ml-auto flex items-center gap-1">
          {me.isPending ? (
            <Skeleton className="h-8 w-24 rounded-full" />
          ) : account ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button variant="glass" size="sm" aria-label="Account menu" className="gap-2 pr-1.5 md:pr-3" />}
              >
                <span
                  aria-hidden
                  className="flex size-6 items-center justify-center rounded-full bg-primary text-[0.6875rem] font-semibold text-primary-foreground"
                >
                  {initialsOf(account.name)}
                </span>
                <span className="hidden max-w-32 truncate md:inline">{account.name}</span>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={8} className="min-w-56">
                <div className="px-2.5 py-1.5">
                  <p className="truncate text-[0.9375rem] font-semibold">{account.name}</p>
                  <p className="truncate text-footnote text-muted-foreground">{account.email}</p>
                </div>
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>Theme</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={(v) => setTheme(String(v))}>
                      {THEMES.map((t) => (
                        <DropdownMenuRadioItem key={t.value} value={t.value}>
                          {t.label}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                {account.role === "CONSUMER" ? (
                  <DropdownMenuItem onClick={() => router.push("/me/profile")}>Profile</DropdownMenuItem>
                ) : null}
                {account.role === null ? (
                  <DropdownMenuItem onClick={() => router.push("/onboarding")}>Finish setup</DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleSignOut}>Sign out</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <>
              {/* Phones (< sm) keep the mark, Sign in and a compact Sign up; Providers is reachable from the home hero. */}
              <Link href="/providers" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "max-sm:hidden md:hidden")}>
                Providers
              </Link>
              <Link href="/sign-in" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "max-sm:px-3")}>
                Sign in
              </Link>
              <Link href="/sign-up" className={cn(buttonVariants({ variant: "default", size: "sm" }), "max-sm:px-3")}>
                Sign up
              </Link>
            </>
          )}
        </div>
      </nav>
    </header>
  );
}
