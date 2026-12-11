// mcp: Scripture Memory MCP server v1 (Streamable HTTP, stateless) for ChatGPT / other MCP clients.
// Auth (verify_jwt = false; this function does its own auth, modeled on clip-url):
//   the shared secret may arrive as  Authorization: Bearer <secret>  |  x-mcp-secret: <secret>  |  ?token=<secret>
//   Its SHA-256 must match a non-revoked row in public.mcp_access_keys (RLS on, no policies, service role only).
//   The matched row's user_id scopes every query. The service role key is used only here and never returned.
// Logging: structured JSON console.log (Edge Function logs) + rows in public.mcp_logs. Tokens and signed URLs are redacted.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { createMcpHandler, McpServer } from "npm:@modelcontextprotocol/server@2.5.0";
import { z } from "npm:zod@4.3.6";

const VERSION = "1.0.0";
const BUCKET = "attempt-audio";
const TZ = "America/New_York";
const BLOCK_TARGETS = [25, 20, 15, 10, 5]; // scheduler.js real mode
const PATH_RE = /^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,120}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS, DELETE",
  "Access-Control-Allow-Headers": "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id, x-mcp-secret, x-client-info, apikey",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version",
  "Access-Control-Max-Age": "86400",
};

const INSTRUCTIONS = [
  "You sit with Chris reviewing his box of scripture memory note cards.",
  "Open a session by checking get_user_prefs (for his Endless bookmark) and get_due_verses (for today's spaced-repetition order), then walk the due cards in the order returned.",
  "When he recites a verse, diff his recognized text against the target verse carefully: ignore punctuation and capitalization differences, but catch missed, swapped, and added words. Only an exact word match counts as correct (the app grades strictly: 0 word errors).",
  "Log every recitation with log_attempt (graded_correct, a details object with missed/extra/swapped words, and verbal_feedback = the short spoken feedback you give him).",
  "Give crisp immediate verbal feedback like 'Correct.' in the thick of a session; on a miss, name the exact words he missed or swapped and quote the right phrase.",
  "Add helpful coaching from the recent history log_attempt returns or from list_attempts, e.g. if he missed two of the last three on a verse, say so and suggest a quick rerun.",
  "log_attempt is practice-only in v1: it never changes his schedule in the phone app. Do not invent verses; always pull text from the tools.",
].join(" ");

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// ---------- helpers ----------
function json(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store", ...extra } });
}
async function sha256Hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function ctEq(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function todayNY() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
function normRef(s: unknown) { return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, ""); }
const SECRET_KEY_RE = /(token|secret|authorization|password|api[_-]?key|signed|^url$|signedurl)/i;
function redact(v: unknown, depth = 0): unknown {
  if (depth > 6) return "[depth]";
  if (typeof v === "string") {
    if (/\/object\/sign\//.test(v) || /[?&](token|sig|signature)=/i.test(v)) return "[redacted-url]";
    return v.length > 600 ? v.slice(0, 600) + "…" : v;
  }
  if (Array.isArray(v)) return v.slice(0, 30).map((x) => redact(x, depth + 1));
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = SECRET_KEY_RE.test(k) ? "[redacted]" : redact(x, depth + 1);
    return o;
  }
  return v;
}

// ---------- auth ----------
let keyCache: { at: number; rows: { id: number; key_hash: string; user_id: string }[] } | null = null;
async function loadKeys() {
  if (keyCache && Date.now() - keyCache.at < 60_000) return keyCache.rows;
  const r = await admin.from("mcp_access_keys").select("id, key_hash, user_id").is("revoked_at", null);
  if (r.error) throw new Error("key check failed");
  keyCache = { at: Date.now(), rows: r.data || [] };
  return keyCache.rows;
}
function extractSecret(req: Request, url: URL) {
  const auth = req.headers.get("authorization") || "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return ((m && m[1]) || req.headers.get("x-mcp-secret") || url.searchParams.get("token") || "").trim();
}
async function authenticate(secret: string) {
  if (secret.length < 32) return null;
  const hash = await sha256Hex(secret);
  let hit: { id: number; user_id: string } | null = null;
  for (const k of await loadKeys()) if (ctEq(k.key_hash, hash)) hit = k; // scan all rows (no early exit)
  return hit;
}

