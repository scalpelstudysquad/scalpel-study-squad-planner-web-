/**
 * 20th Notebook — Google Drive OAuth broker
 * Deploy as a Cloudflare Worker with a KV namespace bound as TOKENS.
 *
 * Required Worker secrets:
 *   GOOGLE_CLIENT_ID
 *   GOOGLE_CLIENT_SECRET
 *   TOKEN_ENCRYPTION_KEY  (32 random bytes encoded as 64 hex characters)
 *
 * Required variable:
 *   GOOGLE_REDIRECT_URI = https://<worker-host>/oauth/callback
 *
 * KV stores only AES-GCM encrypted refresh tokens and short-lived OAuth state.
 * Study data and PDFs are never sent to this Worker.
 */
const ALLOWED_RETURN_ORIGINS = new Set([
  "https://scalpelstudysquad.github.io",
  "https://localhost",
  "capacitor://localhost",
  "http://localhost"
]);
const ALLOWED_WEB_RETURN = "https://scalpelstudysquad.github.io/scalpel-study-squad-planner-web-/";
const ALLOWED_ANDROID_RETURN = "20thnotebook://oauth-callback";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const encoder = new TextEncoder();

function json(data, status = 200, origin = "*") {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": origin,
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    }
  });
}
function corsOrigin(request) {
  const origin = request.headers.get("Origin") || "";
  return ALLOWED_RETURN_ORIGINS.has(origin) ? origin : "";
}
function randomHex(bytes = 32) {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return [...data].map(v => v.toString(16).padStart(2, "0")).join("");
}
function validDeviceId(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}
function safeReturnUrl(value) {
  if (value === ALLOWED_WEB_RETURN || value === ALLOWED_ANDROID_RETURN) return value;
  return null;
}
async function encryptionKey(env) {
  if (!/^[a-f0-9]{64}$/i.test(env.TOKEN_ENCRYPTION_KEY || "")) {
    throw new Error("Worker encryption key is not configured.");
  }
  const raw = new Uint8Array((env.TOKEN_ENCRYPTION_KEY.match(/.{2}/g) || []).map(x => parseInt(x, 16)));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function encryptToken(token, env) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await encryptionKey(env);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(token));
  return JSON.stringify({
    iv: [...iv].map(v => v.toString(16).padStart(2, "0")).join(""),
    data: [...new Uint8Array(encrypted)].map(v => v.toString(16).padStart(2, "0")).join("")
  });
}
async function decryptToken(payload, env) {
  const saved = JSON.parse(payload);
  const fromHex = s => new Uint8Array((s.match(/.{2}/g) || []).map(x => parseInt(x, 16)));
  const key = await encryptionKey(env);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromHex(saved.iv) }, key, fromHex(saved.data));
  return new TextDecoder().decode(plain);
}
async function exchangeCode(code, env) {
  const body = new URLSearchParams({
    code,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    grant_type: "authorization_code"
  });
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error_description || result.error || "Google token exchange failed.");
  return result;
}
async function refreshAccessToken(deviceId, env) {
  const encrypted = await env.TOKENS.get("refresh:" + deviceId);
  if (!encrypted) return null;
  const refreshToken = await decryptToken(encrypted, env);
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: "refresh_token"
    })
  });
  const result = await response.json();
  if (!response.ok) {
    if (result.error === "invalid_grant") await env.TOKENS.delete("refresh:" + deviceId);
    throw new Error(result.error_description || result.error || "Google token refresh failed.");
  }
  return result;
}
async function handle(request, env) {
  const url = new URL(request.url);
  const origin = corsOrigin(request);
  if (request.method === "OPTIONS") {
    if (!origin) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin"
    }});
  }
  if (url.pathname === "/health") return json({ ok: true, service: "20th Notebook Drive Auth" });
  if (url.pathname === "/oauth/start" && request.method === "GET") {
    const device = url.searchParams.get("device") || "";
    const returnTo = safeReturnUrl(url.searchParams.get("return_to") || "");
    if (!validDeviceId(device) || !returnTo) return new Response("Invalid authorization request.", { status: 400 });
    const state = randomHex();
    await env.TOKENS.put("state:" + state, JSON.stringify({ device, returnTo }), { expirationTtl: 600 });
    const auth = new URL(GOOGLE_AUTH_URL);
    auth.search = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: env.GOOGLE_REDIRECT_URI,
      response_type: "code",
      scope: DRIVE_SCOPE,
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state
    });
    return Response.redirect(auth.toString(), 302);
  }
  if (url.pathname === "/oauth/callback" && request.method === "GET") {
    const state = url.searchParams.get("state") || "";
    const stored = await env.TOKENS.get("state:" + state);
    if (!stored) return new Response("Authorization expired or invalid. Return to 20th Notebook and try again.", { status: 400 });
    await env.TOKENS.delete("state:" + state);
    const context = JSON.parse(stored);
    const error = url.searchParams.get("error");
    if (error) return Response.redirect(context.returnTo + (context.returnTo.includes("?") ? "&" : "?") + "drive_auth=error", 302);
    try {
      const tokens = await exchangeCode(url.searchParams.get("code") || "", env);
      if (!tokens.refresh_token) throw new Error("Google did not return a refresh token. Disconnect the app in your Google Account and connect again.");
      await env.TOKENS.put("refresh:" + context.device, await encryptToken(tokens.refresh_token, env));
      return Response.redirect(context.returnTo + (context.returnTo.includes("?") ? "&" : "?") + "drive_auth=connected", 302);
    } catch (err) {
      return new Response("Google authorization failed: " + err.message, { status: 400 });
    }
  }
  if (url.pathname === "/api/access-token" && request.method === "POST") {
    if (!origin && request.headers.get("Origin") !== null) return json({ error: "Origin not allowed." }, 403);
    const body = await request.json().catch(() => ({}));
    if (!validDeviceId(body.device)) return json({ error: "Invalid device." }, 400, origin);
    try {
      const token = await refreshAccessToken(body.device, env);
      if (!token) return json({ connected: false }, 200, origin || "*");
      return json({ connected: true, access_token: token.access_token, expires_in: token.expires_in }, 200, origin || "*");
    } catch (err) {
      return json({ error: err.message }, 401, origin || "*");
    }
  }
  if (url.pathname === "/api/disconnect" && request.method === "POST") {
    if (!origin) return json({ error: "Origin not allowed." }, 403);
    const body = await request.json().catch(() => ({}));
    if (!validDeviceId(body.device)) return json({ error: "Invalid device." }, 400, origin);
    const key = "refresh:" + body.device;
    const encrypted = await env.TOKENS.get(key);
    if (encrypted) {
      try {
        const refreshToken = await decryptToken(encrypted, env);
        await fetch("https://oauth2.googleapis.com/revoke", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: refreshToken })
        });
      } catch (err) {
        console.warn("Google token revocation could not be confirmed.");
      }
    }
    await env.TOKENS.delete(key);
    return json({ connected: false }, 200, origin || "*");
  }
  return json({ error: "Not found." }, 404, origin || "*");
}
export default {
  fetch(request, env) {
    return handle(request, env).catch(err => {
      console.error("20th Notebook auth worker:", err);
      return new Response("Authentication service error.", { status: 500 });
    });
  }
};
