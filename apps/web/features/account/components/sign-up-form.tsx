"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api";
import { errorMessage } from "@/lib/error-messages";
import { applyIssues } from "@/lib/forms";
import { signUpSchema, type SignUpInput } from "@/lib/schemas/auth";
import { useSignUp } from "../hooks";
import { AuthShell } from "./auth-shell";
import { useAfterAuth } from "./use-after-auth";

export function SignUpForm() {
  const signUp = useSignUp();
  const continueAfterAuth = useAfterAuth();
  const form = useForm<SignUpInput>({
    resolver: zodResolver(signUpSchema),
    defaultValues: { name: "", email: "", password: "" },
  });
  const { errors } = form.formState;

  async function onSubmit(values: SignUpInput) {
    try {
      await signUp.mutateAsync(values);
      await continueAfterAuth();
    } catch (err) {
      if (applyIssues(err, form.setError, ["name", "email", "password"])) return;
      if (err instanceof ApiError && err.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") {
        form.setError("email", { message: "An account with this email already exists" });
      } else {
        form.setError("root", { message: errorMessage(err, "Could not create the account") });
      }
    }
  }

  return (
    <AuthShell title="Create your account" subtitle="You will choose whether you offer services or book them next.">
      <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
        <FieldGroup variant="grouped">
          <Field data-invalid={!!errors.name}>
            <FieldLabel htmlFor="name" className="text-footnote text-muted-foreground">
              Name
            </FieldLabel>
            <Input id="name" autoComplete="name" aria-invalid={!!errors.name} {...form.register("name")} />
            <FieldError errors={[errors.name]} />
          </Field>
          <Field data-invalid={!!errors.email}>
            <FieldLabel htmlFor="email" className="text-footnote text-muted-foreground">
              Email
            </FieldLabel>
            <Input id="email" type="email" autoComplete="email" aria-invalid={!!errors.email} {...form.register("email")} />
            <FieldError errors={[errors.email]} />
          </Field>
          <Field data-invalid={!!errors.password}>
            <FieldLabel htmlFor="password" className="text-footnote text-muted-foreground">
              Password
            </FieldLabel>
            <Input id="password" type="password" autoComplete="new-password" aria-invalid={!!errors.password} {...form.register("password")} />
            <FieldError errors={[errors.password]} />
          </Field>
        </FieldGroup>
        <FieldError errors={[errors.root]} />
        <Button type="submit" size="lg" className="w-full" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Creating account..." : "Continue"}
        </Button>
        <p className="text-center text-subhead text-muted-foreground">
          Already have an account?{" "}
          <Link href="/sign-in" className="font-medium text-accent-link hover:underline">
            Sign in
          </Link>
        </p>
      </form>
    </AuthShell>
  );
}
