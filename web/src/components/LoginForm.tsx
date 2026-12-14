"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { call } from "@/lib/api";
import { safeNext } from "@/lib/safeNext";

export function LoginForm({ next }: { next?: string }) {
  const router = useRouter();
  const [needsCode, setNeedsCode] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      await call("POST", "/v1/auth/login", {
        email: f.get("email"),
        password: f.get("password"),
        ...(needsCode && { totp_code: f.get("totp_code") }),
      });
      router.push(safeNext(next));
      router.refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Login failed.";
      if (msg === "Enter your 2FA code.") setNeedsCode(true);
      setError(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="auth" onSubmit={(e) => void submit(e)}>
      <h1>Log in</h1>
      <label>
        Email
        <input name="email" type="email" autoComplete="email" required />
      </label>
      <label>
        Password
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      {needsCode && (
        <label>
          2FA code
          <input
            name="totp_code"
            inputMode="numeric"
            pattern="\d{6}"
            autoComplete="one-time-code"
            required
            autoFocus
          />
        </label>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button className="btn btn-primary" disabled={busy}>
        {busy ? "Logging in…" : "Log in"}
      </button>
      <p className="muted" style={{ fontSize: 14 }}>
        <Link href="/reset-password">Forgot your password?</Link> ·{" "}
        <Link href="/signup">Create an account</Link>
      </p>
    </form>
  );
}
