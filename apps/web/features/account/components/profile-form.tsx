"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { ErrorState } from "@/components/error-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/api";
import { errorMessage } from "@/lib/error-messages";
import { applyIssues } from "@/lib/forms";
import { meSchema, type Me } from "@/lib/schemas/accounts";
import { profileFormSchema, type ProfileForm } from "@/lib/schemas/reservations";
import { ME_KEY, useMe } from "../hooks";

function useUpdateProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { name: string; dateOfBirth: string | null }) =>
      meSchema.parse(await apiFetch<unknown>("/api/accounts/me", { method: "PATCH", body: input })),
    onSuccess: (me) => qc.setQueryData(ME_KEY, me),
  });
}

export function ProfileFormCard() {
  const me = useMe();
  if (me.isError) return <ErrorState error={me.error} onRetry={() => me.refetch()} />;
  if (!me.data) return <PageSkeleton />;
  return <Loaded me={me.data} />;
}

function Loaded({ me }: { me: Me }) {
  const update = useUpdateProfile();
  const initial: ProfileForm = { name: me.name, dateOfBirth: me.consumer?.dateOfBirth ?? "" };
  const form = useForm<ProfileForm>({ resolver: zodResolver(profileFormSchema), values: initial });
  const { errors, isDirty } = form.formState;

  async function onSubmit(values: ProfileForm) {
    try {
      await update.mutateAsync({ name: values.name, dateOfBirth: values.dateOfBirth === "" ? null : values.dateOfBirth });
      toast.success("Profile saved");
    } catch (err) {
      if (applyIssues(err, form.setError, ["name", "dateOfBirth"])) return;
      form.setError("root", { message: errorMessage(err) });
    }
  }

  return (
    <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-6">
      <p className="text-subhead text-muted-foreground">{me.email}</p>
      <FieldGroup variant="grouped">
        <Field data-invalid={!!errors.name}>
          <FieldLabel htmlFor="name" className="text-footnote text-muted-foreground">
            Name
          </FieldLabel>
          <Input id="name" autoComplete="name" aria-invalid={!!errors.name} {...form.register("name")} />
          <FieldError errors={[errors.name]} />
        </Field>
        <Field data-invalid={!!errors.dateOfBirth}>
          <FieldLabel htmlFor="dateOfBirth" className="text-footnote text-muted-foreground">
            Date of birth (optional)
          </FieldLabel>
          <Input id="dateOfBirth" type="date" aria-invalid={!!errors.dateOfBirth} {...form.register("dateOfBirth")} />
          <FieldError errors={[errors.dateOfBirth]} />
        </Field>
      </FieldGroup>
      <FieldError errors={[errors.root]} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" size="lg" disabled={!isDirty} onClick={() => form.reset(initial)}>
          Discard changes
        </Button>
        <Button type="submit" size="lg" disabled={!isDirty || form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Saving..." : "Save"}
        </Button>
      </div>
    </form>
  );
}
