import { Suspense } from "react";
import { SignInForm } from "@/features/account/components/sign-in-form";

export default function SignInPage() {
  // The form reads ?next= via useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense>
      <SignInForm />
    </Suspense>
  );
}
