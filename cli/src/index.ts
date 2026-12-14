#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { ApiError, apiClient } from "./api.js";
import { clearCredentials, loadCredentials, saveCredentials } from "./credentials.js";
import { push } from "./push.js";

const HELP = `emberdock: upload and manage your Emberdock games

  emberdock login                          sign in (email, password, 2FA code)
  emberdock logout                         forget the saved sign-in
  emberdock apps                           list your apps
  emberdock push <app-id> <folder> [--branch <name>] [--launch <file>]
                                           upload a folder as a new build
  emberdock builds <app-id>                list builds
  emberdock branch <app-id> <name> <build-id>
                                           point a branch at a build

Environment:
  EMBERDOCK_TOKEN    API token (for CI); overrides the saved sign-in
  EMBERDOCK_API_URL  API base URL (default: ${"https://api.emberdock.example"})
`;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      branch: { type: "string" },
      launch: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd, ...args] = positionals;
  if (!cmd || values.help) return void process.stdout.write(HELP);

  const saved = await loadCredentials();
  const apiUrl = process.env.EMBERDOCK_API_URL ?? saved?.api_url ?? "https://api.emberdock.example";
  const token = process.env.EMBERDOCK_TOKEN ?? saved?.token;
  const api = apiClient(apiUrl, token);
  const need = (n: number, usage: string) => {
    if (args.length !== n) throw new Error(`usage: emberdock ${usage}`);
    return args;
  };

  switch (cmd) {
    case "login": {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const email = await rl.question("Email: ");
      const password = await askHidden(rl, "Password: ");
      const totp = await rl.question("2FA code: ");
      rl.close();
      const res = await apiClient(apiUrl, undefined).post<{ token: string }>("/v1/auth/login", {
        email,
        password,
        totp_code: totp.trim(),
        client: "device",
      });
      const where = await saveCredentials({ api_url: apiUrl, token: res.token, email });
      console.log(`Signed in as ${email}. Saved to ${where}`);
      return;
    }
    case "logout":
      if (saved)
        await apiClient(saved.api_url, saved.token)
          .post("/v1/auth/logout")
          .catch(() => {});
      await clearCredentials();
      console.log("Signed out.");
      return;
    case "apps": {
      const apps = await api.get<{ app_id: string; name: string; status: string }[]>("/v1/apps");
      for (const a of apps) console.log(`${a.app_id}  ${a.status.padEnd(15)} ${a.name}`);
      return;
    }
    case "push": {
      const [appId, dir] = need(2, "push <app-id> <folder> [--branch <name>] [--launch <file>]");
      await push(api, appId!, dir!, {
        branch: values.branch,
        launch: values.launch,
        log: console.log,
      });
      return;
    }
    case "builds": {
      const [appId] = need(1, "builds <app-id>");
      const builds = await api.get<
        { build_id: string; status: string; total_size: number | null; created_at: string }[]
      >(`/v1/apps/${appId}/builds`);
      for (const b of builds) {
        const mb = b.total_size === null ? "-" : `${(b.total_size / 1024 ** 2).toFixed(1)} MiB`;
        console.log(`${b.build_id}  ${b.status.padEnd(15)} ${mb.padStart(12)}  ${b.created_at}`);
      }
      return;
    }
    case "branch": {
      const [appId, name, buildId] = need(3, "branch <app-id> <name> <build-id>");
      await api.put(`/v1/apps/${appId}/branches/${name}`, { build_id: buildId });
      console.log(`Branch "${name}" now points to ${buildId}`);
      return;
    }
    default:
      throw new Error(`unknown command "${cmd}". Run emberdock --help`);
  }
}

/** Reads a line without echoing it to the terminal. */
async function askHidden(rl: ReturnType<typeof createInterface>, prompt: string) {
  const out = rl as unknown as { _writeToOutput?: ((s: string) => void) | undefined };
  const original = out._writeToOutput;
  process.stdout.write(prompt);
  out._writeToOutput = () => {};
  try {
    return await rl.question("");
  } finally {
    out._writeToOutput = original;
    process.stdout.write("\n");
  }
}

main().catch((err: unknown) => {
  if (err instanceof ApiError) {
    console.error(
      `Error: ${err.message} (${err.code}${err.requestId ? `, request ${err.requestId}` : ""})`,
    );
  } else if (err instanceof TypeError && err.message === "fetch failed") {
    console.error(
      `Error: can't reach the Emberdock API. Check EMBERDOCK_API_URL and your connection.`,
    );
  } else {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  }
  process.exit(1);
});
