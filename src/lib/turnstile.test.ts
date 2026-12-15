/*
 * The server half of Cloudflare Turnstile (src/lib/turnstile.ts). siteverify is stubbed:
 * what's under test is what the check does with an answer, and a test that
 * needs Cloudflare to be reachable fails on a train.
 */
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { verifyTurnstile } from "./turnstile";

const realFetch = globalThis.fetch;
// Read through process.env every time: another test may swap the whole object.
const env = () => process.env as Record<string, string | undefined>;
function setEnv(name: string, value: string | undefined) {
  if (value === undefined) delete env()[name];
  else env()[name] = value;
}
const saved = { site: env().NEXT_PUBLIC_TURNSTILE_SITE_KEY, secret: env().TURNSTILE_SECRET_KEY, node: env().NODE_ENV };

// Cloudflare's test keys: the 1x pair always passes, the 2x pair always fails.
const PASS_SITE = "1x00000000000000000000AA";
const PASS_SECRET = "1x0000000000000000000000000000000AA";
const FAIL_SITE = "2x00000000000000000000AB";
const FAIL_SECRET = "2x0000000000000000000000000000000AA";
// Not a test key, so the hostname is checked.
const REAL_SECRET = "0x4AAAAAAA-a-real-looking-secret";

function keys(site?: string, secret?: string) {
  setEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", site);
  setEnv("TURNSTILE_SECRET_KEY", secret);
}

const asked: string[] = [];
function answer(verdict: Record<string, unknown>, status = 200) {
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(String(init?.body));
    return new Response(JSON.stringify(verdict), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  asked.length = 0;
  keys(saved.site, saved.secret);
  setEnv("NODE_ENV", saved.node);
});

test("with no keys set every token passes, without asking Cloudflare", async () => {
  keys();
  answer({ success: false });
  assert.equal(await verifyTurnstile("", "heckle"), true);
  assert.equal(await verifyTurnstile(null, "heckle"), true);
  assert.equal(asked.length, 0);
});

test("the site key without the secret refuses everything", async () => {
  keys(PASS_SITE);
  assert.equal(await verifyTurnstile("a-token", "heckle"), false);
});

test("a missing or oversized token is refused without a round trip", async () => {
  keys(PASS_SITE, PASS_SECRET);
  answer({ success: true });
  assert.equal(await verifyTurnstile("", "heckle"), false);
  assert.equal(await verifyTurnstile(null, "heckle"), false);
  assert.equal(await verifyTurnstile("x".repeat(2049), "heckle"), false);
  assert.equal(asked.length, 0);
});

test("Cloudflare's passing test keys pass, and its failing ones fail", async () => {
  keys(PASS_SITE, PASS_SECRET);
  answer({ success: true, hostname: "example.com" });
  assert.equal(await verifyTurnstile("XXXX.DUMMY.TOKEN.XXXX", "heckle", "198.51.100.7"), true);
  assert.match(asked[0], /remoteip=198\.51\.100\.7/);
  assert.match(asked[0], /secret=1x0+AA/);

  keys(FAIL_SITE, FAIL_SECRET);
  answer({ success: false, "error-codes": ["invalid-input-response"] });
  assert.equal(await verifyTurnstile("XXXX.DUMMY.TOKEN.XXXX", "heckle"), false);
});

test("a token from the live site, for this form, passes", async () => {
  keys(PASS_SITE, REAL_SECRET);
  setEnv("NODE_ENV", "production");
  answer({ success: true, hostname: "heckled.dev", action: "heckle" });
  assert.equal(await verifyTurnstile("a-token", "heckle"), true);
});

test("a token solved on some other site is refused", async () => {
  keys(PASS_SITE, REAL_SECRET);
  setEnv("NODE_ENV", "production");
  answer({ success: true, hostname: "phisher.example", action: "heckle" });
  assert.equal(await verifyTurnstile("a-token", "heckle"), false);
  answer({ success: true, action: "heckle" });
  assert.equal(await verifyTurnstile("a-token", "heckle"), false, "no hostname at all");
  // localhost only counts while the site itself runs locally.
  answer({ success: true, hostname: "localhost", action: "heckle" });
  assert.equal(await verifyTurnstile("a-token", "heckle"), false);
});

test("a token for a different form is refused", async () => {
  keys(PASS_SITE, REAL_SECRET);
  answer({ success: true, hostname: "heckled.dev", action: "some-other-form" });
  assert.equal(await verifyTurnstile("a-token", "heckle"), false);
  answer({ success: true, hostname: "heckled.dev" });
  assert.equal(await verifyTurnstile("a-token", "heckle"), false, "no action at all");
});

test("Cloudflare being unreachable, or answering nonsense, refuses the form", async () => {
  keys(PASS_SITE, PASS_SECRET);
  globalThis.fetch = (async () => {
    throw new Error("network down");
  }) as typeof fetch;
  assert.equal(await verifyTurnstile("a-token", "heckle"), false);

  answer({ success: true }, 502);
  assert.equal(await verifyTurnstile("a-token", "heckle"), false);

  globalThis.fetch = (async () => new Response("<html>", { status: 200 })) as typeof fetch;
  assert.equal(await verifyTurnstile("a-token", "heckle"), false);
});
