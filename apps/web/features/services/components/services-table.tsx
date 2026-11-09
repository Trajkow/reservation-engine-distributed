"use client";

import { Briefcase, ChevronDown, Ellipsis, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toastError } from "@/lib/error-messages";
import { formatMoney } from "@/lib/money";
import type { Service } from "@/lib/schemas/provider";
import { cn } from "@/lib/utils";
import { useArchiveService, useServices } from "../hooks";
import { ServiceDialog } from "./service-dialog";

const PAYMENT_LABELS: Record<Service["paymentMode"], string> = {
  FREE: "Free",
  PAY_ON_SITE: "Pay on site",
  PAY_UPFRONT: "Pay upfront",
};

const listClass = "divide-y divide-hairline overflow-hidden rounded-[22px] bg-card ring-1 ring-border";

function ServiceRow({ service: s, onEdit, onArchive }: { service: Service; onEdit?: () => void; onArchive?: () => void }) {
  const archived = !!s.archivedAt;
  return (
    <li className={cn("flex items-center gap-3 px-4 py-3.5", archived && "text-muted-foreground")}>
      <div className="min-w-0 flex-1">
        <p className="truncate text-headline">{s.title}</p>
        <p className="text-subhead text-muted-foreground">
          {s.duration} min
          {s.bufferMinutes > 0 ? ` + ${s.bufferMinutes} min buffer` : ", no buffer"}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <p className="text-headline tabular-nums">
          {formatMoney(s.price, s.currency)} <span className="text-footnote font-normal text-muted-foreground">{s.currency}</span>
        </p>
        <Badge variant={s.paymentMode === "PAY_ON_SITE" ? "default" : "secondary"}>{PAYMENT_LABELS[s.paymentMode]}</Badge>
      </div>
      {archived ? (
        <Badge variant="secondary">Archived</Badge>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Actions for ${s.title}`} />}>
            <Ellipsis aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={6} className="min-w-40">
            <DropdownMenuItem onClick={onEdit}>Edit</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={onArchive}>
              Archive
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}

/** Mounted only while the Archived section is open, so the archived list is fetched on demand (as the old toggle did). */
function ArchivedList() {
  const services = useServices(true);
  if (services.isError) return <ErrorState error={services.error} onRetry={() => services.refetch()} />;
  if (!services.data) return <PageSkeleton />;
  const archived = services.data.filter((s) => s.archivedAt);
  if (archived.length === 0) {
    return <p className="rounded-[22px] bg-card p-5 text-subhead text-muted-foreground ring-1 ring-border">No archived services.</p>;
  }
  return (
    <ul className={listClass}>
      {archived.map((s) => (
        <ServiceRow key={s.id} service={s} />
      ))}
    </ul>
  );
}

export function ServicesTable() {
  const services = useServices(false);
  const archive = useArchiveService();
  const [editing, setEditing] = useState<Service | null>(null);
  const [creating, setCreating] = useState(false);
  const [archiving, setArchiving] = useState<Service | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);

  async function confirmArchive() {
    if (!archiving) return;
    try {
      await archive.mutateAsync(archiving.id);
      toast.success(`Archived "${archiving.title}"`);
      setArchiving(null);
    } catch (err) {
      toastError(err);
    }
  }

  const active = services.data?.filter((s) => !s.archivedAt);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex justify-end">
        <Button onClick={() => setCreating(true)}>
          <Plus aria-hidden />
          New service
        </Button>
      </div>

      {services.isError ? (
        <ErrorState error={services.error} onRetry={() => services.refetch()} />
      ) : !active ? (
        <PageSkeleton />
      ) : active.length === 0 ? (
        <EmptyState
          icon={Briefcase}
          title="No services yet"
          description="Create your first service so Consumers can book you."
          action={<Button onClick={() => setCreating(true)}>New service</Button>}
        />
      ) : (
        <ul className={listClass}>
          {active.map((s) => (
            <ServiceRow key={s.id} service={s} onEdit={() => setEditing(s)} onArchive={() => setArchiving(s)} />
          ))}
        </ul>
      )}

      <section className="flex flex-col gap-2">
        <button
          type="button"
          aria-expanded={archivedOpen}
          aria-controls="archived-services"
          onClick={() => setArchivedOpen((o) => !o)}
          className="flex w-fit items-center gap-1.5 rounded-full px-1 py-1 text-headline text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/85 max-md:min-h-11"
        >
          <ChevronDown className={cn("size-4 transition-transform duration-200 ease-out motion-reduce:transition-none", !archivedOpen && "-rotate-90")} aria-hidden />
          Archived
        </button>
        <div id="archived-services">{archivedOpen ? <ArchivedList /> : null}</div>
      </section>

      {creating ? <ServiceDialog key="new" open onOpenChange={(o) => !o && setCreating(false)} service={null} /> : null}
      {editing ? <ServiceDialog key={editing.id} open onOpenChange={(o) => !o && setEditing(null)} service={editing} /> : null}
      <ConfirmDialog
        open={!!archiving}
        onOpenChange={(o) => !o && setArchiving(null)}
        title="Archive this service?"
        description={`"${archiving?.title ?? ""}" will no longer be bookable or shown publicly. Existing reservations are not affected, and you cannot edit it afterwards.`}
        confirmLabel="Archive"
        destructive
        pending={archive.isPending}
        onConfirm={confirmArchive}
      />
    </div>
  );
}
