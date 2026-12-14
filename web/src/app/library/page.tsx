"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { call, tileColor, type StoreApp } from "@/lib/api";

export default function Library() {
  const [apps, setApps] = useState<StoreApp[] | null | undefined>(undefined);
  useEffect(() => {
    call<StoreApp[]>("GET", "/v1/library").then(setApps, () => setApps(null));
  }, []);

  return (
    <main>
      <h1 style={{ fontSize: 32 }}>Your library</h1>
      {apps === undefined ? (
        <p className="muted">Loading…</p>
      ) : apps === null ? (
        <p>
          <Link href="/login?next=/library" className="btn btn-primary">
            Log in to see your games
          </Link>
        </p>
      ) : apps.length === 0 ? (
        <p className="muted">
          No games yet. <Link href="/">Browse the store</Link>.
        </p>
      ) : (
        <>
          <p className="muted">Install and play these in the Emberdock app.</p>
          <div className="grid">
            {apps.map((a) => (
              <Link
                key={a.app_id}
                href={`/app/${a.app_id}`}
                className="tile"
                style={{ background: tileColor(a.app_id) }}
              >
                {a.name}
              </Link>
            ))}
          </div>
        </>
      )}
    </main>
  );
}
