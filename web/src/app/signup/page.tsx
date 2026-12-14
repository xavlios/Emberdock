import type { Metadata } from "next";
import Link from "next/link";
import { SimpleForm } from "@/components/SimpleForm";

export const metadata: Metadata = { title: "Sign up" };

export default function Signup() {
  return (
    <SimpleForm
      title="Create your account"
      path="/v1/auth/signup"
      submit="Sign up"
      done={
        <p>
          Check your email for a link to confirm your address, then{" "}
          <Link href="/login">log in</Link>.
        </p>
      }
    >
      <label>
        Email
        <input name="email" type="email" autoComplete="email" required />
      </label>
      <label>
        Password (at least 12 characters)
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
