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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ success: false, error: "Method not allowed." }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return reply({ success: false, error: "Server authentication is not configured." }, 500);

  const authorization = req.headers.get("Authorization") || "";
  const token = authorization.replace(/^Bearer\s+/i, "");
  if (!token) return reply({ success: false, error: "Login required." }, 401);

  const db = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await db.auth.getUser(token);
  if (authError || !authData.user) return reply({ success: false, error: "Your login session is invalid. Please sign in again." }, 401);

  const authUser = authData.user;
  const email = String(authUser.email || "").toLowerCase();
  const username = String(
    authUser.app_metadata?.jio_username ||
    authUser.user_metadata?.jio_username ||
    (email.endsWith("@users.jio-play-v2.invalid") ? email.slice(0, -"@users.jio-play-v2.invalid".length) : "")
  ).trim().toLowerCase();

  if (!/^[a-z0-9]{3,20}$/.test(username) || email !== username + "@users.jio-play-v2.invalid" ||
      String(authUser.app_metadata?.jio_role || "").toLowerCase() !== "user") {
    return reply({ success: false, error: "This account is not authorized to read JIO PLAY slips." }, 403);
  }

  const { data: stateRow, error: stateError } = await db.from("jio_play_state").select("data").eq("id", "main").maybeSingle();
  if (stateError) {
    console.error("get-user-slips profile lookup failed", stateError);
    return reply({ success: false, error: "Could not verify your JIO PLAY account." }, 503);
  }
  const cloud = stateRow?.data;
  const meta = cloud && (cloud.meta || cloud);
  const profiles = Array.isArray(meta?.users) ? meta.users : [];
  const profile = profiles.find((u: Record<string, unknown>) => String(u.id || "").trim().toLowerCase() === username);
  const trustedStatus = String(authUser.app_metadata?.jio_status || "active").toLowerCase();
  const status = String(profile?.status || trustedStatus || "active").toLowerCase();
  if (!profile && String(authUser.app_metadata?.jio_role || "").toLowerCase() !== "user") {
    return reply({ success: false, error: "Your JIO PLAY profile could not be verified." }, 403);
  }
  if (status !== "active") return reply({ success: false, error: status === "paused" ? "Your account is paused." : "Your account is blocked." }, 403);

  const { data: membership, error: membershipError } = await db
    .from("jio_store_members").select("store_id,store_role").eq("user_id", authUser.id).maybeSingle();
  if (membershipError) return reply({ success: false, error: "Could not verify store membership." }, 503);

  const slips: Record<string, unknown>[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    let query = db.from("jio_play_slips").select("cloud_key,data,created_at,store_id,created_by")
      .order("created_at", { ascending: false }).range(offset, offset + pageSize - 1);
    if (membership?.store_id) query = query.eq("store_id", membership.store_id);
    else query = query.eq("data->>user", username);
    const { data, error } = await query;
    if (error) {
      console.error("get-user-slips database read failed", error);
      return reply({ success: false, error: "Could not load your saved slips from the shared database." }, 503);
    }
    for (const row of data || []) {
      const slip = row.data;
      if (slip && typeof slip === "object" && !Array.isArray(slip)) {
        if (!slip.cloudKey) slip.cloudKey = row.cloud_key;
        if (row.created_by) slip.createdByUserId = row.created_by;
        if (row.store_id) slip.storeId = row.store_id;
        slips.push(slip as Record<string, unknown>);
      }
    }
    if (!data || data.length < pageSize) break;
  }

  return reply({ success: true, slips });
});
