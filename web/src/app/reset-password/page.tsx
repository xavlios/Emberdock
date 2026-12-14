import type { Metadata } from "next";
import Link from "next/link";
import { SimpleForm } from "@/components/SimpleForm";

export const metadata: Metadata = { title: "Reset password" };

export default async function ResetPassword({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  if (!token) {
    return (
      <SimpleForm
        title="Reset your password"
        path="/v1/auth/password-reset/request"
        submit="Email me a link"
        done={
          <p>If that email has an account, a reset link is on its way. It works for 30 minutes.</p>
        }
      >
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
      </SimpleForm>
    );
  }
  return (
    <SimpleForm
      title="Choose a new password"
      path="/v1/auth/password-reset/confirm"
      submit="Set password"
      extra={{ token }}
      done={
        <p>
          Password changed. You've been logged out everywhere. <Link href="/login">Log in</Link>.
        </p>
      }
    >
      <label>
        New password (at least 12 characters)
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={256}
          required
        />
      </label>
    </SimpleForm>
  );
}
