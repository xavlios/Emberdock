import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  api,
  errorText,
  formatPlaytime,
  formatSize,
  tileColor,
  type Game,
  type Progress,
  type User,
} from "./api";

type View = { kind: "home" } | { kind: "game"; appId: string } | { kind: "downloads" };

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => {
    api.session().then(setUser, () => setUser(null));
  }, []);
  if (user === undefined) return null;
  if (user === null) return <Login onLogin={setUser} />;
  return <Client user={user} onLogout={() => setUser(null)} />;
}

function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [needsCode, setNeedsCode] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      const field = (name: string) => (f.get(name) as string | null) ?? "";
      onLogin(
        await api.login(field("email"), field("password"), needsCode ? field("code") : undefined),
      );
    } catch (err) {
      const msg = errorText(err);
      if (msg === "Enter your 2FA code.") setNeedsCode(true);
      setError(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <form className="login" onSubmit={(e) => void submit(e)}>
        <Brand />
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
              name="code"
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
        <button type="button" className="btn" onClick={() => void api.openStore("/signup")}>
          Create an account
        </button>
      </form>
    </div>
  );
}

function Client({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [games, setGames] = useState<Game[]>([]);
  const [view, setView] = useState<View>({ kind: "home" });
  const [filter, setFilter] = useState("");
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  const refresh = useCallback(() => {
    api.library().then(setGames, (e) => setErrors((x) => ({ ...x, library: errorText(e) })));
  }, []);

  useEffect(() => {
    refresh();
    const unlisten = [
      listen<Progress>("download-progress", (e) =>
        setProgress((p) => ({ ...p, [e.payload.app_id]: e.payload })),
      ),
      listen<string>("game-exited", () => refresh()),
    ];
    return () => unlisten.forEach((u) => void u.then((f) => f()));
  }, [refresh]);

  async function install(appId: string) {
    setErrors((x) => without(x, appId));
    setProgress((p) => ({ ...p, [appId]: { app_id: appId, done: 0, total: 1 } }));
    try {
      await api.install(appId);
    } catch (e) {
      setErrors((x) => ({ ...x, [appId]: errorText(e) }));
    } finally {
      setProgress((p) => without(p, appId));
      refresh();
    }
  }

  async function run(appId: string, action: () => Promise<void>) {
    try {
      await action();
    } catch (e) {
      setErrors((x) => ({ ...x, [appId]: errorText(e) }));
    }
    refresh();
  }

  const shown = useMemo(
    () => games.filter((g) => g.name.toLowerCase().includes(filter.trim().toLowerCase())),
    [games, filter],
  );
  const active = Object.values(progress)[0];
  const activeGame = active && games.find((g) => g.app_id === active.app_id);
  const selected = view.kind === "game" ? games.find((g) => g.app_id === view.appId) : undefined;

  return (
    <div className="shell">
      <header className="topbar">
        <Brand />
        <nav aria-label="Main" className="tabs">
          <button onClick={() => void api.openStore("/")}>STORE</button>
          <button
            aria-current={view.kind !== "downloads" ? "page" : undefined}
            onClick={() => setView({ kind: "home" })}
          >
            LIBRARY
          </button>
          <button
            aria-current={view.kind === "downloads" ? "page" : undefined}
            onClick={() => setView({ kind: "downloads" })}
          >
            DOWNLOADS
          </button>
        </nav>
        <div className="account">
          <span className="muted">{user.email}</span>
          <button className="btn" onClick={() => void api.logout().then(onLogout)}>
            Log out
          </button>
        </div>
      </header>

      <div className="body">
        <aside className="sidebar" aria-label="Your games">
          <button
            className="home-link"
            aria-current={view.kind === "home" ? "page" : undefined}
            onClick={() => setView({ kind: "home" })}
          >
            Home
          </button>
          <label className="section-label" htmlFor="filter">
            YOUR GAMES ({games.length})
          </label>
          <input
            id="filter"
            type="search"
            placeholder="Search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {shown.map((g) => (
            <button
              key={g.app_id}
              className={`game-link${g.installed_build ? "" : " not-installed"}`}
              aria-current={view.kind === "game" && view.appId === g.app_id ? "page" : undefined}
              onClick={() => setView({ kind: "game", appId: g.app_id })}
            >
              <span className="swatch" style={{ background: tileColor(g.app_id) }} />
              {g.name}
              {progress[g.app_id] && <Percent p={progress[g.app_id]!} />}
            </button>
          ))}
        </aside>

        <main className="content">
          {errors.library && (
            <p className="error pad" role="alert">
              {errors.library}
            </p>
          )}
          {view.kind === "home" && (
            <Home games={games} open={(appId) => setView({ kind: "game", appId })} />
          )}
          {view.kind === "downloads" && (
            <Downloads
              games={games}
              progress={progress}
              cancel={(id) => void api.cancelInstall(id)}
            />
          )}
          {selected && (
            <GamePage
              game={selected}
              progress={progress[selected.app_id]}
              error={errors[selected.app_id]}
              onInstall={() => void install(selected.app_id)}
              onPlay={() => void run(selected.app_id, () => api.launch(selected.app_id))}
              onUninstall={() => void run(selected.app_id, () => api.uninstall(selected.app_id))}
              onCancel={() => void api.cancelInstall(selected.app_id)}
            />
          )}
        </main>
      </div>

      <footer className="statusbar">
        <button className="btn" onClick={() => void api.openStore("/")}>
          Browse the store
        </button>
        <span style={{ margin: "0 auto", display: "flex", alignItems: "center", gap: 12 }}>
          {active && activeGame ? (
            <>
              Downloading {activeGame.name}
              <span className="bar" style={{ width: 160 }}>
                <span style={{ width: `${pct(active)}%` }} />
              </span>
              {pct(active)}%
            </>
          ) : (
            "No downloads"
          )}
        </span>
      </footer>
    </div>
  );
}

