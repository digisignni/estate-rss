import { type Comment, IgError, Instagram, type Media } from "./instagram.ts";

export interface Env {
  DB: D1Database;
  GRAPH_VERSION: string;
  IG_USERNAME: string;
  ADMIN_PASSWORD?: string;
  VERIFY_TOKEN?: string;
  APP_SECRET?: string;
  IG_TOKEN?: string;
}
export interface Rule {
  id: number;
  keywords: string;
  dm_text: string;
  replies: string;
  media_id: string | null;
  enabled: number;
  active_since: number;
}
export interface Job {
  comment_id: string;
  rule_id: number;
  media_id: string;
  username: string;
  comment_text: string;
  comment_at: number;
  source: string;
  dm_text: string;
  reply_text: string;
  status: "dm" | "reply" | "done" | "failed";
  attempts: number;
  reply_started: number | null;
  dm_at: number | null;
  error: string | null;
  created_at: number;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

// Meta documents 750 private replies/hour, but developers measured blocks from about 130.
const DMS_PER_HOUR = 110;
// Free plan: 50 outgoing requests per run. 8 jobs x 2 calls, plus polling, stays well below.
const BATCH = 8;
const MAX_ATTEMPTS = 10; // with the backoff below, about 15 hours of retrying
const DM_DEADLINE = 7 * DAY - HOUR; // Meta refuses private replies after 7 days
const KEEP_RECORDS = 90 * DAY;

// ---------- state ----------

export type State = Record<string, string | undefined>;

export async function readState(db: D1Database): Promise<State> {
  const { results } = await db.prepare("SELECT k, v FROM state").all<{ k: string; v: string }>();
  return Object.fromEntries(results.map((r) => [r.k, r.v]));
}

/** undefined deletes the key. */
export async function writeState(db: D1Database, values: Record<string, string | number | undefined>) {
  await db.batch(
    Object.entries(values).map(([k, v]) =>
      v === undefined
        ? db.prepare("DELETE FROM state WHERE k = ?").bind(k)
        : db.prepare("INSERT INTO state (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = ?2").bind(k, String(v)),
    ),
  );
}

async function recordError(db: D1Database, e: unknown) {
  const text = e instanceof IgError ? e.describe() : String(e);
  console.error(text);
  const values: Record<string, string | number> = { last_error: text, last_error_at: Date.now() };
  if (e instanceof IgError && e.kind === "auth") values.token_dead = 1;
  await writeState(db, values);
}

// ---------- matching ----------

/** Lower case, fancy fonts to plain letters, punctuation and @mentions to spaces. */
export function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/@[\w.]+/g, " ").replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
}

export const splitKeywords = (s: string) => s.split(",").map(normalize).filter(Boolean);
export const splitLines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
export const fill = (template: string, username: string) => template.replaceAll("{username}", username);

export function findRule(rules: Rule[], text: string, mediaId: string) {
  const haystack = ` ${normalize(text)} `;
  return rules
    .filter((r) => !r.media_id || r.media_id === mediaId)
    .sort((a, b) => Number(!!b.media_id) - Number(!!a.media_id) || a.id - b.id) // post-specific rules win
    .find((r) => splitKeywords(r.keywords).some((k) => haystack.includes(` ${k} `)));
}

// ---------- intake ----------

export interface Incoming {
  comment: Comment;
  mediaId: string;
  source: "webhook" | "poll";
}

export async function enqueue(db: D1Database, state: State, incoming: Incoming[]) {
  if (!incoming.length || !state.username) return; // without our own username we could answer ourselves
  const { results: rules } = await db.prepare("SELECT * FROM rules WHERE enabled = 1").all<Rule>();
  if (!rules.length) return;
  const now = Date.now();
  const rows = [];
  for (const { comment, mediaId, source } of incoming) {
    const username = (comment.from?.username ?? comment.username)?.toLowerCase();
    const isMe = username === state.username.toLowerCase() || comment.from?.id === state.ig_id || comment.from?.self_ig_scoped_id;
    if (!comment.id || !username || isMe || !comment.text) continue;
    const rule = findRule(rules, comment.text, mediaId);
    if (!rule) continue;
    const at = comment.timestamp ? Date.parse(comment.timestamp) : now;
    // Polling sees old comments too: never message people from before the rule was switched on.
    if (source === "poll" && !(at >= rule.active_since && now - at < DM_DEADLINE)) continue;
    const replies = splitLines(rule.replies);
    const reply = replies[Math.floor(Math.random() * replies.length)] ?? "";
    rows.push([comment.id, rule.id, mediaId, username, comment.text.slice(0, 300), at, source, fill(rule.dm_text, username), fill(reply, username), now]);
  }
  if (!rows.length) return;
  // One statement whatever the batch size. The primary key and jobs_once drop duplicates.
  await db
    .prepare(
      `INSERT OR IGNORE INTO jobs (comment_id, rule_id, media_id, username, comment_text, comment_at, source, dm_text, reply_text, created_at)
       SELECT value->>0, value->>1, value->>2, value->>3, value->>4, value->>5, value->>6, value->>7, value->>8, value->>9 FROM json_each(?)`,
    )
    .bind(JSON.stringify(rows))
    .run();
}

