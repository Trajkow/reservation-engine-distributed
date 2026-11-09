"use client";

import { ChevronLeft, ChevronRight, Search, SearchX } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { Button } from "@/components/ui/button";
import { InitialsTile } from "@/components/initials-tile";
import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useProviders } from "../hooks";

const PAGE_SIZE = 12;

export function DirectoryList() {
  const [text, setText] = useState("");
  const [page, setPage] = useState(1);
  const query = useDebouncedValue(text.trim());
  const providers = useProviders(query, page, PAGE_SIZE);

  const totalPages = providers.data ? Math.max(1, Math.ceil(providers.data.total / PAGE_SIZE)) : 1;

  return (
    <div className="flex flex-col gap-6">
      <div className="relative max-w-xl">
        <Search
          className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          aria-label="Search providers"
          placeholder="Search providers by name or slug"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setPage(1);
          }}
          className="pl-10"
        />
      </div>

      {providers.isError ? (
        <ErrorState error={providers.error} onRetry={() => providers.refetch()} />
      ) : !providers.data ? (
        <PageSkeleton />
      ) : providers.data.items.length === 0 ? (
        <EmptyState
          icon={query ? SearchX : Search}
          title={query ? "No providers match your search" : "No providers yet"}
          description={query ? "Try a different name." : "Check back soon."}
        />
      ) : (
        <>
          <ul className="divide-y divide-hairline overflow-hidden rounded-[18px] bg-card ring-1 ring-border">
            {providers.data.items.map((p) => (
              <li key={p.slug}>
                <Link
                  href={`/providers/${p.slug}`}
                  className="flex min-h-16 items-center gap-4 px-4 py-3 outline-none transition-colors duration-150 hover:bg-muted focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/85"
                >
                  <InitialsTile name={p.name} className="size-12 rounded-2xl text-base" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-headline">{p.name}</span>
                    <span className="line-clamp-1 text-subhead text-muted-foreground">{p.bio ?? `/${p.slug}`}</span>
                  </span>
                  <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
          {totalPages > 1 ? (
            <div className="flex items-center justify-between">
              <Button variant="glass" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                <ChevronLeft aria-hidden />
                Previous
              </Button>
              <span className="text-sm text-muted-foreground">
                Page {page} of {totalPages}
              </span>
              <Button variant="glass" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>
                Next
                <ChevronRight aria-hidden />
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
