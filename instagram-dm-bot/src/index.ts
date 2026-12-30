import { Hono } from "hono";
import { basicAuth } from "hono/basic-auth";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { client, connect, enqueue, type Env, fill, type Job, parseWebhook, processQueue, readState, type Rule, splitKeywords, splitLines, tick, writeState } from "./bot.ts";
import type { Media } from "./instagram.ts";
import { adminPage, deletionPage, homePage, privacyPage } from "./pages.ts";

const app = new Hono<{ Bindings: Env }>();

// ---------- public pages (Meta requires a privacy policy before an app can go live) ----------

app.get("/", (c) => c.html(homePage()));
app.get("/privacy", async (c) => c.html(privacyPage((await readState(c.env.DB)).username)));
app.get("/data-deletion", async (c) => c.html(deletionPage((await readState(c.env.DB)).username)));

// ---------- Meta webhook ----------

app.get("/webhook", (c) => {
  const q = c.req.query();
  const ok = c.env.VERIFY_TOKEN && q["hub.mode"] === "subscribe" && q["hub.verify_token"] === c.env.VERIFY_TOKEN;
  return ok ? c.text(q["hub.challenge"] ?? "") : c.text("Wrong verify token", 403);
});

async function signedByMeta(secret: string | undefined, header: string | undefined, body: ArrayBuffer) {
  const hex = header?.match(/^sha256=([0-9a-f]{64})$/i)?.[1];
  if (!secret || !hex) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret.trim()), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)), body);
}

app.post("/webhook", bodyLimit({ maxSize: 3 * 1024 * 1024 }), async (c) => {
  const raw = await c.req.arrayBuffer();
  if (!(await signedByMeta(c.env.APP_SECRET, c.req.header("x-hub-signature-256"), raw))) {
    // Only noted when a signature was present: that points to a wrong APP_SECRET, not to a random visitor.
    if (c.req.header("x-hub-signature-256")) await writeState(c.env.DB, { bad_signature_at: Date.now() });
    return c.text("Bad signature", 403);
  }
  const state = await readState(c.env.DB);
  const incoming = parseWebhook(JSON.parse(new TextDecoder().decode(raw)), state.ig_id);
  // Saved before answering: if this throws, Meta sees an error and delivers the comment again.
  await enqueue(c.env.DB, state, incoming);
  const now = Date.now();
  await writeState(c.env.DB, { webhook_at: now, ...(incoming.length ? { webhook_comment_at: now } : {}) });
  if (incoming.length) {
    c.executionCtx.waitUntil(
      (async () => {
        const ig = await client(c.env, state);
        if (ig) await processQueue(c.env, state, ig);
      })().catch((e) => console.error(String(e))), // the every-minute run picks up whatever is left
    );
  }
  return c.text("OK");
});

// ---------- admin ----------

app.use("/admin/*", async (c, next) => {
  const password = c.env.ADMIN_PASSWORD;
  if (!password || password.length < 12) return c.text("Set the ADMIN_PASSWORD secret first (at least 12 characters). See SETUP.md.", 503);
  c.header("Cache-Control", "no-store");
  c.header("X-Frame-Options", "DENY");
  return basicAuth({ username: "admin", password })(c, next);
});
app.use("/admin/*", csrf());

app.get("/admin", async (c) => {
  const db = c.env.DB;
  const state = await readState(db);
  const [rules, jobs, counts] = await db.batch([
    db.prepare("SELECT r.*, (SELECT COUNT(*) FROM jobs j WHERE j.rule_id = r.id AND j.status IN ('reply', 'done')) AS sent FROM rules r ORDER BY r.id DESC"),
    db.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 50"),
    db.prepare("SELECT COUNT(*) AS waiting FROM jobs WHERE status IN ('dm', 'reply')"),
  ]);
  let media: Media[] = [];
  try {
    const ig = await client(c.env, state);
    if (ig && state.ig_id && !state.token_dead) media = await ig.recentMedia(state.ig_id, false);
  } catch {
    // The page still works; only the list of posts is missing.
  }
  return c.html(
    adminPage({
      state,
      media,
      rules: rules!.results as (Rule & { sent: number })[],
      jobs: jobs!.results as Job[],
      waiting: (counts!.results[0] as { waiting: number }).waiting,
      secrets: { APP_SECRET: !!c.env.APP_SECRET, VERIFY_TOKEN: !!c.env.VERIFY_TOKEN, IG_TOKEN: !!c.env.IG_TOKEN },
      message: c.req.query("m"),
    }),
  );
});

