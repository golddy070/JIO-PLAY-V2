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
    return Object.keys(days).length ? days : null;
  } catch (error) {
    console.warn("LIVE RESULT calendar fallback unavailable during slip validation", error);
    return null;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ success: false, error: "Method not allowed." }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const adminEmail = (Deno.env.get("JIO_ADMIN_EMAIL") || "golddy070@gmail.com").toLowerCase();
  if (!supabaseUrl || !serviceRoleKey) return reply({ success: false, error: "Server authentication is not configured." }, 500);

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return reply({ success: false, error: "Login required." }, 401);

  const db = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await db.auth.getUser(token);
  if (authError || !authData.user) return reply({ success: false, error: "Your login session is invalid. Please sign in again." }, 401);

  const authUser = authData.user;
  const email = String(authUser.email || "").toLowerCase();
  const isAdmin = email === adminEmail;
  const username = String(
    authUser.app_metadata?.jio_username ||
    authUser.user_metadata?.jio_username ||
    (email.endsWith("@users.jio-play-v2.invalid") ? email.slice(0, -"@users.jio-play-v2.invalid".length) : "")
  ).trim().toLowerCase();

  if (!isAdmin && (!/^[a-z0-9]{3,20}$/.test(username) || email !== username + "@users.jio-play-v2.invalid" ||
      String(authUser.app_metadata?.jio_role || "").toLowerCase() !== "user")) {
    return reply({ success: false, error: "This account is not authorized to save JIO PLAY slips." }, 403);
  }

  let body: { slip?: Record<string, unknown> };
  try { body = await req.json(); } catch { return reply({ success: false, error: "Invalid request body." }, 400); }
  const slip = body?.slip;
  if (!slip || typeof slip !== "object" || Array.isArray(slip)) return reply({ success: false, error: "Slip data is missing." }, 400);
  if (JSON.stringify(slip).length > 200000) return reply({ success: false, error: "Slip data is too large." }, 413);

  // Regular-user slip validation uses the market calendar already saved in JIO PLAY.
  // LIVE RESULT is synchronized by Admin; slip generation never calls LIVE RESULT.
  if (!isAdmin) {
    const marketName = String(slip.head || "").trim().toUpperCase();
    const slipTimestamp = Number(slip.t);
    if (!marketName || !Number.isFinite(slipTimestamp) || slipTimestamp <= 0) {
      return reply({ success: false, error: "Slip market or date is invalid." }, 400);
    }

    const { data: stateRow, error: stateError } = await db
      .from("jio_play_state")
      .select("data")
      .eq("id", "main")
      .maybeSingle();
    if (stateError) {
      console.error("save-user-slip profile lookup failed", stateError);
      return reply({ success: false, error: "Could not verify your JIO PLAY account." }, 503);
    }

    const cloud = stateRow?.data;
    const meta = cloud && (cloud.meta || cloud);
    let marketWorkingDays = meta?.marketWorkingDays;
    const validSavedCalendar = !!marketWorkingDays && typeof marketWorkingDays === "object" &&
      !Array.isArray(marketWorkingDays) &&
      Object.keys(marketWorkingDays).length > 0 &&
      Object.values(marketWorkingDays).every((days: unknown) => [5, 6, 7].includes(Number(days)));
    // A newly assigned account may sign in before it has received the JIO PLAY
    // calendar snapshot. Recover the same authoritative calendar used by the
    // app, then apply the exact same market/day validation before saving.
    if (!validSavedCalendar || !Object.prototype.hasOwnProperty.call(marketWorkingDays, marketName)) {
      const recoveredCalendar = await fetchLiveResultMarketDays();
      if (recoveredCalendar) marketWorkingDays = recoveredCalendar;
    }
    if (!marketWorkingDays || typeof marketWorkingDays !== "object" || Array.isArray(marketWorkingDays)) {
      return reply({ success: false, error: "Market calendar is temporarily unavailable. Please retry after connection is restored." }, 503);
    }
    const daysPerWeek = Number(marketWorkingDays[marketName]);
    if (![5, 6, 7].includes(daysPerWeek)) {
      return reply({ success: false, error: "This market is not present in the current LIVE RESULT working-day calendar." }, 400);
    }

    // Preserve JIO PLAY's existing 1:00 AM Hisab cutoff and evaluate in IST.
    const jioHisabDate = new Date(Date.now() + 4.5 * 60 * 60 * 1000);
    const weekday = jioHisabDate.getUTCDay();
    const mondayIndex = weekday === 0 ? 6 : weekday - 1;
    if (mondayIndex >= daysPerWeek) {
      return reply({ success: false, error: marketName + " is OFF on this day. Slip was not saved." }, 400);
    }

    const profiles = Array.isArray(meta?.users) ? meta.users : [];
    const profile = profiles.find((u: Record<string, unknown>) => String(u.id || "").trim().toLowerCase() === username);
    const trustedStatus = String(authUser.app_metadata?.jio_status || "active").toLowerCase();
    const profileStatus = String(profile?.status || trustedStatus || "active").toLowerCase();
    if (!profile && String(authUser.app_metadata?.jio_role || "").toLowerCase() !== "user") {
      return reply({ success: false, error: "Your JIO PLAY profile could not be verified." }, 403);
    }
    if (profileStatus !== "active") return reply({ success: false, error: profileStatus === "paused" ? "Your account is paused. Slip generation is disabled." : "Your account is blocked." }, 403);
    if (String(slip.user || "").trim().toLowerCase() !== username) {
      return reply({ success: false, error: "Slip owner does not match the signed-in user." }, 403);
    }
  }

  const cloudKey = String(slip.cloudKey || "").trim();
  if (!/^[a-zA-Z0-9_-]{8,120}$/.test(cloudKey)) return reply({ success: false, error: "Slip identifier is invalid." }, 400);

  const { data: storeMembership, error: storeMembershipError } = await db
    .from("jio_store_members").select("store_id").eq("user_id", authUser.id).maybeSingle();
  if (storeMembershipError) {
    console.error("save-user-slip store membership lookup failed", storeMembershipError);
    return reply({ success: false, error: "Could not verify your store assignment." }, 503);
  }
  const { error: saveError } = await db.from("jio_play_slips").upsert({
    cloud_key: cloudKey,
    data: slip,
    store_id: storeMembership?.store_id || null,
    created_by: authUser.id,
  }, { onConflict: "cloud_key" });
  if (saveError) {
    console.error("save-user-slip database write failed", saveError);
    return reply({ success: false, error: "Could not save this slip to the shared database." }, 503);
  }

  return reply({ success: true, cloudKey });
});
