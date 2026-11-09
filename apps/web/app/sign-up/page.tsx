import { Suspense } from "react";
import { SignUpForm } from "@/features/account/components/sign-up-form";

export default function SignUpPage() {
  return (
    <Suspense>
      <SignUpForm />
    </Suspense>
  );
}
