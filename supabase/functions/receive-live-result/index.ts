import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-live-result-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function reply(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function parseResult(rawValue: unknown) {
  const raw = String(rawValue ?? "").trim().replace(/\s+/g, "");
  const parts = raw.split("-");
  if (parts.length !== 2 && parts.length !== 3) return null;

  const openPaana = parts[0];
  const middle = parts[1];
  if (!/^\d{3}$/.test(openPaana) || !/^\d{1,2}$/.test(middle)) return null;

  const openSingle = middle.charAt(0);
  const isFull = parts.length === 3;
  const fullJodi = isFull ? middle : "";
  const closePaana = isFull ? parts[2] : "";

  if (isFull && (!/^\d{2}$/.test(fullJodi) || !/^\d{3}$/.test(closePaana))) return null;

  const closeSingle = isFull
    ? String(closePaana.split("").reduce((sum, digit) => sum + Number(digit), 0) % 10)
    : "";

  return { raw, isFull, openPaana, openSingle, fullJodi, closePaana, closeSingle };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ success: false, error: "Method not allowed." }, 405);

  const expectedSecret = Deno.env.get("LIVE_RESULT_BRIDGE_SECRET");
  const suppliedSecret = req.headers.get("x-live-result-secret") || "";
  if (!expectedSecret || !suppliedSecret || suppliedSecret.length !== expectedSecret.length) {
    return reply({ success: false, error: "Unauthorized sender." }, 401);
  }
  let secretMatches = true;
  for (let i = 0; i < expectedSecret.length; i++) {
    if (expectedSecret.charCodeAt(i) !== suppliedSecret.charCodeAt(i)) secretMatches = false;
  }
  if (!secretMatches) return reply({ success: false, error: "Unauthorized sender." }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return reply({ success: false, error: "Server database credentials are not configured." }, 500);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return reply({ success: false, error: "Request body must be valid JSON." }, 400);
  }

  const marketName = String(body.market || "").trim();
  const resultDate = String(body.resultDate || "").trim();
  const parsed = parseResult(body.result);

  if (!marketName || marketName.length > 80) return reply({ success: false, error: "A valid market name is required." }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(resultDate) || Number.isNaN(Date.parse(resultDate + "T00:00:00Z"))) {
    return reply({ success: false, error: "resultDate must use YYYY-MM-DD." }, 400);
  }
  if (!parsed) return reply({ success: false, error: "Invalid result. Use 157-3 for half or 157-32-480 for full." }, 400);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: row, error: readError } = await admin
    .from("jio_play_state")
    .select("data")
    .eq("id", "main")
    .maybeSingle();

  if (readError) {
    console.error("receive-live-result read failed", readError);
    return reply({ success: false, error: "Could not read JIO PLAY cloud state." }, 503);
  }
  if (!row || !row.data || typeof row.data !== "object") {
    return reply({ success: false, error: "JIO PLAY cloud state is not initialized." }, 409);
  }

  const cloudData = row.data as Record<string, unknown>;
  const meta = (cloudData.meta && typeof cloudData.meta === "object"
    ? cloudData.meta
    : cloudData) as Record<string, unknown>;

  const heads = Array.isArray(meta.heads) ? meta.heads.map((x) => String(x).trim()) : [];
  const matchedMarket = heads.find((name) => name.toUpperCase() === marketName.toUpperCase());
  if (!matchedMarket) {
    return reply({ success: false, error: "Market is not configured in JIO PLAY.", market: marketName }, 404);
  }

  const existingResults = meta.savedResults && typeof meta.savedResults === "object"
    ? meta.savedResults as Record<string, Record<string, unknown>>
    : {};
  const dayResults = existingResults[resultDate] && typeof existingResults[resultDate] === "object"
    ? existingResults[resultDate]
    : {};

  const savedResults = {
    ...existingResults,
    [resultDate]: {
      ...dayResults,
      [matchedMarket]: {
        ...parsed,
        updatedAt: Date.now(),
        source: "LIVE RESULT",
      },
    },
  };

  const nextMeta = { ...meta, savedResults, updatedAt: Date.now() };
  const nextCloudData = cloudData.meta
    ? { ...cloudData, meta: nextMeta }
    : nextMeta;

  const { error: writeError } = await admin
    .from("jio_play_state")
    .update({ data: nextCloudData, updated_at: new Date().toISOString() })
    .eq("id", "main");

  if (writeError) {
    console.error("receive-live-result write failed", writeError);
    return reply({ success: false, error: "Could not save the result in JIO PLAY." }, 503);
  }

  return reply({
    success: true,
    received: true,
    market: matchedMarket,
    resultDate,
    result: parsed.raw,
    resultType: parsed.isFull ? "full" : "half",
  });
});