/** Comments from a webhook body. Meta's docs show two shapes for `entry`, so accept both. */
export function parseWebhook(body: any, igId: string | undefined): Incoming[] {
  const out: Incoming[] = [];
  for (const entry of body?.entry ?? []) {
    if (String(entry.id) !== igId) continue; // includes the dashboard's "Test" button, which sends id 0
    for (const change of entry.changes ?? [entry]) {
      const v = change?.value;
      const id = v?.id ?? v?.comment_id;
      if (change?.field === "comments" && id && v.media?.id) {
        out.push({ comment: { ...v, id: String(id), timestamp: undefined }, mediaId: String(v.media.id), source: "webhook" });
      }
    }
  }
  return out;
}

// ---------- Instagram connection ----------

async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Uses the refreshed token kept in D1, unless the IG_TOKEN secret was replaced since. */
export async function client(env: Env, state: State): Promise<Instagram | null> {
  const seed = env.IG_TOKEN?.trim();
  if (!seed) return null;
  const seedHash = await sha256(seed);
  if (state.token_seed !== seedHash) {
    const fresh = { token: seed, token_seed: seedHash, token_at: String(Date.now()), token_expires: undefined, token_dead: undefined, ig_id: undefined, username: undefined };
    await writeState(env.DB, fresh);
    Object.assign(state, fresh);
  }
  return new Instagram(state.token!, env.GRAPH_VERSION);
}

/** Finds the account and asks Meta to send its comments to our webhook. */
export async function connect(env: Env, state: State, ig: Instagram) {
  const account = await ig.account(env.IG_USERNAME);
  await ig.subscribe(account.id);
  const values = { ig_id: account.id, username: account.username, token_dead: undefined, last_error: undefined, last_error_at: undefined };
  await writeState(env.DB, values);
  Object.assign(state, values);
}

// ---------- sending ----------

export async function processQueue(env: Env, state: State, ig: Instagram) {
  const now = Date.now();
  if (state.paused || state.token_dead || !state.ig_id || Number(state.hold_until ?? 0) > now) return;

  // Claiming is one atomic statement, so overlapping runs never pick the same job.
  const { results: jobs } = await env.DB.prepare(
    `UPDATE jobs SET locked_until = ?1 + 120000, attempts = attempts + 1, dm_at = CASE status WHEN 'dm' THEN ?1 ELSE dm_at END
     WHERE comment_id IN (
       SELECT comment_id FROM jobs
       WHERE status IN ('dm', 'reply') AND next_at <= ?1 AND locked_until <= ?1
         AND (status = 'reply' OR (SELECT COUNT(*) FROM jobs WHERE dm_at > ?1 - 3600000) < ?2)
       ORDER BY next_at, created_at LIMIT ?3)
     RETURNING *`,
  ).bind(now, DMS_PER_HOUR, BATCH).all<Job>();

  for (const [i, job] of jobs.entries()) {
    const error = await runJob(env.DB, state.ig_id, ig, job);
    if (error && ["auth", "rate", "blocked"].includes(error.kind)) {
      // Account-wide problem: stop everything and hand the untouched jobs back.
      await recordError(env.DB, error);
      if (error.kind !== "auth") await writeState(env.DB, { hold_until: Date.now() + (error.kind === "rate" ? 10 * MIN : HOUR) });
      const rest = jobs.slice(i + 1).map((j) => j.comment_id);
      await env.DB.prepare("UPDATE jobs SET locked_until = 0, attempts = attempts - 1, dm_at = CASE status WHEN 'dm' THEN NULL ELSE dm_at END WHERE comment_id IN (SELECT value FROM json_each(?))")
        .bind(JSON.stringify(rest)).run();
      return;
    }
  }
}

