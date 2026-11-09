import type { Metadata } from "next";
import "./globals.css";
import { AppNav } from "@/components/app-nav";
import { MobileTabBar } from "@/components/mobile-tab-bar";
import { Providers } from "@/lib/query-client";

export const metadata: Metadata = {
  title: "Reserve",
  description: "Reservations, made simple. Find a provider and book the time you need.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className="h-full antialiased"
    >
      <body className="relative flex min-h-full flex-col bg-background">
        <Providers>
          {/* Soft ambient washes behind the nav; they fade out well before body text. */}
          <div
            aria-hidden
            className="ambient pointer-events-none absolute inset-x-0 top-0 -z-10 h-[34rem] [mask-image:linear-gradient(to_bottom,#000_55%,transparent)]"
          />
          <AppNav />
          <main className="mx-auto w-full max-w-6xl min-w-0 flex-1 overflow-x-clip px-4 pt-8 pb-[var(--page-pad-bottom)]">{children}</main>
          <MobileTabBar />
        </Providers>
      </body>
    </html>
  );
}
