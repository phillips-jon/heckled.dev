/**
 * Checks a Cloudflare Turnstile token with Cloudflare, for the forms a
 * stranger can post to (the form that hands over a page to heckle).
 *
 * OFF with neither key set (development, tests, an install before its keys
 * exist): every token passes and the forms don't show the widget. With the
 * site key but not the secret nothing passes, because the widget is showing
 * and the secret is missing by mistake.
 *
 * The token has to be for this site (heckled.dev on the live site) and for the
 * form it's checked for (the widget's action). If Cloudflare can't be reached
 * or answers nonsense the check FAILS: the form says to try again.
 */

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** The hosts the live site answers on. */
const PRODUCTION_HOSTS = ["heckled.dev", "www.heckled.dev"];

/**
 * Cloudflare's dummy secrets. Their verdict is fixed by the key, and they
 * report hostname "example.com" wherever the widget ran, so the hostname check
 * steps aside for them; it would otherwise fail every local run with them.
 */
const TEST_SECRETS = new Set([
  "1x0000000000000000000000000000000AA",
  "2x0000000000000000000000000000000AA",
  "3x0000000000000000000000000000000AA",
]);

let warned = false;

/** The hosts a token may come from: the live site's, or anything local when the site itself is local. */
function hostAllowed(hostname: string | undefined): boolean {
  if (!hostname) return false;
  const base = process.env.SITE_URL ?? "";
  const hosts = new Set(PRODUCTION_HOSTS);
  try {
    if (base) hosts.add(new URL(base).hostname);
  } catch {
    // A malformed base URL adds nothing.
  }
  if (hosts.has(hostname)) return true;
  const local = process.env.NODE_ENV !== "production" || /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(base);
  return local && (hostname === "localhost" || hostname === "127.0.0.1");
}

export async function verifyTurnstile(token: unknown, action: string, ip?: string | null): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) {
    if (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY) {
      if (!warned) console.error("[turnstile] NEXT_PUBLIC_TURNSTILE_SITE_KEY is set but TURNSTILE_SECRET_KEY isn't: forms are refused until it is.");
      warned = true;
      return false;
    }
    return true;
  }
  if (typeof token !== "string" || !token || token.length > 2048) return false;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip && ip !== "unknown" && ip !== "local") body.set("remoteip", ip);
    const res = await fetch(VERIFY_URL, { method: "POST", body, signal: AbortSignal.timeout(5000) });
    if (!res.ok) {
      console.warn(`[turnstile] siteverify answered ${res.status}`);
      return false;
    }
    const data = (await res.json()) as { success?: boolean; hostname?: string; action?: string };
    if (data.success !== true) return false;
    // Cloudflare's dummy answers name no real host, and may name no action.
    if (TEST_SECRETS.has(secret)) return !data.action || data.action === action;
    // A token solved on some other site that uses the same widget, or for another form, doesn't count.
    if (!hostAllowed(data.hostname)) return false;
    return data.action === action;
  } catch {
    console.warn("[turnstile] couldn't check a token with Cloudflare");
    return false;
  }
}
