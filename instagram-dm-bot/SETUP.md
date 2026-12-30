# Setup

Someone comments your keyword, they get a public reply and a DM with your link. This guide takes you from nothing to that, in five parts. Do them in order.

You need: a computer (only for the setup), your Instagram account, a Facebook account, and a **second Instagram account** for testing, because the bot ignores your own comments.

Meta moves and renames buttons often. If a label differs from this guide, look for the nearest match.

Keep a private note (a password manager is ideal) with these five things as you collect them. Never post them or put them in a chat.

| Name | What it is | Where it comes from |
|---|---|---|
| Worker address | `https://instagram-dm-bot.SOMETHING.workers.dev` | Part 2 |
| `ADMIN_PASSWORD` | Password for your control page, at least 12 characters | You make it up |
| `VERIFY_TOKEN` | Any long random word, letters and numbers only | You make it up |
| `APP_SECRET` | Proves that messages really come from Meta | Part 3 |
| `IG_TOKEN` | Lets the bot act for your Instagram account | Part 3 |

## Part 1: Instagram app

1. **Professional account.** Settings → Account type and tools → Switch to professional account. Creator or Business both work, and both are free.
2. **Public account.** Settings → Account privacy → Private account **off**.
3. **Allow the bot to send messages.** Settings → Messages and story replies → Message controls → Connected tools → **Allow access to messages** on.
4. Leave ManyChat connected for now. You switch it off in part 5.

## Part 2: Cloudflare

1. Create a free account at <https://dash.cloudflare.com/sign-up> and confirm your email address. Stay on the Free plan. It needs no card.
2. Install Node.js (the LTS version, 22.18 or newer) from <https://nodejs.org>.
3. Get the code. On GitHub, open the `estate-rss` repository, pick the branch `claude/magical-einstein-658h1k`, then Code → Download ZIP, and unzip it.
4. Open a terminal (Mac: Terminal, Windows: PowerShell). Type `cd `, drag the `instagram-dm-bot` folder into the window, and press Enter.
5. Run these one at a time. The second opens your browser; click Allow.

   ```
   npm install
   npx wrangler login
   npx wrangler d1 create instagram-dm-bot
   ```

   If the last command offers to add the database to your configuration file, answer **no**.
6. It prints a `database_id`. Open `wrangler.jsonc` in a text editor, replace `PASTE-YOUR-DATABASE-ID-HERE` with that id (keep the quotes), and save.
7. Put the bot online:

   ```
   npm run deploy
   ```

   Answer yes to applying the migration. If asked, choose a `workers.dev` name; it becomes part of your address. At the end it prints your **Worker address**. Note it.
8. Set the two values you made up. Each command asks for the value; nothing shows while you paste, which is normal.

   ```
   npx wrangler secret put ADMIN_PASSWORD
   npx wrangler secret put VERIFY_TOKEN
   ```

**Check:** open `https://YOUR-WORKER-ADDRESS/admin`. Log in with user `admin` and your password. You should see "Comment bot".

## Part 3: Meta's developer site

### 3a. Create the app

1. Go to <https://developers.facebook.com/apps>, log in with Facebook and register as a developer if asked. It is free.
2. **Create app** → enter a name and contact email. Don't use "Instagram", "Insta" or "Facebook" in the name; Meta rejects those.
3. Use case: **Manage messaging & content on Instagram** (under Content management).
4. Business portfolio: choose yours, or create one. It is free, and you can skip business verification.
5. Finish. Then open **Use cases → Customize** on the Instagram use case and look at the left menu:
   - **API setup with Unified login**: do 3b. New apps get this one.
   - **API setup with Instagram login**: do 3c. Only older apps still have it.

### 3b. Unified login (new apps)

1. **Add your Instagram account to the portfolio.** <https://business.facebook.com> → Settings → Accounts → Instagram accounts → **+ Add**, and log in to Instagram.
2. Back in the app, on **API setup with Unified login**, open **Configure your app** → **Create new configuration**. Keep the defaults, and check that:
   - the token never expires;
   - these permissions are included: `instagram_basic`, `instagram_manage_comments`, `instagram_manage_messages`.

   Then choose **Use this configuration**.
3. **Generate access tokens → Add account.** Add your Instagram account as an **Instagram Tester**.
4. Accept the invitation in a browser on instagram.com: Settings → Website permissions → Apps and websites → **Tester invites**.
5. Back in the app: **Generate token**, approve everything, and copy it. It starts with `EAA`. This is your `IG_TOKEN`.
6. **App settings → Basic → App secret → Show.** This is your `APP_SECRET`.

Go to 3d.

### 3c. Instagram login (older apps only)

1. Under **API setup with Instagram login**, add these permissions: `instagram_business_basic`, `instagram_business_manage_comments`, `instagram_business_manage_messages`.
2. Add your Instagram account as an **Instagram Tester** (App roles → Roles) and accept it as in 3b step 4.
3. **Generate token** and copy it. It starts with `IG`. This is your `IG_TOKEN`. The bot renews it by itself.
4. Copy the **Instagram app secret** from the same page. This is your `APP_SECRET`. The secret under App settings → Basic is a different one and will not work.

