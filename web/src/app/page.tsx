import Link from "next/link";
import { getPublic, tileColor, type StoreApp } from "@/lib/api";

export const dynamic = "force-dynamic";

export default async function StoreHome() {
  const data = await getPublic<{ apps: StoreApp[]; next_page: number | null }>("/v1/store/apps");
  const apps = data?.apps ?? [];
  return (
    <>
      <nav aria-label="Store" className="subnav">
        <Link href="/">New and trending</Link>
      </nav>
      <main>
        <h1 style={{ fontSize: 32 }}>New on Emberdock</h1>
        {apps.length === 0 ? (
          <p className="muted">No games yet. Check back soon.</p>
        ) : (
          <div className="grid">
            {apps.map((a) => (
              <Link
                key={a.app_id}
                href={`/app/${a.app_id}`}
                style={{ display: "flex", flexDirection: "column", gap: 8 }}
              >
                <div className="tile" style={{ background: tileColor(a.app_id) }}>
                  {a.name}
                </div>
                <span style={{ fontSize: 14 }}>{a.name}</span>
                <span className="muted" style={{ fontSize: 13 }}>
                  {a.developer} · Free
                </span>
              </Link>
            ))}
          </div>
        )}
      </main>
    </>
  );
}