// ---------- logging ----------
type Ctx = { userId: string; sessionId: string; client: string | null };
type LogRow = { event_type: string; tool_name?: string | null; input_params?: unknown; response_summary?: unknown; error?: string | null; latency_ms?: number | null };
async function emit(ctx: Ctx, rows: LogRow[]) {
  const out = rows.map((r) => ({
    user_id: ctx.userId, session_id: ctx.sessionId, event_type: r.event_type, tool_name: r.tool_name ?? null,
    input_params: r.input_params === undefined ? null : redact(r.input_params),
    response_summary: r.response_summary === undefined ? null : redact(r.response_summary),
    error: r.error ? String(r.error).slice(0, 1000) : null, latency_ms: r.latency_ms ?? null,
  }));
  for (const o of out) console.log(JSON.stringify({ src: "mcp", v: VERSION, client: ctx.client, ...o }));
  const w = await admin.from("mcp_logs").insert(out);
  if (w.error) console.log(JSON.stringify({ src: "mcp", event_type: "log_write_failed", error: w.error.message }));
}

function ok(data: unknown) { return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 1) }], structuredContent: data as Record<string, unknown> }; }
function fail(msg: string) { return { content: [{ type: "text" as const, text: JSON.stringify({ error: msg }) }], isError: true }; }

// Wrap a tool: time it, log tool_call + semantic events, never leak stack traces.
function tool<A>(ctx: Ctx, name: string, fn: (a: A) => Promise<{ data: unknown; summary: unknown; events?: LogRow[] }>) {
  return async (args: A) => {
    const t0 = performance.now();
    try {
      const r = await fn(args);
      const ms = Math.round(performance.now() - t0);
      await emit(ctx, [{ event_type: "tool_call", tool_name: name, input_params: args, response_summary: r.summary, latency_ms: ms }, ...(r.events || []).map((e) => ({ tool_name: name, latency_ms: ms, ...e }))]);
      return ok(r.data);
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      const msg = e instanceof Error ? e.message : String(e);
      await emit(ctx, [{ event_type: "error", tool_name: name, input_params: args, error: msg, latency_ms: ms }]);
      return fail(msg);
    }
  };
}

// ---------- data helpers ----------
function cardView(id: string, s: any) {
  return {
    card_id: id, reference: s.ref ?? null, text: s.text ?? null, translation: s.translation ?? null, phase: s.phase ?? null,
    due: s.due ?? null, blockDay: s.blockDay ?? null, blockReps: s.blockReps ?? null, reviewCount: s.reviewCount ?? null,
    consecutiveFails: s.consecutiveFails ?? 0, lastAttempt: s.lastAttempt ?? null, cardNumber: s.cardNumber ?? null,
    pendingCorrection: s.pendingCorrection ?? null,
  };
}
async function loadCards(userId: string) {
  const r = await admin.from("card_state").select("card_id, state, updated_at").eq("user_id", userId);
  if (r.error) throw new Error(r.error.message);
  return (r.data || []).filter((x: any) => x.state && !x.state._deleted);
}
function summarize(rows: { graded_correct: boolean | null }[]) {
  const total = rows.length, correct = rows.filter((r) => r.graded_correct === true).length;
  const last3 = rows.slice(0, 3).map((r) => (r.graded_correct ? "pass" : "fail"));
  let streak = 0; const first = rows[0]?.graded_correct;
  for (const r of rows) { if (!!r.graded_correct === !!first) streak++; else break; }
  return { total, correct, pass_rate: total ? Math.round((correct / total) * 1000) / 1000 : null, last3, recent_streak: total ? { kind: first ? "pass" : "fail", length: streak } : null, misses_in_last3: last3.filter((x) => x === "fail").length };
}
function coachingHint(s: ReturnType<typeof summarize>) {
  if (!s.total) return "First logged attempt on this card.";
  if (s.misses_in_last3 >= 2) return "Missed " + s.misses_in_last3 + " of the last " + s.last3.length + " — suggest a quick rerun of this verse.";
  if (s.recent_streak && s.recent_streak.kind === "pass" && s.recent_streak.length >= 3) return "On a " + s.recent_streak.length + "-pass streak — solid.";
  return null;
}

