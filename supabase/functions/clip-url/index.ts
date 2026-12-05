// clip-url: read-only access to attempt audio for offline analysis (the maintainer bot), without handing out the service key.
// Auth: header `x-clip-secret: <shared secret>`. Its SHA-256 must be in public.clip_access_keys (RLS on, no policies, service role only).
// The service role key is used only here, server-side, and never returned.
// POST JSON, one of:
//   { "attempt_id": "<uuid>" }            -> { url, path, expires_in, attempt: {...} }   short-lived signed URL for that attempt's clip
//   { "path": "<uid>/<file>.webm" }       -> { url, path, expires_in }
//   { "list": { "since": "<ISO>", "limit": 50 } } -> { attempts: [{ id, created_at, ref, mode, graded_correct, path }] }
// Optional "expires_in" (seconds, 60..3600, default 600).
import { createClient } from "npm:@supabase/supabase-js@2";

const BUCKET = "attempt-audio";
const PATH_RE = /^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,120}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
async function sha256Hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const secret = (req.headers.get("x-clip-secret") || "").trim();
  if (secret.length < 32) return json({ error: "unauthorized" }, 401);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const hash = await sha256Hex(secret);
  const k = await admin.from("clip_access_keys").select("id").eq("key_hash", hash).maybeSingle();
  if (k.error) return json({ error: "key check failed" }, 500);
  if (!k.data) return json({ error: "unauthorized" }, 401);

  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: "body must be JSON" }, 400); }
  const expiresIn = Math.min(3600, Math.max(60, Number(body.expires_in) || 600));

  if (body.list) {
    const since = typeof body.list.since === "string" ? body.list.since : "1970-01-01T00:00:00Z";
    const limit = Math.min(200, Math.max(1, Number(body.list.limit) || 50));
    const r = await admin.from("attempts").select("id, created_at, mode, graded_correct, audio_clip_url, details->>ref")
      .gte("created_at", since).order("created_at", { ascending: true }).limit(limit);
    if (r.error) return json({ error: r.error.message }, 500);
    return json({ attempts: (r.data || []).map((a: any) => ({ id: a.id, created_at: a.created_at, ref: a.ref, mode: a.mode, graded_correct: a.graded_correct, path: a.audio_clip_url })) });
  }

  let path: string | null = null, attempt: any = null;
  if (typeof body.attempt_id === "string") {
    if (!UUID_RE.test(body.attempt_id)) return json({ error: "bad attempt_id" }, 400);
    const r = await admin.from("attempts").select("id, created_at, mode, graded_correct, audio_clip_url, details->>ref").eq("id", body.attempt_id).maybeSingle();
    if (r.error) return json({ error: r.error.message }, 500);
    if (!r.data) return json({ error: "no such attempt" }, 404);
    attempt = { id: r.data.id, created_at: r.data.created_at, ref: (r.data as any).ref, mode: r.data.mode, graded_correct: r.data.graded_correct };
    path = r.data.audio_clip_url;
    if (!path) return json({ error: "this attempt has no clip", attempt }, 404);
  } else if (typeof body.path === "string") {
    path = body.path;
  } else {
    return json({ error: "send attempt_id, path or list" }, 400);
  }
  if (!PATH_RE.test(path!)) return json({ error: "bad path" }, 400);
  const s = await admin.storage.from(BUCKET).createSignedUrl(path!, expiresIn);
  if (s.error || !s.data) return json({ error: s.error ? s.error.message : "could not sign" }, 404);
  return json({ url: s.data.signedUrl, path, expires_in: expiresIn, attempt });
});
