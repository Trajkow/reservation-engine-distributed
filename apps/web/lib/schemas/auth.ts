// Mirrors the Better Auth email/password endpoints used by the backend (`emailAndPassword` in backend/src/auth.ts):
// POST /api/auth/sign-up/email { name, email, password } and POST /api/auth/sign-in/email { email, password }.
import { z } from "zod";

export const signUpSchema = z.object({
  name: z.string().trim().min(1, "Enter your name").max(120),
  email: z.email("Enter a valid email address"),
  // Better Auth's default minimum password length is 8.
  password: z.string().min(8, "Use at least 8 characters").max(128),
});

export const signInSchema = z.object({
  email: z.email("Enter a valid email address"),
  password: z.string().min(1, "Enter your password"),
});

export type SignUpInput = z.infer<typeof signUpSchema>;
export type SignInInput = z.infer<typeof signInSchema>;
