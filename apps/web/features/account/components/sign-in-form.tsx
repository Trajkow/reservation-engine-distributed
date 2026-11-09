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
import { signInSchema, type SignInInput } from "@/lib/schemas/auth";
import { useSignIn } from "../hooks";
import { AuthShell } from "./auth-shell";
import { useAfterAuth } from "./use-after-auth";

export function SignInForm() {
  const signIn = useSignIn();
  const continueAfterAuth = useAfterAuth();
  const form = useForm<SignInInput>({
    resolver: zodResolver(signInSchema),
    defaultValues: { email: "", password: "" },
  });
  const { errors } = form.formState;

  async function onSubmit(values: SignInInput) {
    try {
      await signIn.mutateAsync(values);
      await continueAfterAuth();
    } catch (err) {
      if (applyIssues(err, form.setError, ["email", "password"])) return;
      form.setError("root", {
        message:
          err instanceof ApiError && err.status === 401 ? "Invalid email or password" : errorMessage(err, "Could not sign in"),
      });
    }
  }

  return (
    <AuthShell title="Sign in" subtitle="Welcome back.">
      <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
        <FieldGroup variant="grouped">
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
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              aria-invalid={!!errors.password}
              {...form.register("password")}
            />
            <FieldError errors={[errors.password]} />
          </Field>
        </FieldGroup>
        <FieldError errors={[errors.root]} />
        <Button type="submit" size="lg" className="w-full" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Signing in..." : "Continue"}
        </Button>
        <p className="text-center text-subhead text-muted-foreground">
          New here?{" "}
          <Link href="/sign-up" className="font-medium text-accent-link hover:underline">
            Create an account
          </Link>
        </p>
      </form>
    </AuthShell>
  );
}
