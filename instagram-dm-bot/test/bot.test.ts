import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { after, beforeEach, test } from "node:test";
import { getPlatformProxy } from "wrangler";
import { type Env, findRule, type Rule, readState, tick, writeState } from "../src/bot.ts";
import app from "../src/index.ts";

const proxy = await getPlatformProxy<Env>({ persist: false });
const db = proxy.env.DB;
const dir = new URL("../migrations/", import.meta.url);
for (const file of readdirSync(dir).sort()) {
  const sql = readFileSync(new URL(file, dir), "utf8").replace(/--.*$/gm, "");
  for (const statement of sql.split(";").filter((s) => s.trim())) await db.prepare(statement).run();
}

const env: Env = { ...proxy.env, ADMIN_PASSWORD: "correct horse battery", VERIFY_TOKEN: "verify-me", APP_SECRET: "app-secret", IG_TOKEN: "IGtoken" };
const ME = { id: "1784", username: "my.shop" };

// ---------- fake Instagram ----------
type Call = { method: string; url: URL; body: any; auth: string | null };
type Answer = { status?: number; json: unknown } | "timeout";
let calls: Call[] = [];
let answer: (call: Call) => Answer | undefined = () => undefined;
const metaError = (code: number, status = 400, error_subcode?: number): Answer => ({ status, json: { error: { message: "nope", code, error_subcode } } });

const realFetch = globalThis.fetch;
globalThis.fetch = async (input: any, init: any = {}) => {
  const url = new URL(String(input));
  if (!url.hostname.startsWith("graph.")) return realFetch(input, init);
  const call = { method: init.method ?? "GET", url, body: init.body ? JSON.parse(init.body) : undefined, auth: new Headers(init.headers).get("authorization") };
  calls.push(call);
  const custom = answer(call);
  if (custom === "timeout") throw new DOMException("too slow", "TimeoutError");
  const path = url.pathname.replace("/v27.0", "");
  const fallback =
    path === "/me" ? { user_id: ME.id, username: ME.username }
    : path === "/me/assigned_instagram_accounts" ? { data: [ME] }
    : path.endsWith("/media") ? { data: [] }
    : path === "/refresh_access_token" ? { access_token: "IGrenewed", expires_in: 5_184_000 }
    : { id: "ok", success: true };
  return Response.json(custom?.json ?? fallback, { status: custom?.status ?? 200 });
};
after(() => proxy.dispose());

const dms = () => calls.filter((c) => c.url.pathname.endsWith("/messages"));
const replies = () => calls.filter((c) => c.url.pathname.endsWith("/replies"));
const jobs = async () => (await db.prepare("SELECT * FROM jobs ORDER BY created_at").all<any>()).results;
const wakeUp = () => db.prepare("UPDATE jobs SET next_at = 0, locked_until = 0").run(); // skip the backoff

