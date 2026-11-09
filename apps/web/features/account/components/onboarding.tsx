"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useEffect, useMemo } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { PageSkeleton } from "@/components/page-skeleton";
import { ErrorState } from "@/components/error-state";
import { Button } from "@/components/ui/button";
import { Briefcase, CalendarSearch } from "lucide-react";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "@/lib/api";
import { applyIssues } from "@/lib/forms";
import { providerOnboardingSchema, type ProviderOnboardingInput } from "@/lib/schemas/accounts";
import { detectTimeZone, supportedTimeZones } from "@/lib/time";
import { useFetchMe, useMe, useOnboard } from "../hooks";
import { homeFor } from "../routes";
import { useOnboardingStore } from "../store";
import { cn } from "@/lib/utils";

export function Onboarding() {
  const router = useRouter();
  const me = useMe();
  const choice = useOnboardingStore((s) => s.choice);
  const choose = useOnboardingStore((s) => s.choose);

  const redirectTo = me.isSuccess ? (me.data === null ? "/sign-in?next=/onboarding" : me.data.role !== null ? homeFor(me.data.role) : null) : null;
  useEffect(() => {
    if (redirectTo) router.replace(redirectTo);
  }, [redirectTo, router]);

  if (me.isError) return <ErrorState error={me.error} onRetry={() => me.refetch()} />;
  if (!me.isSuccess || redirectTo) return <PageSkeleton />;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 py-4 md:py-10">
      <div className="text-center">
        <h1 className="text-title">Welcome, {me.data?.name}</h1>
        <p className="mt-1 text-subhead text-muted-foreground">
          How will you use Reserve? This cannot be changed later.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <ChoiceTile
          icon={CalendarSearch}
          title="I want to book"
          text="Browse Providers and book their Services."
          selected={choice === "CONSUMER"}
          onSelect={() => choose("CONSUMER")}
        />
        <ChoiceTile
          icon={Briefcase}
          title="I offer services"
          text="Create a Provider profile, publish Services and set your availability."
          selected={choice === "PROVIDER"}
          onSelect={() => choose("PROVIDER")}
        />
      </div>

      {choice === "PROVIDER" ? (
        <ProviderForm onBack={() => choose(null)} />
      ) : choice === "CONSUMER" ? (
        <ConsumerConfirm onBack={() => choose(null)} />
      ) : null}
    </div>
  );
}

function ChoiceTile({
  icon: Icon,
  title,
  text,
  selected,
  onSelect,
}: {
  icon: typeof Briefcase;
  title: string;
  text: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "flex flex-col items-start gap-3 rounded-[22px] bg-card p-5 text-left shadow-sm ring-1 ring-border transition-[box-shadow,transform] duration-200 ease-out outline-none hover:ring-foreground/20 focus-visible:ring-3 focus-visible:ring-ring/85 active:scale-[0.99] motion-reduce:active:scale-100",
        selected && "ring-2 ring-primary hover:ring-primary",
      )}
    >
      <span className="flex size-11 items-center justify-center rounded-full bg-primary/12 text-accent-link">
        <Icon className="size-5" aria-hidden />
      </span>
      <span className="flex flex-col gap-1">
        <span className="text-headline">{title}</span>
        <span className="text-subhead text-muted-foreground">{text}</span>
      </span>
    </button>
  );
}

function useFinishOnboarding() {
  const router = useRouter();
  const fetchMe = useFetchMe();
  const choose = useOnboardingStore((s) => s.choose);
  return async () => {
    const me = await fetchMe();
    choose(null);
    router.replace(homeFor(me?.role ?? null));
  };
}

function ProviderForm({ onBack }: { onBack: () => void }) {
  const onboard = useOnboard();
  const finish = useFinishOnboarding();
  const zones = useMemo(() => supportedTimeZones(), []);
  const form = useForm<ProviderOnboardingInput>({
    resolver: zodResolver(providerOnboardingSchema),
    defaultValues: { role: "PROVIDER", slug: "", timeZone: detectTimeZone() },
  });
  const { errors } = form.formState;

  async function onSubmit(values: ProviderOnboardingInput) {
    try {
      await onboard.mutateAsync(values);
      await finish();
    } catch (err) {
      if (applyIssues(err, form.setError, ["slug", "timeZone"])) return;
      if (err instanceof ApiError && err.code === "SLUG_TAKEN") {
        form.setError("slug", { message: "This slug is already taken" });
      } else if (err instanceof ApiError && err.code === "ROLE_ALREADY_SET") {
        toast.info("Your account already has a role.");
        await finish();
      } else {
        form.setError("root", { message: err instanceof Error ? err.message : "Could not save your profile" });
      }
    }
  }

  return (
    <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
      <div>
        <h2 className="text-headline">Set up your Provider profile</h2>
        <p className="text-subhead text-muted-foreground">
          Consumers find you by your slug, and your schedule uses your time zone.
        </p>
      </div>
      <FieldGroup variant="grouped">
        <Field data-invalid={!!errors.slug}>
          <FieldLabel htmlFor="slug" className="text-footnote text-muted-foreground">
            Slug
          </FieldLabel>
          <Input id="slug" placeholder="my-studio" autoComplete="off" aria-invalid={!!errors.slug} {...form.register("slug")} />
          <FieldError errors={[errors.slug]} />
        </Field>
        <Field data-invalid={!!errors.timeZone}>
          <FieldLabel htmlFor="timeZone" className="text-footnote text-muted-foreground">
            Time zone
          </FieldLabel>
          <Controller
            control={form.control}
            name="timeZone"
            render={({ field }) => (
              <Select value={field.value} onValueChange={(v) => v && field.onChange(v)}>
                <SelectTrigger id="timeZone" className="w-full" aria-invalid={!!errors.timeZone}>
                  <SelectValue placeholder="Choose a time zone" />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {zones.map((zone) => (
                    <SelectItem key={zone} value={zone}>
                      {zone}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
          <FieldError errors={[errors.timeZone]} />
        </Field>
      </FieldGroup>
      <FieldDescription>Slug: 3-40 characters, lowercase letters, numbers and dashes.</FieldDescription>
      <FieldError errors={[errors.root]} />
      <div className="flex items-center justify-between gap-3">
        <Button type="button" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" size="lg" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Saving..." : "Continue"}
        </Button>
      </div>
    </form>
  );
}

function ConsumerConfirm({ onBack }: { onBack: () => void }) {
  const onboard = useOnboard();
  const finish = useFinishOnboarding();

  async function submit() {
    try {
      await onboard.mutateAsync({ role: "CONSUMER" });
      await finish();
    } catch (err) {
      if (err instanceof ApiError && err.code === "ROLE_ALREADY_SET") {
        toast.info("Your account already has a role.");
        await finish();
      } else {
        toast.error(err instanceof Error ? err.message : "Could not save your choice");
      }
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-center text-subhead text-muted-foreground">
        You will be able to browse Providers, book Services and manage your reservations.
      </p>
      <div className="flex items-center justify-between gap-3">
        <Button type="button" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button size="lg" onClick={submit} disabled={onboard.isPending}>
          {onboard.isPending ? "Saving..." : "Continue as a Consumer"}
        </Button>
      </div>
    </div>
  );
}