/** The DM goes first: the public "check your DMs" must not appear if there is no DM. */
async function runJob(db: D1Database, igId: string, ig: Instagram, job: Job): Promise<IgError | undefined> {
  const save = (set: string, ...args: unknown[]) =>
    db.prepare(`UPDATE jobs SET ${set}, locked_until = 0 WHERE comment_id = ?`).bind(...args, job.comment_id).run();

  const failed = async (e: unknown, giveUp: "failed" | "done") => {
    const error = e instanceof IgError ? e : new IgError(String(e), 0);
    if (["auth", "rate", "blocked"].includes(error.kind)) {
      await save("attempts = attempts - 1, error = ?", error.describe());
    } else if (error.kind === "retry" && job.attempts < MAX_ATTEMPTS) {
      await save("next_at = ?, error = ?", Date.now() + Math.min(2 ** job.attempts * MIN, 6 * HOUR), error.describe());
    } else {
      await save("status = ?, error = ?", giveUp, error.describe());
    }
    return error;
  };

  if (job.status === "dm") {
    if (Date.now() - job.comment_at > DM_DEADLINE) {
      await save("status = 'failed', error = 'Too old: Meta only allows a DM within 7 days of the comment'");
      return;
    }
    try {
      await ig.privateReply(igId, job.comment_id, job.dm_text);
    } catch (e) {
      if (!(e instanceof IgError && e.kind === "already")) return failed(e, "failed");
    }
    if (!job.reply_text) {
      await save("status = 'done', error = NULL");
      return;
    }
  } else if (job.reply_started) {
    // An earlier run stopped halfway, so the reply may be public already. Never risk posting it twice.
    await save("status = 'done', error = 'Public reply not confirmed'");
    return;
  }

  // Written before posting, and the lock is kept, so a crash from here on cannot cause a second reply.
  await db.prepare("UPDATE jobs SET status = 'reply', attempts = 1, reply_started = ?, error = NULL WHERE comment_id = ?").bind(Date.now(), job.comment_id).run();
  if (job.status === "dm") job.attempts = 1;
  try {
    await ig.publicReply(job.comment_id, job.reply_text);
  } catch (e) {
    const unclear = e instanceof IgError && (e.http === 0 || e.http >= 500);
    if (unclear) {
      await save("status = 'done', error = ?", `Public reply not confirmed: ${e.describe()}`);
      return;
    }
    await db.prepare("UPDATE jobs SET reply_started = NULL, attempts = ? WHERE comment_id = ?").bind(job.attempts, job.comment_id).run();
    return failed(e, "done");
  }
  await save("status = 'done', error = NULL");
}

// ---------- every minute ----------

/** Safety net for comments Meta never announced, and the main intake if webhooks do not work at all. */
async function poll(env: Env, state: State, ig: Instagram) {
  const now = Date.now();
  const webhooksWork = now - Number(state.webhook_comment_at ?? 0) < DAY;
  if (now - Number(state.polled_at ?? 0) < (webhooksWork ? 10 : 2) * MIN - 5000) return;
  await writeState(env.DB, { polled_at: now });
  const { results: rules } = await env.DB.prepare("SELECT DISTINCT media_id FROM rules WHERE enabled = 1").all<{ media_id: string | null }>();
  if (!rules.length) return;
  const media: Media[] = await ig.recentMedia(state.ig_id!, true);
  // Older posts are only checked when a rule names them.
  const older = rules.map((r) => r.media_id).filter((id) => id && !media.some((m) => m.id === id)).slice(0, 10) as string[];
  for (const id of older) {
    // A deleted post must not stop the others from being checked.
    await ig.mediaComments(id).then((m) => media.push(m), (e) => (e instanceof IgError && e.kind === "permanent" ? undefined : Promise.reject(e)));
  }
  await enqueue(env.DB, state, media.flatMap((m) => (m.comments?.data ?? []).map((comment) => ({ comment, mediaId: m.id, source: "poll" as const }))));
}

async function daily(env: Env, state: State, ig: Instagram) {
  const now = Date.now();
  if (now - Number(state.daily_at ?? 0) < DAY) return;
  await writeState(env.DB, { daily_at: now });
  await env.DB.prepare("DELETE FROM jobs WHERE created_at < ?").bind(now - KEEP_RECORDS).run();
  await ig.subscribe(state.ig_id!);
  if (!ig.unified && now - Number(state.token_at) > DAY) {
    const fresh = await ig.refreshToken();
    await writeState(env.DB, { token: fresh.access_token, token_at: now, token_expires: now + fresh.expires_in * 1000 });
  }
}

export async function tick(env: Env) {
  const state = await readState(env.DB);
  const ig = await client(env, state);
  if (!ig || state.token_dead) return;
  // Each step is independent: a failing poll must not stop queued DMs.
  const steps = [
    async () => { if (!state.ig_id) await connect(env, state, ig); },
    async () => { if (state.ig_id && !state.paused && Number(state.hold_until ?? 0) < Date.now()) await poll(env, state, ig); },
    async () => processQueue(env, state, ig),
    async () => { if (state.ig_id) await daily(env, state, ig); },
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (e) {
      await recordError(env.DB, e);
      if (e instanceof IgError && e.kind === "auth") return;
    }
  }
}
