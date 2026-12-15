"use client";

import { useCallback, useRef, type FormEvent } from "react";

/**
 * Cloudflare Turnstile, loaded only when someone starts using a form, so no
 * page pays for it up front, and rendered "interaction-only": most people
 * never see it. The widget puts its token in a hidden cf-turnstile-response
 * field inside the form, which the form sends on to the API route that
 * checks it (lib/turnstile). Off
 * when NEXT_PUBLIC_TURNSTILE_SITE_KEY isn't set; the key is read at build
 * time, so setting it means building again.
 */

type Api = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id: string) => void;
};

export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

let script: Promise<Api> | null = null;

function loadScript(): Promise<Api> {
  script ??= new Promise((resolve, reject) => {
    const w = window as unknown as { turnstile?: Api };
    if (w.turnstile) return resolve(w.turnstile);
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => (w.turnstile ? resolve(w.turnstile) : reject(new Error("turnstile missing")));
    s.onerror = () => {
      script = null;
      reject(new Error("turnstile failed to load"));
    };
    document.head.appendChild(s);
  });
  return script;
}

/**
 * Renders the widget into `el` once, and calls onToken with each token,
 * onToken("") when it can't run (send without one), and onToken(null) when a
 * token expired (Turnstile fetches a new one: wait for it). `action` names
 * the form; the server checks it.
 */
export async function mountTurnstile(el: HTMLElement, onToken: (token: string | null) => void, action: string): Promise<void> {
  if (!TURNSTILE_SITE_KEY || el.dataset.turnstile) return;
  el.dataset.turnstile = "loading";
  try {
    const api = await loadScript();
    el.dataset.turnstileId = api.render(el, {
      sitekey: TURNSTILE_SITE_KEY,
      action,
      appearance: "interaction-only",
      size: "flexible",
      theme: document.documentElement.dataset.theme === "light" ? "light" : "dark",
      callback: (token: string) => onToken(token),
      "expired-callback": () => onToken(null),
      "error-callback": () => onToken(""),
    });
    el.dataset.turnstile = "ready";
  } catch {
    delete el.dataset.turnstileId;
    delete el.dataset.turnstile;
    onToken("");
  }
}

/** A token is good for one check: after the server has used it (an error came back), get a fresh one. */
export async function resetTurnstile(el: HTMLElement | null): Promise<void> {
  const id = el?.dataset.turnstileId;
  if (!TURNSTILE_SITE_KEY || !id) return;
  try {
    (await loadScript()).reset(id);
  } catch {
    // Not loaded: nothing to reset.
  }
}

/**
 * Turnstile on one form. Spread `formProps` on the <form>, put `widget` (a ref) on
 * an element inside it (only when `on`), and call `reset` whenever the server
 * answers with an error, since the token it had is spent. Pressing submit
 * before Turnstile has decided waits for it, then submits.
 */
export function useTurnstile(action: string) {
  const form = useRef<HTMLFormElement | null>(null);
  const widget = useRef<HTMLDivElement | null>(null);
  // Turnstile's latest answer: null until it has one ("" when it couldn't run).
  const token = useRef<string | null>(null);
  const waiting = useRef(false);

  const start = useCallback(() => {
    if (!TURNSTILE_SITE_KEY || !widget.current) return;
    void mountTurnstile(
      widget.current,
      (t) => {
        token.current = t;
        // A new token (or none at all) lets a waiting press go; an expired one (null) keeps it waiting.
        if (waiting.current && t !== null) {
          waiting.current = false;
          form.current?.requestSubmit();
        }
      },
      action,
    );
  }, [action]);

  const onSubmit = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      if (!TURNSTILE_SITE_KEY || token.current !== null) return;
      // Turnstile hasn't answered yet: wait for it, then send.
      e.preventDefault();
      waiting.current = true;
      start();
    },
    [start],
  );

  const reset = useCallback(() => {
    token.current = null;
    void resetTurnstile(widget.current);
  }, []);

  // Callback refs, so a render never reads a ref.
  const formRef = useCallback((el: HTMLFormElement | null) => {
    form.current = el;
  }, []);
  const widgetEl = useCallback((el: HTMLDivElement | null) => {
    // A new widget (the form was shown again) has no answer yet.
    if (el !== widget.current) token.current = null;
    widget.current = el;
  }, []);

  return {
    on: Boolean(TURNSTILE_SITE_KEY),
    widget: widgetEl,
    reset,
    formProps: { ref: formRef, onFocus: start, onPointerDown: start, onSubmit },
  };
}
