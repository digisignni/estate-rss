import { html } from "hono/html";
import type { Job, Rule, State } from "./bot.ts";
import { DAY } from "./bot.ts";
import type { Media } from "./instagram.ts";

const layout = (title: string, body: unknown) => html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>
:root { color-scheme: light dark; --bg:#f6f5f2; --card:#fff; --ink:#1d1c1a; --dim:#66625b; --line:#dedad2; --accent:#0b6b50; --on-accent:#fff; --bad:#b3261e; }
@media (prefers-color-scheme: dark) { :root { --bg:#161614; --card:#201f1d; --ink:#edebe6; --dim:#a5a098; --line:#3a3834; --accent:#5cc9a3; --on-accent:#10241d; --bad:#ff9b91; } }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:16px/1.5 system-ui, sans-serif; }
main { max-width:760px; margin:0 auto; padding:24px 16px 64px; }
h1 { font-size:1.5rem; margin:0 0 16px; } h2 { font-size:1.1rem; margin:36px 0 12px; }
section, details { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px; margin-bottom:12px; }
summary { cursor:pointer; font-weight:600; overflow-wrap:anywhere; } details[open] summary { margin-bottom:16px; }
label { display:block; font-weight:600; margin-bottom:14px; } label.check { font-weight:400; }
small, .dim { color:var(--dim); font-weight:400; } small { display:block; }
input[type=text], textarea, select { display:block; width:100%; margin-top:4px; padding:10px; font:inherit; color:inherit; background:var(--bg); border:1px solid var(--line); border-radius:8px; }
button { font:inherit; font-weight:600; padding:10px 16px; border-radius:8px; border:1px solid var(--line); background:transparent; color:inherit; cursor:pointer; }
button.main { background:var(--accent); border-color:var(--accent); color:var(--on-accent); }
:focus-visible { outline:3px solid var(--accent); outline-offset:2px; }
.row { display:flex; flex-wrap:wrap; gap:8px; } .bad { color:var(--bad); } p { margin:0 0 10px; } ul { margin:0 0 14px; padding-left:20px; }
.note { border-left:4px solid var(--accent); padding:8px 12px; background:var(--card); }
.job { border-top:1px solid var(--line); padding:10px 0; overflow-wrap:anywhere; } .job:first-child { border:0; }
</style>
</head>
<body><main>${body}</main></body>
</html>`;

export const homePage = () => layout("Comment bot", html`<h1>Comment bot</h1><p>This service answers comments on one Instagram account.</p><p><a href="/privacy">Privacy policy</a></p>`);

const owner = (username?: string) => (username ? html`<a href="https://www.instagram.com/${username}/">@${username}</a>` : "the account owner");

export const privacyPage = (username?: string) => layout("Privacy policy", html`<h1>Privacy policy</h1>
<p>This service is run by ${owner(username)} on Instagram, only for that account. When you comment one of the announced keywords on a post, it replies to your comment and sends you one direct message with the link you asked for.</p>
<h2>What is stored</h2>
<p>For comments that contain a keyword: your username, the comment's text, ID and time, the post it was made on, the messages prepared for you, and whether they were sent. Other comments are read but not stored.</p>
<h2>What it is used for</h2>
<p>Only to send you the reply and message once, and to see whether that worked. Nothing is sold, used for advertising or shared, except with the providers needed to run the service: Meta (Instagram) and Cloudflare (hosting and database).</p>
<h2>How long</h2>
<p>Records are deleted automatically after about 90 days, or earlier <a href="/data-deletion">if you ask</a>.</p>
<h2>Contact</h2>
<p>Send a direct message to ${owner(username)} on Instagram.</p>`);

export const deletionPage = (username?: string) => layout("Delete your data", html`<h1>Delete your data</h1>
<p>Send a direct message saying “delete my data” to ${owner(username)} on Instagram, from the account you commented with. All records of your username will be removed.</p>`);

const ago = (ms?: string | number | null) => {
  if (!ms) return "never";
  const min = Math.round((Date.now() - Number(ms)) / 60_000);
  return min < 1 ? "just now" : min < 60 ? `${min} min ago` : min < 2880 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} days ago`;
};

const jobStatus = (j: Job) =>
  j.status === "done" ? (j.error ? "DM sent, but the public reply had a problem" : j.reply_text ? "DM and public reply sent" : "DM sent")
  : j.status === "reply" ? "DM sent, public reply waiting"
  : j.status === "failed" ? "Failed"
  : j.error ? `Will try again (tried ${j.attempts}×)` : "Waiting";

function ruleForm(media: Media[], rule?: Rule) {
  const known = !rule?.media_id || media.some((m) => m.id === rule.media_id);
  return html`<form method="post" action="/admin/rule">
<input type="hidden" name="id" value="${rule?.id ?? ""}">
<label>Keywords <small>Separate with commas. Upper or lower case does not matter; the whole word must match.</small>
<input type="text" name="keywords" required value="${rule?.keywords ?? ""}" placeholder="link, guide"></label>
<label>DM <small>Put your link in here. {username} becomes the person's username. Max 1000 bytes.</small>
<textarea name="dm_text" rows="5" required placeholder="Hey {username}! Here is the link you asked for: https://…">${rule?.dm_text ?? ""}</textarea></label>
<label>Public replies <small>One per line; one is picked at random. Leave empty for no public reply.</small>
<textarea name="replies" rows="4">${rule ? rule.replies : "Sent you a DM 📩\nJust sent it, check your DMs!\nIt's in your DMs (look in Requests too) 🙌"}</textarea></label>
<label>Where <select name="media_id">
<option value="">All my posts and reels</option>
${known ? "" : html`<option value="${rule!.media_id}" selected>The post chosen earlier (${rule!.media_id})</option>`}
${media.map((m) => html`<option value="${m.id}" ${m.id === rule?.media_id ? "selected" : ""}>${m.timestamp?.slice(0, 10)} · ${(m.caption ?? "(no caption)").slice(0, 60)}</option>`)}
</select></label>
<label class="check"><input type="checkbox" name="enabled" value="1" ${!rule || rule.enabled ? "checked" : ""}> Switched on</label>
<div class="row"><button class="main">Save</button>
${rule ? html`<button name="action" value="delete" formnovalidate onclick="return confirm('Delete this rule?')">Delete</button>` : ""}</div>
</form>`;
}

export function adminPage(d: {
  state: State;
  media: Media[];
  rules: (Rule & { sent: number })[];
  jobs: Job[];
  waiting: number;
  secrets: Record<string, boolean>;
  message?: string;
}) {
  const { state } = d;
  const recent = (v?: string) => Date.now() - Number(v ?? 0) < DAY;
  const problems = [
    ...Object.entries(d.secrets).filter(([, set]) => !set).map(([name]) => `The ${name} secret is not set yet.`),
    state.token_dead ? "Instagram rejects the token. Create a new one and replace the IG_TOKEN secret (SETUP.md, “If something breaks”)." : "",
    state.token_expires && Number(state.token_expires) - Date.now() < 14 * DAY ? "The token expires within 14 days and automatic renewal is not working." : "",
    Number(state.hold_until ?? 0) > Date.now() ? "Instagram asked us to slow down. Sending continues by itself." : "",
    recent(state.bad_signature_at) && Number(state.bad_signature_at) > Number(state.webhook_at ?? 0) ? "A webhook arrived with a signature that does not match. Check the APP_SECRET secret." : "",
    recent(state.last_error_at) ? `Last error (${ago(state.last_error_at)}): ${state.last_error}` : "",
  ].filter(Boolean);
  return layout("Comment bot admin", html`<h1>Comment bot</h1>
${d.message ? html`<p class="note" role="status">${d.message}</p>` : ""}
<section>
<p><strong>${state.paused ? "Paused" : state.ig_id && !state.token_dead ? `Running for @${state.username}` : "Not connected yet"}</strong></p>
${problems.length ? html`<ul class="bad">${problems.map((p) => html`<li>${p}</li>`)}</ul>` : ""}
<p class="dim">Last comment by webhook: ${ago(state.webhook_comment_at)}. Last webhook of any kind: ${ago(state.webhook_at)}. Last check of recent posts: ${ago(state.polled_at)}. Waiting to be sent: ${d.waiting}.</p>
<div class="row">
<form method="post" action="/admin/connect"><button>Check connection</button></form>
<form method="post" action="/admin/pause"><button>${state.paused ? "Resume" : "Pause"}</button></form>
</div>
</section>
<h2>Rules</h2>
${d.rules.map((r) => html`<details><summary>${r.keywords} <span class="dim">· ${r.enabled ? "on" : "off"} · ${r.media_id ? "one post" : "all posts"} · ${r.sent} DMs in the last 90 days</span></summary>${ruleForm(d.media, r)}</details>`)}
<details ${d.rules.length ? "" : "open"}><summary>Add a rule</summary>${ruleForm(d.media)}</details>
<h2>Recent activity</h2>
<section>${d.jobs.length ? d.jobs.map((j) => html`<div class="job"><strong>@${j.username}</strong> “${j.comment_text}”<br>
<span class="${j.status === "failed" ? "bad" : "dim"}">${jobStatus(j)} · ${ago(j.created_at)} · ${j.source}</span>${j.error ? html`<small>${j.error}</small>` : ""}</div>`) : "No matching comments yet."}</section>
<h2>Delete a person's data</h2>
<section><form method="post" action="/admin/forget"><label>Username <input type="text" name="username" required placeholder="someone" autocapitalize="off"></label><button>Delete their records</button></form></section>`);
}
