import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function reply(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
const ADMIN_EMAIL = (Deno.env.get("JIO_ADMIN_EMAIL") || "golddy070@gmail.com").toLowerCase();
const usernameOf = (u: any) => String(u?.app_metadata?.jio_username || u?.user_metadata?.jio_username || "").trim().toLowerCase();

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ success: false, error: "Method not allowed." }, 405);
  const url = Deno.env.get("SUPABASE_URL"), key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return reply({ success: false, error: "Server authentication is not configured." }, 500);
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\\s+/i, "");
  if (!token) return reply({ success: false, error: "Login required." }, 401);
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth, error: authErr } = await db.auth.getUser(token);
  if (authErr || !auth.user) return reply({ success: false, error: "Your login session is invalid. Please sign in again." }, 401);
  const actor = auth.user, email = String(actor.email || "").toLowerCase(), isAdmin = email === ADMIN_EMAIL;
  const username = usernameOf(actor);
  if (!isAdmin && (!/^[a-z0-9]{3,20}$/.test(username) || email !== username + "@users.jio-play-v2.invalid" || String(actor.app_metadata?.jio_role || "") !== "user")) {
    return reply({ success: false, error: "This account is not authorized to verify store slips." }, 403);
  }
  let body: any;
  try { body = await req.json(); } catch { return reply({ success: false, error: "Invalid request." }, 400); }
  const action = String(body?.action || "");
  const { data: membership, error: memberErr } = isAdmin
    ? { data: null, error: null }
    : await db.from("jio_store_members").select("store_id,store_role").eq("user_id", actor.id).maybeSingle();
  if (memberErr) return reply({ success: false, error: "Could not verify store membership." }, 503);
  const storeId = isAdmin ? String(body.store_id || "") : String(membership?.store_id || "");
  if (!storeId) return reply({ success: false, error: "This account has no assigned store." }, 403);
  if (!isAdmin && !membership) return reply({ success: false, error: "This account has no assigned store." }, 403);

  const getSlip = async (cloudKey: string) => {
    const { data, error } = await db.from("jio_play_slips").select("cloud_key,data,created_at,store_id,created_by").eq("cloud_key", cloudKey).maybeSingle();
    if (error) throw new Error("Could not check the original saved slip.");
    if (!data) return null;
    let actualStore = data.store_id ? String(data.store_id) : "";
    if (!actualStore && data.created_by) {
      const { data: ownerMembership } = await db.from("jio_store_members").select("store_id").eq("user_id", data.created_by).maybeSingle();
      actualStore = String(ownerMembership?.store_id || "");
    }
    return { row: data, actualStore };
  };
  const slipSummary = (row: any) => ({
    cloudKey: row.cloud_key,
    owner: String(row.data?.user || "Unknown"),
    market: String(row.data?.head || "Unknown"),
    createdAt: row.created_at,
    slip: row.data
  });

  if (action === "lookup") {
    const cloudKey = String(body.cloud_key || "").trim();
    if (!/^[a-zA-Z0-9_-]{8,120}$/.test(cloudKey)) return reply({ success: false, error: "Enter a valid slip ID." }, 400);
    try {
      const found = await getSlip(cloudKey);
      if (!found || found.actualStore !== storeId) return reply({ success: true, status: "not_found" });
      const { data: paid, error } = await db.from("jio_slip_payouts").select("cloud_key,paid_amount,paid_by_username,paid_at,slip_owner,market").eq("cloud_key", cloudKey).maybeSingle();
      if (error) return reply({ success: false, error: "Could not check the payout register." }, 503);
      if (paid) return reply({ success: true, status: "already_paid", slip: slipSummary(found.row), payout: paid });
      return reply({ success: true, status: "genuine", slip: slipSummary(found.row) });
    } catch (error) { return reply({ success: false, error: error instanceof Error ? error.message : "Slip verification failed." }, 503); }
  }

  if (action === "pay") {
    const cloudKey = String(body.cloud_key || "").trim();
    const amount = Number(body.paid_amount);
    if (!/^[a-zA-Z0-9_-]{8,120}$/.test(cloudKey) || !Number.isFinite(amount) || amount < 0 || amount > 100000000 || Math.round(amount * 100) !== amount * 100) {
      return reply({ success: false, error: "Slip ID or payout amount is invalid." }, 400);
    }
    try {
      const found = await getSlip(cloudKey);
      if (!found || found.actualStore !== storeId) return reply({ success: false, error: "Original slip was not found in this store." }, 404);
      const { data: existing, error: existingErr } = await db.from("jio_slip_payouts").select("cloud_key,paid_amount,paid_by_username,paid_at").eq("cloud_key", cloudKey).maybeSingle();
      if (existingErr) return reply({ success: false, error: "Could not check the payout register." }, 503);
      if (existing) return reply({ success: true, status: "already_paid", payout: existing });
      const { data: inserted, error: insertErr } = await db.from("jio_slip_payouts").insert({
        cloud_key: cloudKey, store_id: storeId, slip_owner: String(found.row.data?.user || "Unknown"),
        market: String(found.row.data?.head || "Unknown"), paid_amount: amount,
        paid_by: actor.id, paid_by_username: isAdmin ? "ADMIN" : username
      }).select("cloud_key,paid_amount,paid_by_username,paid_at").single();
      if (insertErr) {
        if (insertErr.code === "23505") {
          const { data: winner } = await db.from("jio_slip_payouts").select("cloud_key,paid_amount,paid_by_username,paid_at").eq("cloud_key", cloudKey).maybeSingle();
          return reply({ success: true, status: "already_paid", payout: winner });
        }
        return reply({ success: false, error: "Could not save payout. No payment status was changed." }, 503);
      }
      return reply({ success: true, status: "paid", payout: inserted });
    } catch (error) { return reply({ success: false, error: error instanceof Error ? error.message : "Payout failed." }, 503); }
  }

  if (action === "list") {
    const { data, error } = await db.from("jio_slip_payouts").select("cloud_key,slip_owner,market,paid_amount,paid_by_username,paid_at").eq("store_id", storeId).order("paid_at", { ascending: false }).limit(300);
    if (error) return reply({ success: false, error: "Could not load the store paid register." }, 503);
    return reply({ success: true, payouts: data || [] });
  }
  return reply({ success: false, error: "Unknown payout action." }, 400);
});