// ---------- server ----------
function buildServer(ctx: Ctx) {
  const server = new McpServer({ name: "scripture-memory", version: VERSION }, { instructions: INSTRUCTIONS });

  server.registerTool("get_user_prefs", {
    title: "Get Endless bookmark",
    description: "Read Chris's Endless-mode bookmark (endless_resume: cardId, from, at, finished) and when it was last updated. Call this first when opening a session.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, tool(ctx, "get_user_prefs", async () => {
    const r = await admin.from("user_prefs").select("endless_resume, updated_at").eq("user_id", ctx.userId).maybeSingle();
    if (r.error) throw new Error(r.error.message);
    const er: any = r.data?.endless_resume ?? null;
    let reference: string | null = null;
    if (er?.cardId) {
      const c = await admin.from("card_state").select("state->>ref").eq("user_id", ctx.userId).eq("card_id", er.cardId).maybeSingle();
      reference = (c.data as any)?.ref ?? null;
    }
    const data = { endless_resume: er, endless_resume_reference: reference, updated_at: r.data?.updated_at ?? null };
    return { data, summary: { has_bookmark: !!er, cardId: er?.cardId ?? null, reference }, events: [{ event_type: "endless_resume_read", response_summary: { cardId: er?.cardId ?? null, reference, finished: er?.finished ?? null } }] };
  }));

  server.registerTool("get_due_verses", {
    title: "Get today's due verses",
    description: "Return Chris's due cards in spaced-repetition order (pending corrections first, then block cards, then review cards by due date). as_of_date is YYYY-MM-DD and defaults to today in America/New_York. Optional phase filter: block | review.",
    inputSchema: z.object({
      as_of_date: z.string().regex(DATE_RE).optional().describe("YYYY-MM-DD; default today (America/New_York)"),
      phase: z.enum(["block", "review"]).optional(),
      limit: z.number().int().min(1).max(200).optional().describe("max cards returned (default 50)"),
    }),
    annotations: { readOnlyHint: true },
  }, tool(ctx, "get_due_verses", async (a: { as_of_date?: string; phase?: "block" | "review"; limit?: number }) => {
    const day = a.as_of_date || todayNY();
    const rows = await loadCards(ctx.userId);
    const due: any[] = [];
    for (const r of rows) {
      const s: any = r.state;
      if (a.phase && s.phase !== a.phase) continue;
      const pc = s.pendingCorrection && s.pendingCorrection.done < s.pendingCorrection.needed;
      let reason: string | null = null;
      if (pc) reason = "pending_correction";
      else if (s.phase === "block") { const tgt = BLOCK_TARGETS[Math.max(0, (s.blockDay || 1) - 1)]; if ((s.blockReps || 0) < tgt || (s.due && s.due <= day)) reason = "block"; }
      else if (s.due && s.due <= day) reason = "review_due";
      if (reason) due.push({ ...cardView(r.card_id, s), due_reason: reason });
    }
    const rank = (x: any) => (x.due_reason === "pending_correction" ? 0 : x.due_reason === "block" ? 1 : 2);
    due.sort((x, y) => rank(x) - rank(y) || String(x.due).localeCompare(String(y.due)) || (Number(x.cardNumber) || 1e9) - (Number(y.cardNumber) || 1e9));
    const lim = a.limit || 50;
    const data = { as_of_date: day, total_due: due.length, returned: Math.min(lim, due.length), cards: due.slice(0, lim) };
    const first = due.slice(0, 5).map((c) => c.reference);
    return { data, summary: { as_of_date: day, total_due: due.length, first_refs: first }, events: [{ event_type: "due_verses_surfaced", response_summary: { as_of_date: day, count: due.length, first_refs: first } }] };
  }));

  server.registerTool("get_verse", {
    title: "Look up a verse",
    description: "Find a verse by card_id (e.g. lib-psalm-49-5), reference (e.g. 'Psalm 49:5'), or query (substring of reference or text). Returns text, reference, translation, notes, and Chris's current card_state if present. Includes his custom verses.",
    inputSchema: z.object({ card_id: z.string().optional(), reference: z.string().optional(), query: z.string().optional(), limit: z.number().int().min(1).max(25).optional() }),
    annotations: { readOnlyHint: true },
  }, tool(ctx, "get_verse", async (a: { card_id?: string; reference?: string; query?: string; limit?: number }) => {
    if (!a.card_id && !a.reference && !a.query) throw new Error("send card_id, reference or query");
    const [vr, cards] = await Promise.all([admin.from("verses").select("id, card_number, reference, text, translation, notes, memorized"), loadCards(ctx.userId)]);
    if (vr.error) throw new Error(vr.error.message);
    const byId = new Map<string, any>();
    for (const v of vr.data || []) byId.set(v.id, { card_id: v.id, card_number: v.card_number, reference: v.reference, text: v.text, translation: v.translation, notes: v.notes, memorized: v.memorized, source: "library", card_state: null });
    for (const c of cards) {
      const s: any = c.state, e = byId.get(c.card_id);
      if (e) e.card_state = cardView(c.card_id, s);
      else byId.set(c.card_id, { card_id: c.card_id, card_number: s.cardNumber ?? null, reference: s.ref, text: s.text, translation: s.translation ?? null, notes: s.notes ?? null, memorized: s.memorized ?? null, source: "custom", card_state: cardView(c.card_id, s) });
    }
    const all = [...byId.values()];
    let hits: any[];
    if (a.card_id) hits = all.filter((x) => x.card_id === a.card_id);
    else if (a.reference) { const n = normRef(a.reference); hits = all.filter((x) => normRef(x.reference) === n); if (!hits.length) hits = all.filter((x) => normRef(x.reference).includes(n)); }
    else { const q = String(a.query).toLowerCase(); hits = all.filter((x) => String(x.reference).toLowerCase().includes(q) || String(x.text).toLowerCase().includes(q)); }
    const lim = a.limit || 10;
    return { data: { matches: hits.length, verses: hits.slice(0, lim) }, summary: { matches: hits.length, refs: hits.slice(0, 5).map((x) => x.reference) } };
  }));

  server.registerTool("list_attempts", {
    title: "List recent attempts",
    description: "Recent recitation attempts (newest first) with recognized text, pass/fail, mode and timestamp, plus a summary (total, correct, pass_rate, last3, recent_streak). Filter by verse_id/card_id, mode (block|review|correction|endless|practice), since (ISO date).",
    inputSchema: z.object({ verse_id: z.string().optional(), card_id: z.string().optional(), mode: z.string().optional(), since: z.string().optional(), limit: z.number().int().min(1).max(100).optional() }),
    annotations: { readOnlyHint: true },
  }, tool(ctx, "list_attempts", async (a: { verse_id?: string; card_id?: string; mode?: string; since?: string; limit?: number }) => {
    let q = admin.from("attempts").select("id, verse_id, mode, recognized_text, graded_correct, created_at, audio_clip_url, details->>ref, details->>detail").eq("user_id", ctx.userId);
    const vid = a.verse_id || a.card_id;
    if (vid && !/^[A-Za-z0-9._-]{1,120}$/.test(vid)) throw new Error("bad verse_id");
    if (vid) q = q.or("verse_id.eq." + vid + ",details->>cardId.eq." + vid);
    if (a.mode) q = q.eq("mode", a.mode);
    if (a.since) q = q.gte("created_at", a.since);
    const r = await q.order("created_at", { ascending: false }).limit(a.limit || 20);
    if (r.error) throw new Error(r.error.message);
    const attempts = (r.data || []).map((x: any) => ({ id: x.id, verse_id: x.verse_id, reference: x.ref, mode: x.mode, graded_correct: x.graded_correct, recognized_text: x.recognized_text, detail: x.detail, created_at: x.created_at, has_clip: !!x.audio_clip_url }));
    const summary = summarize(attempts);
    return { data: { summary, attempts }, summary: { returned: attempts.length, ...summary } };
  }));

  server.registerTool("get_clip_url", {
    title: "Get attempt audio URL",
    description: "Mint a short-lived signed URL for the audio clip of one of Chris's attempts (by attempt_id) or a storage path in the attempt-audio bucket. expires_in seconds 60..3600 (default 600).",
    inputSchema: z.object({ attempt_id: z.string().optional(), path: z.string().optional(), expires_in: z.number().int().min(60).max(3600).optional() }),
    annotations: { readOnlyHint: true },
  }, tool(ctx, "get_clip_url", async (a: { attempt_id?: string; path?: string; expires_in?: number }) => {
    let path: string | null = null, attempt: any = null;
    if (a.attempt_id) {
      if (!UUID_RE.test(a.attempt_id)) throw new Error("bad attempt_id");
      const r = await admin.from("attempts").select("id, created_at, mode, graded_correct, audio_clip_url, details->>ref").eq("id", a.attempt_id).eq("user_id", ctx.userId).maybeSingle();
      if (r.error) throw new Error(r.error.message);
      if (!r.data) throw new Error("no such attempt");
      attempt = { id: r.data.id, created_at: r.data.created_at, ref: (r.data as any).ref, mode: r.data.mode, graded_correct: r.data.graded_correct };
      path = r.data.audio_clip_url;
      if (!path) throw new Error("this attempt has no clip");
    } else if (a.path) path = a.path;
    else throw new Error("send attempt_id or path");
    if (!PATH_RE.test(path!) || !path!.startsWith(ctx.userId + "/")) throw new Error("bad path");
    const exp = a.expires_in || 600;
    const s = await admin.storage.from(BUCKET).createSignedUrl(path!, exp);
    if (s.error || !s.data) throw new Error(s.error ? s.error.message : "could not sign");
    return { data: { url: s.data.signedUrl, path, expires_in: exp, attempt }, summary: { path, expires_in: exp, url: "[redacted]" } };
  }));

  server.registerTool("upsert_custom_verse", {
    title: "Add / edit / delete a custom verse",
    description: "Create or update one of Chris's custom verse cards (card_state, same shape the app's scheduler makeCard uses, so it merges on his next phone sync), or delete it with delete=true (writes the app's {_deleted:true} tombstone). Library cards (lib-*) cannot be edited or deleted here.",
    inputSchema: z.object({ card_id: z.string().optional(), reference: z.string().optional(), text: z.string().optional(), translation: z.string().optional(), notes: z.string().optional(), delete: z.boolean().optional() }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, tool(ctx, "upsert_custom_verse", async (a: { card_id?: string; reference?: string; text?: string; translation?: string; notes?: string; delete?: boolean }) => {
    if (a.card_id && a.card_id.startsWith("lib-")) throw new Error("library cards are read-only here");
    const now = new Date().toISOString();
    if (a.delete) {
      if (!a.card_id) throw new Error("card_id required to delete");
      const ex = await admin.from("card_state").select("card_id").eq("user_id", ctx.userId).eq("card_id", a.card_id).maybeSingle();
      if (!ex.data) throw new Error("no such card");
      const w = await admin.from("card_state").update({ state: { _deleted: true }, updated_at: now }).eq("user_id", ctx.userId).eq("card_id", a.card_id);
      if (w.error) throw new Error(w.error.message);
      return { data: { card_id: a.card_id, deleted: true, updated_at: now }, summary: { card_id: a.card_id, deleted: true } };
    }
    const id = a.card_id || ("custom-" + Date.now().toString(36));
    const ex = await admin.from("card_state").select("state").eq("user_id", ctx.userId).eq("card_id", id).maybeSingle();
    const prev: any = ex.data?.state && !(ex.data.state as any)._deleted ? ex.data.state : null;
    const day = todayNY();
    if (!prev && (!a.reference || !a.text)) throw new Error("reference and text are required for a new card");
    const base = prev || { id, ref: a.reference, text: a.text, translation: a.translation || "ESV", phase: "block", blockDay: 1, blockReps: 0, blockDate: day, reviewStart: null, due: day, consecutiveFails: 0, reviewCount: 0, relearns: 0, lastAttempt: null, created: day, pendingCorrection: null };
    const state = { ...base, id, ...(a.reference ? { ref: a.reference } : {}), ...(a.text ? { text: a.text } : {}), ...(a.translation ? { translation: a.translation } : {}), ...(a.notes !== undefined ? { notes: a.notes } : {}) };
    const w = await admin.from("card_state").upsert({ user_id: ctx.userId, card_id: id, state, updated_at: now }, { onConflict: "user_id,card_id" });
    if (w.error) throw new Error(w.error.message);
    return { data: { card_id: id, created: !prev, state }, summary: { card_id: id, created: !prev, reference: state.ref } };
  }));

  server.registerTool("log_attempt", {
    title: "Log a recitation attempt",
    description: "Log one recitation of a card (practice mode in v1: never changes his schedule). Pass verse_id (card_id), recognized_text (what he said), graded_correct (true only if every word matched), optional details (e.g. {missed:[], extra:[], swapped:[[heard,target]]}) and verbal_feedback (the short spoken feedback you gave him). Returns the saved attempt plus the last-3 history for coaching.",
    inputSchema: z.object({
      verse_id: z.string(), recognized_text: z.string(), graded_correct: z.boolean(),
      details: z.record(z.string(), z.any()).optional(), verbal_feedback: z.string().max(1000).optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, tool(ctx, "log_attempt", async (a: { verse_id: string; recognized_text: string; graded_correct: boolean; details?: Record<string, unknown>; verbal_feedback?: string }) => {
    const c = await admin.from("card_state").select("state").eq("user_id", ctx.userId).eq("card_id", a.verse_id).maybeSingle();
    const s: any = c.data?.state;
    if (!s || s._deleted) throw new Error("unknown verse_id (use the card_id from get_due_verses / get_verse)");
    const ts = new Date();
    const details = { ...(a.details || {}), cardId: a.verse_id, ref: s.ref, refText: s.text, translation: s.translation ?? null, kind: "practice", source: "mcp", client: ctx.client, session: ctx.sessionId, ts: ts.toISOString(), tsMs: ts.getTime(), verbal_feedback: a.verbal_feedback ?? null, final: { pass: a.graded_correct } };
    if (!/^[A-Za-z0-9._-]{1,120}$/.test(a.verse_id)) throw new Error("bad verse_id");
    const ins = await admin.from("attempts").insert({ user_id: ctx.userId, verse_id: a.verse_id.startsWith("lib-") ? a.verse_id : null, mode: "practice", recognized_text: a.recognized_text, graded_correct: a.graded_correct, details }).select("id, verse_id, mode, graded_correct, created_at").single();
    if (ins.error) throw new Error(ins.error.message);
    const h = await admin.from("attempts").select("graded_correct, mode, created_at").eq("user_id", ctx.userId).or("verse_id.eq." + a.verse_id + ",details->>cardId.eq." + a.verse_id).order("created_at", { ascending: false }).limit(10);
    const hist = h.data || [];
    const sm = summarize(hist);
    const hint = coachingHint(sm);
    const data = { attempt: { ...ins.data, reference: s.ref }, recent: { last3: sm.last3, misses_in_last3: sm.misses_in_last3, recent_streak: sm.recent_streak, last10_pass_rate: sm.pass_rate }, coaching_hint: hint };
    const events: LogRow[] = [{ event_type: "attempt_submitted", input_params: { verse_id: a.verse_id }, response_summary: { attempt_id: ins.data.id, verse_id: a.verse_id, reference: s.ref, graded_correct: a.graded_correct, last3: sm.last3, coaching_hint: hint } }];
    if (a.verbal_feedback) events.push({ event_type: "verbal_feedback_generated", input_params: { verse_id: a.verse_id }, response_summary: { attempt_id: ins.data.id, graded_correct: a.graded_correct, verbal_feedback: a.verbal_feedback } });
    return { data, summary: { attempt_id: ins.data.id, reference: s.ref, graded_correct: a.graded_correct, last3: sm.last3 }, events };
  }));

  server.registerTool("set_user_prefs", {
    title: "Set Endless bookmark",
    description: "Update Chris's Endless-mode bookmark. endless_resume = { cardId, from?, finished? } (at defaults to now). The phone app adopts the newest bookmark on its next sync.",
    inputSchema: z.object({ endless_resume: z.object({ cardId: z.string(), from: z.string().optional(), finished: z.boolean().optional(), at: z.number().optional() }) }),
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, tool(ctx, "set_user_prefs", async (a: { endless_resume: { cardId: string; from?: string; finished?: boolean; at?: number } }) => {
    const at = a.endless_resume.at || Date.now();
    const er = { at, from: a.endless_resume.from ?? a.endless_resume.cardId, cardId: a.endless_resume.cardId, finished: !!a.endless_resume.finished };
    const w = await admin.from("user_prefs").upsert({ user_id: ctx.userId, endless_resume: er, updated_at: new Date(at).toISOString() }, { onConflict: "user_id" }).select("endless_resume, updated_at").single();
    if (w.error) throw new Error(w.error.message);
    return { data: w.data, summary: { cardId: er.cardId } };
  }));

  server.registerTool("get_mcp_logs", {
    title: "Get MCP session logs",
    description: "Recent structured log rows from this MCP server (newest first): session starts, tool calls, due verses surfaced, attempts, verbal feedback, errors. Optional limit (default 25, max 200), session_id, event_type.",
    inputSchema: z.object({ limit: z.number().int().min(1).max(200).optional(), session_id: z.string().optional(), event_type: z.string().optional() }),
    annotations: { readOnlyHint: true },
  }, tool(ctx, "get_mcp_logs", async (a: { limit?: number; session_id?: string; event_type?: string }) => {
    let q = admin.from("mcp_logs").select("created_at, session_id, event_type, tool_name, input_params, response_summary, error, latency_ms").eq("user_id", ctx.userId);
    if (a.session_id) q = q.eq("session_id", a.session_id);
    if (a.event_type) q = q.eq("event_type", a.event_type);
    const r = await q.order("created_at", { ascending: false }).limit(a.limit || 25);
    if (r.error) throw new Error(r.error.message);
    return { data: { returned: (r.data || []).length, logs: r.data }, summary: { returned: (r.data || []).length } };
  }));

  return server;
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method === "GET" && !req.headers.get("accept")?.includes("text/event-stream")) {
    return json({ name: "scripture-memory-mcp", version: VERSION, transport: "streamable-http", note: "POST JSON-RPC here" });
  }
  if (req.method !== "POST") return json({ error: "method not allowed (stateless server: POST only)" }, 405, { Allow: "POST, OPTIONS" });

  let key: { id: number; user_id: string } | null = null;
  try { key = await authenticate(extractSecret(req, url)); } catch { return json({ error: "key check failed" }, 500); }
  if (!key) {
    console.log(JSON.stringify({ src: "mcp", event_type: "unauthorized", ua: req.headers.get("user-agent") }));
    return json({ jsonrpc: "2.0", error: { code: -32001, message: "unauthorized" }, id: null }, 401);
  }

  const raw = await req.text();
  let msgs: any[] = [];
  try { const p = JSON.parse(raw); msgs = Array.isArray(p) ? p : [p]; } catch { /* the transport will reply with a parse error */ }
  const init = msgs.find((m) => m && m.method === "initialize");
  let sessionId = req.headers.get("mcp-session-id") || "";
  let newSession = false;
  if (!sessionId && init) { sessionId = crypto.randomUUID(); newSession = true; }
  if (!sessionId) sessionId = "nosession-" + todayNY();
  const clientInfo = init?.params?.clientInfo ?? null;
  const ctx: Ctx = { userId: key.user_id, sessionId, client: clientInfo ? [clientInfo.name, clientInfo.version].filter(Boolean).join("/") : (req.headers.get("user-agent") || "").slice(0, 80) || null };

  if (init) {
    await emit(ctx, [{ event_type: "session_start", input_params: { clientInfo, protocolVersion: init.params?.protocolVersion ?? null, capabilities: init.params?.capabilities ?? null }, response_summary: { server: "scripture-memory", version: VERSION, user_agent: (req.headers.get("user-agent") || "").slice(0, 160) } }]);
  }

  // Rebuild the request without the token in the URL and hand it to the stateless Streamable HTTP transport.
  const headers = new Headers(req.headers);
  if (!headers.get("accept")) headers.set("accept", "application/json, text/event-stream");
  const inner = new Request(url.origin + url.pathname, { method: "POST", headers, body: raw });
  let res: Response;
  try {
    const handler = createMcpHandler(() => buildServer(ctx));
    res = await handler.fetch(inner);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await emit(ctx, [{ event_type: "error", error: "transport: " + msg }]);
    return json({ jsonrpc: "2.0", error: { code: -32603, message: "internal error" }, id: null }, 500);
  }
  const out = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) out.set(k, v);
  if (newSession && !out.get("mcp-session-id")) out.set("mcp-session-id", sessionId);
  return new Response(res.body, { status: res.status, headers: out });
});
