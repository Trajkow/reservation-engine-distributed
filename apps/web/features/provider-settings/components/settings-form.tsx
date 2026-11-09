"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { ErrorState } from "@/components/error-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { TimeZoneSelect } from "@/components/time-zone-select";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { isApiError } from "@/lib/error-messages";
import { applyIssues } from "@/lib/forms";
import { settingsFormSchema, type SettingsForm } from "@/lib/schemas/provider";
import { useSettings, useUpdateSettings } from "../hooks";

const FIELDS = [
  "slug",
  "bio",
  "timeZone",
  "cancellationCutoffMinutes",
  "minNoticeMinutes",
  "maxAdvanceDays",
  "pendingHoldMinutes",
  "autoConfirm",
] as const;

export function SettingsFormCard() {
  const settings = useSettings();
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => settings.refetch()} />;
  if (!settings.data) return <PageSkeleton />;
  return <Loaded initial={{ ...settings.data, bio: settings.data.bio ?? "" }} />;
}

function Loaded({ initial }: { initial: SettingsForm }) {
  const update = useUpdateSettings();
  const form = useForm<SettingsForm>({
    resolver: zodResolver(settingsFormSchema),
    values: initial,
  });
  const { errors, isDirty } = form.formState;
  const slug = useWatch({ control: form.control, name: "slug" });

  async function onSubmit(values: SettingsForm) {
    try {
      await update.mutateAsync({ ...values, bio: values.bio.trim() === "" ? null : values.bio });
      toast.success("Settings saved");
    } catch (err) {
      if (applyIssues(err, form.setError, FIELDS)) return;
      if (isApiError(err, "SLUG_TAKEN")) {
        form.setError("slug", { message: "This slug is already taken" });
      } else {
        form.setError("root", { message: err instanceof Error ? err.message : "Could not save settings" });
      }
    }
  }

  const number = (name: "cancellationCutoffMinutes" | "minNoticeMinutes" | "maxAdvanceDays" | "pendingHoldMinutes") =>
    form.register(name, { valueAsNumber: true });

  return (
    <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Public profile</CardTitle>
          <CardDescription>
            Your public page:{" "}
            <Link className="underline" href={`/providers/${initial.slug}`}>
              /providers/{initial.slug}
            </Link>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field data-invalid={!!errors.slug}>
              <FieldLabel htmlFor="slug">Slug</FieldLabel>
              <Input id="slug" autoComplete="off" aria-invalid={!!errors.slug} {...form.register("slug")} />
              <FieldDescription>
                The address of your public page{slug ? ` (/providers/${slug})` : ""}. Changing it breaks old links.
              </FieldDescription>
              <FieldError errors={[errors.slug]} />
            </Field>
            <Field data-invalid={!!errors.bio}>
              <FieldLabel htmlFor="bio">About you</FieldLabel>
              <Textarea id="bio" rows={4} aria-invalid={!!errors.bio} {...form.register("bio")} />
              <FieldError errors={[errors.bio]} />
            </Field>
            <Field data-invalid={!!errors.timeZone}>
              <FieldLabel htmlFor="timeZone">Time zone</FieldLabel>
              <Controller
                control={form.control}
                name="timeZone"
                render={({ field }) => (
                  <TimeZoneSelect id="timeZone" value={field.value} onChange={field.onChange} invalid={!!errors.timeZone} />
                )}
              />
              <FieldDescription>
                Your weekly schedule is in this time zone. Consumers see times in their own.
              </FieldDescription>
              <FieldError errors={[errors.timeZone]} />
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Booking rules</CardTitle>
          <CardDescription>How far ahead and how late Consumers can book and cancel.</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field data-invalid={!!errors.minNoticeMinutes}>
              <FieldLabel htmlFor="minNoticeMinutes">Minimum notice (minutes)</FieldLabel>
              <Input id="minNoticeMinutes" type="number" min={0} aria-invalid={!!errors.minNoticeMinutes} {...number("minNoticeMinutes")} />
              <FieldDescription>Consumers cannot book a time that starts sooner than this from now.</FieldDescription>
              <FieldError errors={[errors.minNoticeMinutes]} />
            </Field>
            <Field data-invalid={!!errors.maxAdvanceDays}>
              <FieldLabel htmlFor="maxAdvanceDays">Maximum advance (days)</FieldLabel>
              <Input id="maxAdvanceDays" type="number" min={1} max={730} aria-invalid={!!errors.maxAdvanceDays} {...number("maxAdvanceDays")} />
              <FieldDescription>How far into the future Consumers can book (1 to 730 days).</FieldDescription>
              <FieldError errors={[errors.maxAdvanceDays]} />
            </Field>
            <Field data-invalid={!!errors.cancellationCutoffMinutes}>
              <FieldLabel htmlFor="cancellationCutoffMinutes">Cancellation cutoff (minutes)</FieldLabel>
              <Input
                id="cancellationCutoffMinutes"
                type="number"
                min={0}
                aria-invalid={!!errors.cancellationCutoffMinutes}
                {...number("cancellationCutoffMinutes")}
              />
              <FieldDescription>
                Consumers can cancel or reschedule only if the start is more than this far away. You can always cancel.
              </FieldDescription>
              <FieldError errors={[errors.cancellationCutoffMinutes]} />
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Confirmation</CardTitle>
          <CardDescription>Whether bookings are accepted automatically or need your approval.</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field orientation="horizontal">
              <Controller
                control={form.control}
                name="autoConfirm"
                render={({ field }) => (
                  <Switch id="autoConfirm" checked={field.value} onCheckedChange={field.onChange} />
                )}
              />
              <FieldLabel htmlFor="autoConfirm">Confirm bookings automatically</FieldLabel>
            </Field>
            <FieldDescription>
              Off: new bookings wait as pending and you confirm each one. Pending bookings block the time until they
              are confirmed, cancelled or expire.
            </FieldDescription>
            <Field data-invalid={!!errors.pendingHoldMinutes}>
              <FieldLabel htmlFor="pendingHoldMinutes">Hold time for pending bookings (minutes)</FieldLabel>
              <Input id="pendingHoldMinutes" type="number" min={1} max={1440} aria-invalid={!!errors.pendingHoldMinutes} {...number("pendingHoldMinutes")} />
              <FieldDescription>A pending booking you do not confirm in time expires and frees the slot.</FieldDescription>
              <FieldError errors={[errors.pendingHoldMinutes]} />
            </Field>
          </FieldGroup>
        </CardContent>
        <CardFooter className="flex-col items-stretch gap-3">
          <FieldError errors={[errors.root]} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => form.reset(initial)} disabled={!isDirty}>
              Discard changes
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting || !isDirty}>
              {form.formState.isSubmitting ? "Saving..." : "Save settings"}
            </Button>
          </div>
        </CardFooter>
      </Card>
    </form>
  );
}
