import type { Metadata } from "next";
import Link from "next/link";
import { SimpleForm } from "@/components/SimpleForm";

export const metadata: Metadata = { title: "Confirm email" };

// A button press confirms, instead of confirming on page load, so link scanners in email apps
// can't use up the link.
export default async function VerifyEmail({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token = "" } = await searchParams;
  return (
    <SimpleForm
      title="Confirm your email"
      path="/v1/auth/verify-email"
      submit="Confirm email"
      extra={{ token }}
      done={
        <p>
          Email confirmed. <Link href="/">Go to the store</Link>.
        </p>
      }
    >
      <p className="muted">Press the button to confirm this email address.</p>
    </SimpleForm>
  );
}
