"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { call } from "@/lib/api";

type State = "loading" | "logged-out" | "not-owned" | "adding" | "owned" | "error";

export function AddToLibrary({ appId }: { appId: string }) {
  const [state, setState] = useState<State>("loading");
  const [message, setMessage] = useState("");

  useEffect(() => {
    call<{ app_id: string }[]>("GET", "/v1/library").then(
      (lib) => setState(lib.some((a) => a.app_id === appId) ? "owned" : "not-owned"),
      () => setState("logged-out"),
    );
  }, [appId]);

  async function add() {
    setState("adding");
    try {
      await call("POST", `/v1/library/${appId}`);
      setState("owned");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Something went wrong.");
      setState("error");
    }
  }

  if (state === "logged-out") {
    return (
      <Link href={`/login?next=/app/${appId}`} className="btn btn-primary">
        Log in to add to library
      </Link>
    );
  }
  if (state === "owned") {
    return (
      <p className="ok" role="status">
        In your library. Open Emberdock to install it.
      </p>
    );
  }
  return (
    <>
      <button
        className="btn btn-primary"
        disabled={state === "loading" || state === "adding"}
        onClick={() => void add()}
      >
        {state === "adding" ? "Adding…" : "Add to library"}
      </button>
      {state === "error" && (
        <p className="error" role="alert">
          {message}
        </p>
      )}
    </>
  );
}
