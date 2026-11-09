"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SignInInput, SignUpInput } from "@/lib/schemas/auth";
import type { OnboardingInput } from "@/lib/schemas/accounts";
import { getMe, onboard, signIn, signOut, signUp } from "./api";

export const ME_KEY = ["me"] as const;

/** The current account, or `null` when signed out. */
export function useMe() {
  return useQuery({ queryKey: ME_KEY, queryFn: getMe });
}

export function useSignUp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SignUpInput) => signUp(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ME_KEY }),
  });
}

export function useSignIn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SignInInput) => signIn(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ME_KEY }),
  });
}

export function useSignOut() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: signOut,
    onSuccess: () => {
      qc.setQueryData(ME_KEY, null);
      // Drop anything fetched as the previous account.
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
    },
  });
}

export function useOnboard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: OnboardingInput) => onboard(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ME_KEY }),
  });
}

/** After auth/onboarding: fetch fresh account data so the caller can route by role. */
export function useFetchMe() {
  const qc = useQueryClient();
  return () => qc.fetchQuery({ queryKey: ME_KEY, queryFn: getMe, staleTime: 0 });
}