function Home({ games, open }: { games: Game[]; open: (appId: string) => void }) {
  if (games.length === 0) {
    return (
      <div className="pad">
        <h1>Your library is empty</h1>
        <p className="muted">Add games from the store and they'll show up here.</p>
        <div>
          <button className="btn btn-primary" onClick={() => void api.openStore("/")}>
            Open the store
          </button>
        </div>
      </div>
    );
  }
  const recent = games
    .filter((g) => g.playtime_seconds > 0)
    .sort((a, b) => b.playtime_seconds - a.playtime_seconds);
  return (
    <div className="pad">
      {recent.length > 0 && (
        <Shelf title="Recently played" games={recent.slice(0, 6)} open={open} />
      )}
      <Shelf title="All games" games={games} open={open} />
    </div>
  );
}

function Shelf({
  title,
  games,
  open,
}: {
  title: string;
  games: Game[];
  open: (appId: string) => void;
}) {
  return (
    <section aria-label={title} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <h2 style={{ fontSize: 20 }}>{title}</h2>
      <div className="shelf">
        {games.map((g) => (
          <button
            key={g.app_id}
            className="tile"
            style={{ background: tileColor(g.app_id) }}
            onClick={() => open(g.app_id)}
          >
            {g.name}
            <small>
              {g.installed_build
                ? g.playtime_seconds
                  ? formatPlaytime(g.playtime_seconds) + " played"
                  : "Installed"
                : "Not installed"}
            </small>
          </button>
        ))}
      </div>
    </section>
  );
}

