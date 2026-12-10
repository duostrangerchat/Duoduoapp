# duostranger – final

Files (all in one flat folder, upload to GitHub root):
index.html sw.js manifest.json _headers og.png icon-*.png terms.html privacy.html worker.js wrangler.toml .assetsignore README.md

Cloudflare: Workers & Pages -> Import repository -> deploy command `npx wrangler deploy`.

Secrets (Worker -> Settings -> Variables and Secrets):
- IP_SALT          any long random text
- TURNSTILE_SECRET Turnstile secret key (bot check; skipped if unset)
Site key goes in index.html: const TS_KEY="...";

Voice notes: opt-in on the home screen, both people must enable, unlocks after 3 messages each, max 30s, relayed only.
Settings in worker.js: GRACE (how long a chat is held after a disconnect, now 10 min), HIST (messages kept, 60).
Still to do: replace YOUR-DOMAIN in index.html, fill [DATE] and [your-email] in terms.html and privacy.html.
