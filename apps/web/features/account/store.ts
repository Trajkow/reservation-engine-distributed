import { create } from "zustand";

export type OnboardingChoice = "PROVIDER" | "CONSUMER";

type OnboardingState = {
  choice: OnboardingChoice | null;
  choose: (choice: OnboardingChoice | null) => void;
};

/** Which onboarding path the account picked (kept out of the URL so a refresh starts at the choice). */
export const useOnboardingStore = create<OnboardingState>((set) => ({
  choice: null,
  choose: (choice) => set({ choice }),
}));
