import { cn } from "@/lib/utils";

/** Read-only star rating. Filled stars use the `star` token; the rest are a faint label tint. */
export function Stars({ value, className }: { value: number; className?: string }) {
  const full = Math.round(value);
  return (
    <span className={cn("text-star", className)} role="img" aria-label={`${value} out of 5 stars`}>
      {"★".repeat(full)}
      <span className="text-foreground/25">{"★".repeat(5 - full)}</span>
    </span>
  );
}
