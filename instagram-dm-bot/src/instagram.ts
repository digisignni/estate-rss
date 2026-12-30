// Thin client for Meta's official Instagram API. Two login types share the same endpoints:
//   Instagram Login: tokens start with "IG", host graph.instagram.com, 60 days, refreshable
//   Unified Login:   tokens start with "EAA", host graph.facebook.com, normally never expire

export class IgError extends Error {
  code: number;
  subcode: number;
  http: number;
  constructor(message: string, http: number, code = 0, subcode = 0) {
    super(message);
    this.code = code;
    this.subcode = subcode;
    this.http = http;
  }
  /** What the queue should do about it. */
  get kind(): "auth" | "rate" | "blocked" | "already" | "retry" | "permanent" {
    if (this.code === 190) return "auth";
    if (this.http === 429 || [4, 17, 32, 613, 80002, 80006].includes(this.code)) return "rate";
    if (this.code === 368) return "blocked";
    // The comment already used its one private reply, e.g. our earlier try timed out but arrived.
    if (this.code === 10900 || this.subcode === 2534025) return "already";
    // 2534001 is also what Meta returns when it throttles private replies. 3/10/200 are
    // permission problems the owner can fix (such as the "Allow access to messages" switch).
    if (this.http === 0 || this.http >= 500 || [1, 2, 3, 10, 200].includes(this.code) || this.subcode === 2534001) return "retry";
    return "permanent";
  }
  describe() {
    return `${this.message} [http ${this.http}, code ${this.code}, subcode ${this.subcode}]`.slice(0, 500);
  }
}

export interface Comment {
  id: string;
  text?: string;
  username?: string;
  timestamp?: string;
  parent_id?: string;
  from?: { id?: string; username?: string; self_ig_scoped_id?: string };
}
export interface Media {
  id: string;
  caption?: string;
  timestamp?: string;
  media_product_type?: string;
  comments?: { data: Comment[] };
}

const COMMENT_FIELDS = "comments.limit(50){id,text,username,from,timestamp}";

export class Instagram {
  readonly unified: boolean;
  private token: string;
  private version: string;
  constructor(token: string, version: string) {
    this.token = token;
    this.version = version;
    this.unified = !token.startsWith("IG");
  }

  private async call<T>(method: "GET" | "POST", path: string, query: Record<string, string> = {}, body?: unknown): Promise<T> {
    const host = this.unified ? "https://graph.facebook.com" : "https://graph.instagram.com";
    const qs = new URLSearchParams(query).toString();
    let res: Response;
    let data: any;
    try {
      res = await fetch(`${host}/${this.version}/${path}${qs ? `?${qs}` : ""}`, {
        method,
        headers: { Authorization: `Bearer ${this.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10_000),
      });
      data = await res.json();
    } catch (e) {
      throw new IgError(`No usable answer from Instagram (${(e as Error).name})`, 0);
    }
    if (!res.ok || data?.error) {
      const err = data?.error ?? {};
      throw new IgError(err.message ?? "Unknown error", res.status, err.code, err.error_subcode);
    }
    return data as T;
  }

  /** The professional account this token belongs to. */
  async account(preferred: string): Promise<{ id: string; username: string }> {
    let accounts: { id: string; username: string }[];
    if (this.unified) {
      accounts = (await this.call<{ data: { id: string; username: string }[] }>("GET", "me/assigned_instagram_accounts", { fields: "id,username" })).data;
    } else {
      // Documented as wrapped in data[], returned flat in practice. user_id (not id) is the one webhooks use.
      const me = await this.call<any>("GET", "me", { fields: "user_id,username" });
      const row = me.data?.[0] ?? me;
      accounts = [{ id: String(row.user_id), username: row.username }];
    }
    const want = preferred.trim().replace(/^@/, "").toLowerCase();
    const found = want ? accounts.filter((a) => a.username.toLowerCase() === want) : accounts;
    if (found.length === 1) return found[0]!;
    const seen = accounts.map((a) => `@${a.username}`).join(", ") || "none";
    throw new IgError(
      found.length ? `The token covers several accounts (${seen}). Set IG_USERNAME in wrangler.jsonc.`
        : `The token does not cover ${want ? `@${want}` : "any Instagram account"} (it sees: ${seen}).`,
      200,
    );
  }

  subscribe(igId: string) {
    return this.call("POST", `${igId}/subscribed_apps`, { subscribed_fields: "comments" });
  }

  async recentMedia(igId: string, withComments: boolean) {
    const fields = withComments ? `id,${COMMENT_FIELDS}` : "id,caption,timestamp,media_product_type";
    return (await this.call<{ data: Media[] }>("GET", `${igId}/media`, { fields, limit: withComments ? "10" : "50" })).data;
  }

  mediaComments(mediaId: string) {
    return this.call<Media>("GET", mediaId, { fields: `id,${COMMENT_FIELDS}` });
  }

  /** The one DM Meta allows per comment, within 7 days of it. */
  privateReply(igId: string, commentId: string, text: string) {
    return this.call("POST", `${igId}/messages`, {}, { recipient: { comment_id: commentId }, message: { text } });
  }

  publicReply(commentId: string, message: string) {
    return this.call("POST", `${commentId}/replies`, {}, { message });
  }

  /** Instagram Login only. The token must be at least 24 hours old. */
  async refreshToken(): Promise<{ access_token: string; expires_in: number }> {
    const url = `https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(this.token)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    const data = (await res.json()) as any;
    if (!res.ok || !data.access_token) {
      throw new IgError(data?.error?.message ?? "Token refresh failed", res.status, data?.error?.code, data?.error?.error_subcode);
    }
    return data;
  }
}