function GamePage(props: {
  game: Game;
  progress: Progress | undefined;
  error: string | undefined;
  onInstall: () => void;
  onPlay: () => void;
  onUninstall: () => void;
  onCancel: () => void;
}) {
  const { game, progress } = props;
  return (
    <div>
      <div className="hero" style={{ background: tileColor(game.app_id) }}>
        <h1>{game.name}</h1>
      </div>
      <div className="playbar">
        {progress ? (
          <>
            <button className="btn" onClick={props.onCancel}>
              Cancel
            </button>
            <div className="stat" style={{ minWidth: 240 }}>
              <div className="label">DOWNLOADING · {pct(progress)}%</div>
              <div className="bar" style={{ marginTop: 8 }}>
                <span style={{ width: `${pct(progress)}%` }} />
              </div>
            </div>
          </>
        ) : game.installed_build ? (
          <button className="btn btn-primary" onClick={props.onPlay}>
            PLAY
          </button>
        ) : (
          <button className="btn btn-primary" onClick={props.onInstall}>
            INSTALL
          </button>
        )}
        <div className="stat">
          <div className="label">PLAY TIME</div>
          <div className="value">{formatPlaytime(game.playtime_seconds)}</div>
        </div>
        <div className="stat">
          <div className="label">SIZE</div>
          <div className="value">{formatSize(game.size)}</div>
        </div>
        <div className="stat">
          <div className="label">DEVELOPER</div>
          <div className="value">{game.developer}</div>
        </div>
        {game.installed_build && !progress && (
          <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
            <button
              className="btn"
              onClick={props.onInstall}
              title="Re-check every file and download anything missing, broken or out of date"
            >
              Update / repair
            </button>
            <button className="btn" onClick={props.onUninstall}>
              Uninstall
            </button>
          </div>
        )}
      </div>
      <div className="pad">
        {props.error && (
          <p className="error" role="alert">
            {props.error}
          </p>
        )}
        <section className="panel" aria-label="About">
          <h2 style={{ fontSize: 18, marginBottom: 10 }}>About</h2>
          <p style={{ margin: 0, whiteSpace: "pre-line", lineHeight: 1.6, color: "#c9c4be" }}>
            {game.description || "No description yet."}
          </p>
        </section>
        <div>
          <button className="btn" onClick={() => void api.openStore(`/app/${game.app_id}`)}>
            Store page
          </button>
        </div>
      </div>
    </div>
  );
}

function Downloads({
  games,
  progress,
  cancel,
}: {
  games: Game[];
  progress: Record<string, Progress>;
  cancel: (id: string) => void;
}) {
  const items = Object.values(progress);
  return (
    <div className="pad">
      <h1>Downloads</h1>
      {items.length === 0 && (
        <p className="muted">
          Nothing downloading. Every file is checked against the developer's signed manifest before
          it's installed.
        </p>
      )}
      {items.map((p) => (
        <section
          key={p.app_id}
          className="panel"
          style={{ display: "flex", alignItems: "center", gap: 20 }}
        >
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 10 }}>
            <h2 style={{ fontSize: 20 }}>
              {games.find((g) => g.app_id === p.app_id)?.name ?? p.app_id}
            </h2>
            <div
              className="bar"
              role="progressbar"
              aria-valuenow={pct(p)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span style={{ width: `${pct(p)}%` }} />
            </div>
            <span className="muted" style={{ fontSize: 13 }}>
              {formatSize(p.done)} of {formatSize(p.total)} · {pct(p)}%
            </span>
          </div>
          <button className="btn" onClick={() => cancel(p.app_id)}>
            Cancel
          </button>
        </section>
      ))}
    </div>
  );
}

function Brand() {
  return (
    <div className="brand">
      <svg width="26" height="26" viewBox="0 0 28 28" aria-hidden="true">
        <path
          d="M14 3c2 4 7 7 7 13a7 7 0 0 1-14 0c0-3 1.5-5 3-6.5 0 2.5 1.5 4 3 4-1-4 0-7.5 1-10.5z"
          fill="#FF7A3D"
        />
      </svg>
      Emberdock
    </div>
  );
}

function Percent({ p }: { p: Progress }) {
  return (
    <span style={{ marginLeft: "auto", fontSize: 12, color: "var(--accent)" }}>{pct(p)}%</span>
  );
}

const without = <T,>(map: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(map).filter(([k]) => k !== key));

const pct = (p: Progress) => (p.total === 0 ? 100 : Math.floor((p.done / p.total) * 100));
