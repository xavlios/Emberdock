"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { call } from "@/lib/api";

/** A form that POSTs its fields (plus `extra`) to the API and shows `done` on success. */
export function SimpleForm(props: {
  title: string;
  path: string;
  submit: string;
  done: ReactNode;
  extra?: Record<string, string>;
  children: ReactNode;
}) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState("");

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setState("busy");
    setError("");
    try {
      await call("POST", props.path, {
        ...Object.fromEntries(new FormData(e.currentTarget)),
        ...props.extra,
      });
      setState("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setState("idle");
    }
  }

  return (
    <form className="auth" onSubmit={(e) => void onSubmit(e)}>
      <h1>{props.title}</h1>
      {state === "done" ? (
        <div role="status">{props.done}</div>
      ) : (
        <>
          {props.children}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="btn btn-primary" disabled={state === "busy"}>
            {props.submit}
          </button>
        </>
      )}
    </form>
  );
}
