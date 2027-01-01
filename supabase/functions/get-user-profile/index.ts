import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function reply(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}


const LIVE_RESULT_URL = "https://mazmpqbenduljkklkstm.supabase.co";
const LIVE_RESULT_PUBLISHABLE_KEY = "sb_publishable_G4erXVdOECXxkCI6JpJvyQ_WSAq7aTX";

function isValidMarketDaysMap(value: unknown): value is Record<string, number> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>).length > 0 &&
    Object.entries(value as Record<string, unknown>).every(([name, days]) =>
      !!name.trim() && [5, 6, 7].includes(Number(days))
    );
}

async function fetchLiveResultMarketDays(): Promise<Record<string, number> | null> {
  try {
    const live = createClient(LIVE_RESULT_URL, LIVE_RESULT_PUBLISHABLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await live.from("live_result_data").select("data").eq("id", 1).maybeSingle();
    if (error) throw error;
    const markets = data?.data?.markets;
    if (!Array.isArray(markets)) return null;
    const days: Record<string, number> = {};
    for (const market of markets) {
      const name = String(market?.name || "").trim().toUpperCase();
      const count = Number(market?.daysPerWeek);
      if (!name || ![5, 6, 7].includes(count)) return null;
      days[name] = count;
    }
    return isValidMarketDaysMap(days) ? days : null;
  } catch (error) {
    console.warn("LIVE RESULT calendar fallback unavailable", error);
    return null;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ success: false, error: "Method not allowed." }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return reply({ success: false, error: "Server authentication is not configured." }, 500);
  }

  const authorization = req.headers.get("Authorization") || "";
  const token = authorization.replace(/^Bearer\s+/i, "");
  if (!token) return reply({ success: false, error: "Login required." }, 401);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await admin.auth.getUser(token);
  if (authError || !authData.user) return reply({ success: false, error: "Your login session is invalid. Please sign in again." }, 401);

  const authUser = authData.user;
  const email = String(authUser.email || "").toLowerCase();
  const username = String(
    authUser.app_metadata?.jio_username ||
    authUser.user_metadata?.jio_username ||
    (email.endsWith("@users.jio-play-v2.invalid") ? email.slice(0, -"@users.jio-play-v2.invalid".length) : "")
  ).trim().toLowerCase();

  if (!/^[a-z0-9]{3,20}$/.test(username) || email !== username + "@users.jio-play-v2.invalid") {
    return reply({ success: false, error: "This authentication account is not a valid JIO PLAY user." }, 403);
  }

  const { data, error } = await admin
    .from("jio_play_state")
    .select("data")
    .eq("id", "main")
    .maybeSingle();

  if (error) {
    console.error("get-user-profile database lookup failed", {
      code: error.code || null,
      message: error.message || null,
      details: error.details || null,
      hint: error.hint || null,
    });
    const diagnostic = [error.code, error.message].filter(Boolean).join(": ");
    return reply({
      success: false,
      error: "Database lookup failed" + (diagnostic ? ": " + diagnostic : "."),
    }, 503);
  }

  const cloudData = data?.data;
  const meta = cloudData && (cloudData.meta || cloudData);
  const list = Array.isArray(meta?.users) ? meta.users : [];
  const found = list.find((u: Record<string, unknown>) =>
    String(u.id || "").trim().toLowerCase() === username &&
    String(u.role || "user").toLowerCase() !== "admin"
  );

  // Older accounts may exist in Supabase Auth but not yet in the shared
  // jio_play_state user list. Their app_metadata is written only by the
  // trusted admin-create-user function, so it is a safe migration fallback.
  const trustedMeta = authUser.app_metadata || {};
  const trustedRole = String(trustedMeta.jio_role || "").toLowerCase();
  const profile = found || (
    trustedRole === "user" && String(trustedMeta.jio_username || "").toLowerCase() === username
      ? { id: username, role: "user", status: trustedMeta.jio_status || "active", multipliers: {} }
      : null
  );

  if (!profile) return reply({ success: false, error: "This User ID is not active in JIO PLAY. Contact Admin." }, 404);

  const status = String(profile.status || "active").toLowerCase();
  if (status === "blocked") return reply({ success: false, error: "Your account is BLOCKED by Admin." }, 403);

  // New and migrated users must receive the authoritative calendar even if
  // the JIO PLAY state row predates the calendar-sync field. Keep the saved
  // JIO PLAY copy as first choice; use LIVE RESULT only as a recovery source.
  let marketWorkingDays = isValidMarketDaysMap(meta?.marketWorkingDays) ? meta.marketWorkingDays : null;
  const profileHeads = Array.isArray(meta?.heads) ? meta.heads : [];
  const calendarCoversHeads = (value: Record<string, number> | null) =>
    !!value && profileHeads.every((name: unknown) =>
      Object.prototype.hasOwnProperty.call(value, String(name || "").trim().toUpperCase())
    );
  if (!calendarCoversHeads(marketWorkingDays)) {
    const recoveredCalendar = await fetchLiveResultMarketDays();
    if (calendarCoversHeads(recoveredCalendar)) marketWorkingDays = recoveredCalendar;
  }

  const publicState = {
    heads: profileHeads,
    savedResults: meta?.savedResults && typeof meta.savedResults === "object" ? meta.savedResults : {},
    resultSlides: Array.isArray(meta?.resultSlides) ? meta.resultSlides : [],
    adminAnnouncement: meta?.adminAnnouncement && typeof meta.adminAnnouncement === "object" ? meta.adminAnnouncement : {},
    slideSpeed: Number(meta?.slideSpeed) || 5,
    headerLinkUrl: typeof meta?.headerLinkUrl === "string" ? meta.headerLinkUrl : "",
    marketConfig: meta?.marketConfig && typeof meta.marketConfig === "object" ? meta.marketConfig : {},
    marketWorkingDays: marketWorkingDays || {},
    slipCounter: Number(meta?.slipCounter) || 101,
    updatedAt: Number(meta?.updatedAt) || 0,
  };

  const { data: storeMembership, error: storeMembershipError } = await admin
    .from("jio_store_members")
    .select("store_id,store_role")
    .eq("user_id", authUser.id)
    .maybeSingle();
  if (storeMembershipError) {
    console.error("get-user-profile store membership lookup failed", storeMembershipError);
    return reply({ success: false, error: "Could not verify your store access." }, 503);
  }
  let storeContext: Record<string, unknown> | null = null;
  if (storeMembership) {
    const { data: storeRow, error: storeError } = await admin.from("jio_stores")
      .select("id,name").eq("id", storeMembership.store_id).maybeSingle();
    if (storeError) return reply({ success: false, error: "Could not load your assigned store." }, 503);
    if (storeRow) storeContext = { id: storeRow.id, name: storeRow.name, role: storeMembership.store_role };
  }

  return reply({
    success: true,
    user: {
      id: username,
      role: "user",
      status: status === "paused" ? "paused" : "active",
      multipliers: profile.multipliers && typeof profile.multipliers === "object" ? profile.multipliers : {},
      store: storeContext,
    },
    state: publicState,
  });
});