async function request(path: string, init: RequestInit = {}) {
  const background: Promise<unknown>[] = [];
  const res = await app.fetch(new Request(`https://bot.test${path}`, init), env, { waitUntil: (p: Promise<unknown>) => background.push(p), passThroughOnException() {} } as any);
  await Promise.all(background);
  return res;
}
const comment = (id: string, text: string, username = "fan", media = "reel1", extra = {}) => ({ field: "comments", value: { id, text, from: { id: `id-${username}`, username }, media: { id: media }, ...extra } });
function webhook(changes: unknown[], { secret = "app-secret", entryId = ME.id } = {}) {
  const body = JSON.stringify({ object: "instagram", entry: [{ id: entryId, time: 1, changes }] });
  return request("/webhook", { method: "POST", body, headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` } });
}
const auth = { authorization: `Basic ${btoa("admin:correct horse battery")}`, origin: "https://bot.test" };
const post = (path: string, form: Record<string, string>, headers: Record<string, string> = auth) => request(path, { method: "POST", body: new URLSearchParams(form), headers });
const addRule = (over: Record<string, string> = {}) => post("/admin/rule", { keywords: "link, guide", dm_text: "Hey {username}: https://example.com", replies: "Sent you a DM @{username}", media_id: "", enabled: "1", ...over });

beforeEach(async () => {
  for (const t of ["jobs", "rules", "state"]) await db.prepare(`DELETE FROM ${t}`).run();
  answer = () => undefined;
  env.IG_TOKEN = "IGtoken";
  await tick(env); // connects
  calls = [];
});

// ---------- the main promise ----------
test("a keyword comment gets one DM with the link, then a public reply", async () => {
  await addRule();
  assert.equal((await webhook([comment("c1", "LINK please!")])).status, 200);
  assert.equal(dms().length, 1);
  assert.equal(dms()[0]!.url.href, "https://graph.instagram.com/v27.0/1784/messages");
  assert.deepEqual(dms()[0]!.body, { recipient: { comment_id: "c1" }, message: { text: "Hey fan: https://example.com" } });
  assert.equal(replies()[0]!.url.pathname, "/v27.0/c1/replies");
  assert.deepEqual(replies()[0]!.body, { message: "Sent you a DM @fan" });
  assert.ok(calls.indexOf(dms()[0]!) < calls.indexOf(replies()[0]!));
  assert.equal((await jobs())[0].status, "done");
});

test("nobody gets a second DM for the same post, but another post counts anew", async () => {
  await addRule();
  await webhook([comment("c1", "link")]);
  await webhook([comment("c1", "link")]); // Meta delivers the same event twice
  await webhook([comment("c2", "link link")]); // same person comments again
  assert.equal(dms().length, 1);
  await webhook([comment("c3", "link", "fan", "reel2")]);
  assert.equal(dms().length, 2);
});

test("never answers itself, non-matching comments or other accounts", async () => {
  await addRule();
  await webhook([comment("c1", "comment LINK below", "My.Shop"), comment("c2", "nice video"), comment("c3", "linking")]);
  await webhook([comment("c4", "link")], { entryId: "0" });
  assert.equal(calls.length, 0);
  assert.equal((await jobs()).length, 0);
});

test("overlapping runs do not send twice", async () => {
  await addRule();
  await writeState(db, { paused: 1 });
  await webhook([comment("c1", "link"), comment("c2", "link", "b"), comment("c3", "link", "c")]);
  assert.equal(calls.length, 0);
  await writeState(db, { paused: undefined });
  await Promise.all([tick(env), tick(env), tick(env)]);
  assert.equal(dms().length, 3);
  assert.equal(replies().length, 3);
});

test("keyword matching", () => {
  const rule = (id: number, keywords: string, media_id: string | null = null) => ({ id, keywords, media_id }) as Rule;
  const rules = [rule(1, "link"), rule(2, "free guide"), rule(3, "link", "reel9")];
  const id = (text: string, media = "x") => findRule(rules, text, media)?.id;
  assert.equal(id("Link!!"), 1);
  assert.equal(id("𝐋𝐈𝐍𝐊 🔥"), 1);
  assert.equal(id("the FREE   guide, please"), 2);
  assert.equal(id("link", "reel9"), 3);
  assert.equal(id("blinking"), undefined);
  assert.equal(id("@link.guy look"), undefined);
});

// ---------- webhook security ----------
test("webhook verification and signatures", async () => {
  await addRule();
  const q = (t: string) => request(`/webhook?hub.mode=subscribe&hub.verify_token=${t}&hub.challenge=42`);
  assert.equal(await (await q("verify-me")).text(), "42");
  assert.equal((await q("wrong")).status, 403);
  assert.equal((await webhook([comment("c1", "link")], { secret: "forged" })).status, 403);
  assert.equal((await request("/webhook", { method: "POST", body: "{}" })).status, 403);
  assert.equal(dms().length, 0);
});

// ---------- when Instagram misbehaves ----------
test("a DM that failed for a moment is retried; no public reply until it worked", async () => {
  await addRule();
  answer = (c) => (c.url.pathname.endsWith("/messages") ? metaError(2, 500) : undefined);
  await webhook([comment("c1", "link")]);
  assert.equal(replies().length, 0);
  assert.equal((await jobs())[0].status, "dm");
  answer = () => undefined;
  await tick(env); // still backing off
  assert.equal(dms().length, 1);
  await wakeUp();
  await tick(env);
  assert.equal(dms().length, 2);
  assert.equal(replies().length, 1);
});

test("a DM that timed out but arrived counts as sent", async () => {
  await addRule();
  answer = (c) => (c.url.pathname.endsWith("/messages") ? "timeout" : undefined);
  await webhook([comment("c1", "link")]);
  answer = (c) => (c.url.pathname.endsWith("/messages") ? metaError(10900) : undefined);
  await wakeUp();
  await tick(env);
  assert.equal(replies().length, 1);
  assert.equal((await jobs())[0].status, "done");
});

test("a public reply with an unclear result is never repeated", async () => {
  await addRule();
  answer = (c) => (c.url.pathname.endsWith("/replies") ? "timeout" : undefined);
  await webhook([comment("c1", "link")]);
  await wakeUp();
  await tick(env);
  assert.equal(replies().length, 1);
  // Same after a crash between posting and saving.
  await db.prepare("UPDATE jobs SET status = 'reply', reply_started = 1").run();
  await tick(env);
  assert.equal(replies().length, 1);
});

test("a refused DM fails for good without a public reply, and the person can try again", async () => {
  await addRule();
  answer = (c) => (c.url.pathname.endsWith("/messages") ? metaError(100, 400, 33) : undefined);
  await webhook([comment("c1", "link")]);
  assert.equal((await jobs())[0].status, "failed");
  assert.equal(replies().length, 0);
  answer = () => undefined;
  await webhook([comment("c2", "link")]);
  assert.equal(replies().length, 1);
});

test("rate limits pause everything and lose nothing", async () => {
  await addRule();
  answer = (c) => (c.url.pathname.endsWith("/messages") ? metaError(613) : undefined);
  await webhook([comment("c1", "link", "a"), comment("c2", "link", "b"), comment("c3", "link", "c")]);
  assert.equal(dms().length, 1);
  answer = () => undefined;
  await tick(env);
  assert.equal(dms().length, 1);
  assert.ok((await jobs()).every((j) => j.attempts === 0 && j.status === "dm"));
  await writeState(db, { hold_until: 1 });
  await tick(env);
  assert.equal(dms().length, 4);
  assert.ok((await jobs()).every((j) => j.status === "done"));
});

test("a rate-limited public reply is posted later without a second DM", async () => {
  await addRule();
  answer = (c) => (c.url.pathname.endsWith("/replies") ? metaError(4) : undefined);
  await webhook([comment("c1", "link")]);
  answer = () => undefined;
  await writeState(db, { hold_until: 1 });
  await tick(env);
  assert.equal(dms().length, 1);
  assert.equal(replies().length, 2);
  assert.equal((await jobs())[0].status, "done");
});

test("stays under the hourly DM cap and continues later", async () => {
  await addRule();
  await writeState(db, { paused: 1 });
  await webhook(Array.from({ length: 200 }, (_, i) => comment(`c${i}`, "link", `fan${i}`)));
  await writeState(db, { paused: undefined });
  for (let i = 0; i < 20; i++) await tick(env);
  assert.ok(dms().length >= 110 && dms().length < 120, `sent ${dms().length}`);
  await db.prepare("UPDATE jobs SET dm_at = dm_at - 3600001").run();
  for (let i = 0; i < 20; i++) await tick(env);
  assert.equal(dms().length, 200);
});

test("a dead token stops all calls until the secret is replaced", async () => {
  await addRule();
  answer = () => metaError(190, 401);
  await webhook([comment("c1", "link")]);
  assert.equal(calls.length, 1);
  await tick(env);
  assert.equal(calls.length, 1);
  answer = () => undefined;
  env.IG_TOKEN = "EAAnew";
  await tick(env);
  assert.equal(dms().length, 2);
  assert.equal(dms()[1]!.auth, "Bearer EAAnew");
  assert.equal(dms()[1]!.url.hostname, "graph.facebook.com"); // Unified Login token, other host
});

// ---------- polling and upkeep ----------
test("polling picks up comments the webhook missed, but nothing from before the rule", async () => {
  await addRule();
  await writeState(db, { polled_at: undefined });
  const at = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "+0000"); // Meta's format
  const data = [
    { id: "new", text: "link", username: "a", timestamp: at(Date.now() + 2000) },
    { id: "old", text: "link", username: "b", timestamp: at(Date.now() - 3_600_000) },
    { id: "mine", text: "comment link!", username: ME.username, timestamp: at(Date.now() + 2000) },
  ];
  answer = (c) => (c.url.pathname.endsWith("/media") ? { json: { data: [{ id: "reel1", comments: { data } }] } } : undefined);
  await tick(env);
  assert.deepEqual(dms().map((d) => d.body.recipient.comment_id), ["new"]);
  const polls = calls.filter((c) => c.url.pathname.endsWith("/media")).length;
  await tick(env);
  assert.equal(calls.filter((c) => c.url.pathname.endsWith("/media")).length, polls); // not every minute
});

test("an Instagram Login token renews itself and the renewed one is used", async () => {
  await writeState(db, { daily_at: 1, token_at: Date.now() - 2 * 86_400_000 });
  await tick(env);
  assert.equal((await readState(db)).token, "IGrenewed");
  await addRule();
  await webhook([comment("c1", "link")]);
  assert.equal(dms()[0]!.auth, "Bearer IGrenewed");
});

test("records older than 90 days are deleted", async () => {
  await addRule();
  await webhook([comment("c1", "link")]);
  await db.prepare("UPDATE jobs SET created_at = 1").run();
  await writeState(db, { daily_at: 1 });
  await tick(env);
  assert.equal((await jobs()).length, 0);
});

// ---------- admin ----------
test("admin needs the password, and other sites cannot post to it", async () => {
  assert.equal((await request("/admin")).status, 401);
  assert.equal((await post("/admin/pause", {}, { ...auth, origin: "https://evil.test" })).status, 403);
  assert.equal((await readState(db)).paused, undefined);
});

test("admin page shows rules and escapes what commenters wrote", async () => {
  await addRule();
  await webhook([comment("c1", "link <script>alert(1)</script>")]);
  const page = await (await request("/admin", { headers: auth })).text();
  assert.ok(page.includes("Running for @my.shop") && page.includes("DM and public reply sent"));
  assert.ok(!page.includes("<script>"));
  assert.ok(!page.includes("IGtoken"));
});

test("rules are validated, edited and deleted; people can be forgotten", async () => {
  const bad = await addRule({ dm_text: "😀".repeat(251) });
  assert.match(decodeURIComponent(bad.headers.get("location")!), /Not saved.*too long/);
  await addRule();
  const id = String((await db.prepare("SELECT id FROM rules").first<any>()).id);
  await addRule({ id, dm_text: "new text" });
  await webhook([comment("c1", "link")]);
  assert.equal(dms()[0]!.body.message.text, "new text");
  await post("/admin/forget", { username: "@Fan" });
  assert.equal((await jobs()).length, 0);
  await addRule({ id, action: "delete" });
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM rules").first<any>()).n, 0);
});
