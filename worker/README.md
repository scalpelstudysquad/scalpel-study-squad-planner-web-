# 20th Notebook Drive Auth Worker

This Worker is deployed from the repository root using `wrangler.toml`.

- Entry point: `worker/drive-auth.js`
- KV binding: `TOKENS`
- OAuth callback: `https://20th-notebook-drive-auth.scalpelstudysquad.workers.dev/oauth/callback`

Required Cloudflare production secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `TOKEN_ENCRYPTION_KEY` (64 hexadecimal characters representing 32 random bytes).

The Worker stores only encrypted Google OAuth refresh tokens and short-lived OAuth state in KV. Study notes, backup JSON, and PDFs are not sent to this Worker.
