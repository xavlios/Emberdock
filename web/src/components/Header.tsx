"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { call } from "@/lib/api";

interface Me {
  email: string;
}

export function Header() {
  const path = usePathname();
  const [me, setMe] = useState<Me | null | undefined>(undefined);

  useEffect(() => {
    call<Me>("GET", "/v1/me").then(setMe, () => setMe(null));
  }, [path]);

  async function logout() {
    await call("POST", "/v1/auth/logout").catch(() => {});
    setMe(null);
  }

  const current = (p: string) =>
    path === p || (p === "/" && path.startsWith("/app/")) ? "page" : undefined;
  return (
    <header className="topbar">
      <Link href="/" className="brand">
        <svg width="26" height="26" viewBox="0 0 28 28" aria-hidden="true">
          <path
            d="M14 3c2 4 7 7 7 13a7 7 0 0 1-14 0c0-3 1.5-5 3-6.5 0 2.5 1.5 4 3 4-1-4 0-7.5 1-10.5z"
            fill="#FF7A3D"
          />
        </svg>
        Emberdock
      </Link>
      <nav aria-label="Main" className="nav">
        <Link href="/" aria-current={current("/")}>
          STORE
        </Link>
        <Link href="/library" aria-current={current("/library")}>
          LIBRARY
        </Link>
      </nav>
      <div className="account">
        {me === undefined ? null : me ? (
          <>
            <span className="muted">{me.email}</span>
            <button className="btn" onClick={() => void logout()}>
              Log out
            </button>
          </>
        ) : (
          <>
            <Link href="/login">Log in</Link>
            <Link href="/signup" className="btn btn-primary">
              Sign up
            </Link>
          </>
        )}
      </div>
    </header>
  );
}
