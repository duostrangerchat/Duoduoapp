# duostranger – go live

## Deploy
1. Node 20+, then `npm i -g wrangler && wrangler login` (free Cloudflare account)
2. `wrangler secret put IP_SALT` → type any long random string
3. `wrangler deploy`  → open the URL on two devices, tick 18+, tap Start on both.

## Bot check (Cloudflare Turnstile, free)
1. Cloudflare dashboard → Turnstile → Add widget → your domain (add the workers.dev host too for testing).
   Mode: Managed. Copy the **site key** and **secret key**.
2. Site key  → `public/index.html`, set `const TS_KEY="0x4AAAA..."`
3. Secret    → `wrangler secret put TURNSTILE_SECRET`
4. `wrangler deploy`
Without the secret the server skips verification (fine for local testing, NOT for launch).
Extra bot limits are built in: max 5 connections per IP, message and find rate limits.

## Safety features included
- 18+ checkbox required before Start (links to /terms.html and /privacy.html – fill in the [PLACEHOLDERS])
- Block and Report (⚑) in every chat. Blocked people never match you again. 3 different reporters in 24h = auto-ban 24h, x3 for each repeat (max 30 days).
- Interest matching: waiting strangers are ranked by shared interests, then by wait time.

## Before launch
- Replace YOUR-DOMAIN in index.html (og:image, og:url); set your contact email in terms/privacy.
- Local test: `wrangler dev` → http://localhost:8787 in two tabs.
