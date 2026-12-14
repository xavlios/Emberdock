import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AddToLibrary } from "@/components/AddToLibrary";
import { formatSize, getPublic, tileColor, type StoreApp } from "@/lib/api";

export const dynamic = "force-dynamic";
const valid = (id: string) => /^app_[0-9A-Za-z]{12}$/.test(id);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ appId: string }>;
}): Promise<Metadata> {
  const { appId } = await params;
  const app = valid(appId) ? await getPublic<StoreApp>(`/v1/store/apps/${appId}`) : null;
  return { title: app?.name ?? "Not found" };
}

export default async function AppPage({ params }: { params: Promise<{ appId: string }> }) {
  const { appId } = await params;
  if (!valid(appId)) notFound();
  const app = await getPublic<StoreApp>(`/v1/store/apps/${appId}`);
  if (!app) notFound();

  return (
    <main>
      <div className="muted" style={{ fontSize: 13 }}>
        Store › <span style={{ color: "var(--text)" }}>{app.name}</span>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 32, alignItems: "flex-start" }}>
        <div
          style={{
            flex: "3 1 520px",
            minWidth: 0,
            display: "flex",
            flexDirection: "column",
            gap: 24,
          }}
        >
          <div
            aria-hidden="true"
            style={{ aspectRatio: "16 / 9", borderRadius: 14, background: tileColor(app.app_id) }}
          />
          <section
            aria-labelledby="about"
            style={{ display: "flex", flexDirection: "column", gap: 12 }}
          >
            <h2 id="about" style={{ fontSize: 22 }}>
              About this game
            </h2>
            {/* Plain text, escaped by React. Line breaks kept; no HTML is ever rendered from developers. */}
            <p
              style={{
                margin: 0,
                lineHeight: 1.65,
                color: "#c9c4be",
                whiteSpace: "pre-line",
                maxWidth: "68ch",
              }}
            >
              {app.description || "The developer hasn't written a description yet."}
            </p>
          </section>
        </div>
        <aside aria-label="Get the game" style={{ flex: "1 1 300px", minWidth: 0 }}>
          <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <h1 style={{ fontSize: 36 }}>{app.name}</h1>
              <span className="muted" style={{ fontSize: 14 }}>
                {app.developer}
              </span>
            </div>
            {app.tags.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {app.tags.map((t) => (
                  <span key={t} className="tag">
                    {t}
                  </span>
                ))}
              </div>
            )}
            <span style={{ fontSize: 26, fontWeight: 700 }}>Free</span>
            <AddToLibrary appId={app.app_id} />
            <span className="muted" style={{ fontSize: 13 }}>
              Download size: {formatSize(app.size)}
            </span>
          </div>
        </aside>
      </div>
    </main>
  );
}
