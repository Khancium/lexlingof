"use client";

import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { api, getErrorMessage } from "@/lib/api";
import { TermsAcknowledgement } from "@/components/terms-acknowledgement";
import { formatEffectiveDate, renderTermsContent } from "@/components/terms-content";

const schema = z
  .object({
    email: z.string().email("Enter a valid email"),
    password: z.string().min(8, "Password must be at least 8 characters"),
    confirmPassword: z.string(),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });
type FormValues = z.infer<typeof schema>;

export default function RegisterPage() {
  const { register: registerUser } = useAuth();
  const router = useRouter();
  const [serverError, setServerError] = useState<string | null>(null);
  const [termsVersion, setTermsVersion] = useState<string | null>(null);
  const [termsContent, setTermsContent] = useState<string | null>(null);
  const [termsLoadError, setTermsLoadError] = useState(false);
  const [acknowledgementItems, setAcknowledgementItems] = useState<string[] | null>(null);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ resolver: zodResolver(schema) });

  // Fetched once up front so the exact version string is ready the moment
  // the user checks the box -- the backend re-validates this matches the
  // current version at submit time regardless (see auth.service.ts).
  useEffect(() => {
    api.terms
      .get()
      .then((t) => {
        setTermsVersion(t.version);
        setTermsContent(t.content.replace("{{EFFECTIVE_DATE}}", formatEffectiveDate()));
        setAcknowledgementItems(t.acknowledgementItems ?? null);
      })
      .catch(() => {
        setTermsVersion(null);
        setTermsLoadError(true);
      });
  }, []);

  async function onSubmit(values: FormValues) {
    if (!termsVersion) {
      setServerError("Terms and Conditions could not be loaded -- please refresh and try again.");
      return;
    }
    setServerError(null);
    try {
      await registerUser(values.email, values.password, termsVersion);
      router.push("/onboarding");
    } catch (err) {
      setServerError(getErrorMessage(err, "Registration failed"));
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-muted px-4">
      <div className="card-duo w-full max-w-md rounded-3xl bg-surface p-8 shadow-sm border border-border">
        <h1 className="mb-6 text-2xl font-bold text-ink">Create Account</h1>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div>
            <input
              {...register("email")}
              type="email"
              placeholder="Email"
              autoComplete="email"
              className="w-full rounded-lg bg-surface-card px-4 py-3 text-ink placeholder:text-gray-400 outline-none ring-1 ring-border focus:ring-2 focus:ring-brand"
            />
            {errors.email && <p className="mt-1 text-xs text-danger-dark">{errors.email.message}</p>}
          </div>

          <div>
            <input
              {...register("password")}
              type="password"
              placeholder="Password"
              autoComplete="new-password"
              className="w-full rounded-lg bg-surface-card px-4 py-3 text-ink placeholder:text-gray-400 outline-none ring-1 ring-border focus:ring-2 focus:ring-brand"
            />
            {errors.password && <p className="mt-1 text-xs text-danger-dark">{errors.password.message}</p>}
          </div>

          <div>
            <input
              {...register("confirmPassword")}
              type="password"
              placeholder="Confirm password"
              autoComplete="new-password"
              className="w-full rounded-lg bg-surface-card px-4 py-3 text-ink placeholder:text-gray-400 outline-none ring-1 ring-border focus:ring-2 focus:ring-brand"
            />
            {errors.confirmPassword && <p className="mt-1 text-xs text-danger-dark">{errors.confirmPassword.message}</p>}
          </div>

          <div className="space-y-2 rounded-lg bg-surface-card p-3">
            <p className="text-sm font-medium text-ink">Terms and Conditions</p>
            <div className="h-40 overflow-y-auto rounded-lg border border-border bg-surface p-3">
              {termsContent ? (
                <div className="space-y-2 [&_h1]:text-base [&_h2]:mt-3 [&_h2]:text-sm">{renderTermsContent(termsContent)}</div>
              ) : termsLoadError ? (
                <p className="text-sm text-danger-dark">Could not load the Terms and Conditions -- please refresh and try again.</p>
              ) : (
                <p className="text-sm text-ink-muted">Loading...</p>
              )}
            </div>
            <p className="text-xs text-ink-muted">
              Full page:{" "}
              <Link href="/terms" target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">
                open Terms and Conditions
              </Link>
            </p>
            {acknowledgementItems ? (
              <TermsAcknowledgement items={acknowledgementItems} onAgreedChange={setTermsAccepted} />
            ) : termsLoadError ? null : (
              <p className="text-sm text-ink-muted">Loading...</p>
            )}
          </div>

          {serverError && <p className="text-sm text-danger-dark">{serverError}</p>}

          <button
            type="submit"
            disabled={isSubmitting || !termsAccepted || !termsVersion}
            className="btn-duo w-full bg-brand py-3 font-semibold text-ink-inverted transition hover:bg-brand-dark disabled:opacity-50"
          >
            {isSubmitting ? "Creating account..." : "Register"}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-ink-muted">
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-brand hover:underline">
            Log in
          </Link>
        </p>
      </div>
    </div>
  );
}