const back = (message: string) => `/admin?m=${encodeURIComponent(message)}`;

app.post("/admin/connect", async (c) => {
  const state = await readState(c.env.DB);
  const ig = await client(c.env, state);
  if (!ig) return c.redirect(back("The IG_TOKEN secret is not set yet."), 303);
  try {
    await connect(c.env, state, ig);
    return c.redirect(back(`Connected to @${state.username}.`), 303);
  } catch (e) {
    return c.redirect(back(`Could not connect: ${(e as Error).message}`), 303);
  }
});

app.post("/admin/pause", async (c) => {
  const { paused } = await readState(c.env.DB);
  await writeState(c.env.DB, { paused: paused ? undefined : 1 });
  return c.redirect(back(paused ? "The bot is running again." : "Paused. New comments wait in the queue."), 303);
});

app.post("/admin/rule", async (c) => {
  const f = (await c.req.parseBody()) as Record<string, string>;
  const id = Number(f.id) || 0;
  if (f.action === "delete") {
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM rules WHERE id = ?").bind(id),
      c.env.DB.prepare("DELETE FROM jobs WHERE rule_id = ? AND status = 'dm'").bind(id), // not sent yet
    ]);
    return c.redirect(back("Rule deleted."), 303);
  }
  const keywords = splitKeywords(f.keywords ?? "").join(", ");
  const dm = (f.dm_text ?? "").replaceAll("\r\n", "\n").trim();
  const replies = splitLines(f.replies ?? "");
  // Instagram usernames have at most 30 characters, so check the longest possible result.
  const longest = "x".repeat(30);
  const problem = !keywords ? "Add at least one keyword made of letters or numbers."
    : !dm ? "Write the DM."
    : new TextEncoder().encode(fill(dm, longest)).length > 1000 ? "The DM is too long: Instagram allows 1000 bytes (emoji count as 4)."
    : replies.some((r) => fill(r, longest).length > 300) ? "A public reply is too long: keep each line under 300 characters."
    : "";
  if (problem) return c.redirect(back(`Not saved. ${problem}`), 303);
  const enabled = f.enabled ? 1 : 0;
  const values = [keywords, dm, replies.join("\n"), f.media_id || null, enabled];
  if (id) {
    // Switching on or changing what matches restarts the clock, so older comments are not messaged.
    await c.env.DB.prepare(
      `UPDATE rules SET active_since = CASE WHEN enabled < ?5 OR keywords <> ?1 OR media_id IS NOT ?4 THEN ?6 ELSE active_since END,
         keywords = ?1, dm_text = ?2, replies = ?3, media_id = ?4, enabled = ?5 WHERE id = ?7`,
    ).bind(...values, Date.now(), id).run();
  } else {
    await c.env.DB.prepare("INSERT INTO rules (keywords, dm_text, replies, media_id, enabled, active_since) VALUES (?, ?, ?, ?, ?, ?)").bind(...values, Date.now()).run();
  }
  return c.redirect(back("Rule saved."), 303);
});

app.post("/admin/forget", async (c) => {
  const username = String((await c.req.parseBody()).username ?? "").trim().replace(/^@/, "").toLowerCase();
  const { meta } = await c.env.DB.prepare("DELETE FROM jobs WHERE username = ?").bind(username).run();
  return c.redirect(back(`Deleted ${meta.changes} record(s) of @${username}.`), 303);
});

app.onError((e, c) => {
  if ("getResponse" in e) return (e as unknown as { getResponse(): Response }).getResponse(); // e.g. a wrong admin password
  console.error(e.message);
  return c.text("Something went wrong. See the Worker's logs in Cloudflare.", 500);
});

export default {
  fetch: app.fetch,
  scheduled: (_event: ScheduledController, env: Env) => tick(env),
};