### 3d. Give both values to the bot

In the terminal from part 2:

```
npx wrangler secret put APP_SECRET
npx wrangler secret put IG_TOKEN
```

### 3e. Connect the webhook

This is how Meta tells the bot about a new comment straight away.

1. On the same API setup page, open **Configure webhooks**.
2. Callback URL: `https://YOUR-WORKER-ADDRESS/webhook`
3. Verify token: your `VERIFY_TOKEN`.
4. **Verify and save**, then switch on **Subscribe** for `comments`.

### 3f. Make the app live

In development mode, Meta gives the bot no comments at all, so don't skip this.

1. **App settings → Basic**: fill in the following and save.
   - Privacy policy URL: `https://YOUR-WORKER-ADDRESS/privacy`
   - User data deletion (instructions URL): `https://YOUR-WORKER-ADDRESS/data-deletion`
   - App icon: any 1024 × 1024 image that is yours
   - Category: whatever fits
2. Click **Publish** in the left menu (or switch App mode to **Live**). Complete the data use questions if Meta asks.

You should not need App Review. See "Do I need App Review?" below.

## Part 4: Turn it on

1. Open `https://YOUR-WORKER-ADDRESS/admin` and click **Check connection**. It should show "Running for @yourname".
2. Open **Add a rule**:
   - **Keywords**: `link, guide`. The whole word must match; capitals don't matter.
   - **DM**: your message with your link in it.
   - **Public replies**: a few variations, one per line. The bot picks one at random.
   - **Where**: one reel, or all posts. For testing, choose one reel where ManyChat has no automation.
3. Save.

## Part 5: Test, then replace ManyChat

1. From your **second** account, comment the keyword on that reel.
2. Within a minute or two you should see the public reply, and a DM in the second account. If that account doesn't follow you, look under Messages → **Requests**.
3. The control page lists the comment under **Recent activity** with "DM and public reply sent".
4. When it works, disconnect Instagram in ManyChat (Settings → Instagram → Disconnect), so nobody is answered twice. Then set your rule to all posts if you want that, and cancel your ManyChat plan.

After this you only need the control page. It works on your phone too.

## Good to know

- **One DM per person, per rule, per post.** Commenting five times sends one DM.
- **At most 110 DMs an hour.** If a reel goes viral, the rest wait in a queue and go out over the next hours. Meta documents a higher limit, but developers report being blocked at around 130 to 150.
- **Old comments.** Meta allows the DM up to 7 days after the comment.
- **Your laptop can be off.** Everything runs at Cloudflare. You can delete the folder, though you need it again to change a secret from the terminal. You can also change secrets in the Cloudflare dashboard: Workers & Pages → instagram-dm-bot → Settings → Variables and Secrets.
- **Records** are deleted after 90 days. If someone asks you to delete theirs, use "Delete a person's data" on the control page.
- **Cost.** On the Free plan Cloudflare stops at its limits and doesn't bill you.

### Do I need App Review?

Meta's own pages disagree. The App Review page says an app that only handles your own account doesn't need it. The webhooks page says comment webhooks need "Advanced Access", which does require review. Developers report that a live app without review receives comments from everyone.

The bot doesn't depend on the answer: every couple of minutes it also looks for new comments itself. If the webhook stays silent, DMs arrive a little later. That check covers your 10 newest posts plus any post you picked in a rule, so for an older reel, make a rule for that reel.

## If something breaks

The control page shows the last error at the top. Start there.

| What you see | What to do |
|---|---|
| "Instagram rejects the token" | Generate a new token (3b step 5 or 3c step 3), run `npx wrangler secret put IG_TOKEN`, click Check connection. This happens after you change your Instagram or Facebook password. |
| Meta won't verify the webhook | The address must end in `/webhook`, and the verify token must match exactly. Set `VERIFY_TOKEN` again if unsure. |
| "Last comment by webhook" never changes | The app must be live (3f), the account public (part 1), and `comments` subscribed (3e). If all three are right, `APP_SECRET` is probably wrong: set it again. |
| Nothing happens at all | Is the bot paused or the rule switched off? Did you comment from your own account? Is the whole keyword in the comment? |
| Error with code 10 or 200 | "Allow access to messages" is off (part 1), or the token lacks a permission. Generate it again and approve everything. |
| "token does not cover any Instagram account" | Facebook Login for Business → Configurations → Edit → add `business_management`. Then generate a new token. |
| "+ Add" or the token window is blank, or says "Invalid code" | A fault on Meta's side reported in November 2026. Try another browser with ad blockers off, or see <https://procwire.com/blog/meta-token-generator-blank-page>. |
| The public reply appears but no DM | Look under Requests in the second account. |
| The control page says to set `ADMIN_PASSWORD` | It is missing or shorter than 12 characters. Set it again. |

To stop everything at once, click **Pause** on the control page.
