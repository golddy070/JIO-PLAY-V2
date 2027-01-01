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
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return reply({ success: false, error: "Login required." }, 401);
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth, error: authErr } = await db.auth.getUser(token);
  if (authErr || !auth.user) return reply({ success: false, error: "Your login session is invalid. Please sign in again." }, 401);
  const actor = auth.user, isAdmin = String(actor.email || "").toLowerCase() === ADMIN_EMAIL;
  const username = usernameOf(actor);
  if (!isAdmin && (!/^[a-z0-9]{3,20}$/.test(username) || !String(actor.email || "").toLowerCase().endsWith("@users.jio-play-v2.invalid") || String(actor.app_metadata?.jio_role || "") !== "user")) {
    return reply({ success: false, error: "This account is not authorized for Store Management." }, 403);
  }
  let body: any;
  try { body = await req.json(); } catch { return reply({ success: false, error: "Invalid request." }, 400); }
  const action = String(body?.action || "");
  const { data: membership, error: memberErr } = isAdmin ? { data: null, error: null } : await db.from("jio_store_members").select("store_id,store_role").eq("user_id", actor.id).maybeSingle();
  if (memberErr) return reply({ success: false, error: "Could not verify store membership." }, 503);
  const isManager = !!membership && ["owner","manager"].includes(membership.store_role);
  const requireAdmin = () => isAdmin ? null : "Only Super Admin can perform this action.";
  const requireManager = () => isAdmin || isManager ? null : "Only a Store Owner or Manager can perform this action.";
  const cleanName = (v: unknown) => String(v || "").trim().replace(/\s+/g, " ");
  const validUser = (v: unknown) => /^[a-z0-9]{3,20}$/.test(String(v || "").trim().toLowerCase());

  if (action === "list") {
    if (!isAdmin && !membership) return reply({ success: true, stores: [], members: [] });
    if (isAdmin) {
      const [stores, members] = await Promise.all([
        db.from("jio_stores").select("*").order("name"),
        db.from("jio_store_members").select("user_id,store_id,store_role,assigned_at")
      ]);
      if (stores.error || members.error) return reply({ success: false, error: "Could not load stores." }, 503);
      const details = await Promise.all((members.data || []).map(async (m: any) => {
        const { data } = await db.auth.admin.getUserById(m.user_id);
        return { ...m, username: usernameOf(data?.user) };
      }));
      return reply({ success: true, stores: stores.data || [], members: details });
    }
    const { data: store, error } = await db.from("jio_stores").select("*").eq("id", membership.store_id).maybeSingle();
    if (error) return reply({ success: false, error: "Could not load your store." }, 503);
    const { data: rows, error: rowsErr } = await db.from("jio_store_members").select("user_id,store_id,store_role,assigned_at").eq("store_id", membership.store_id);
    if (rowsErr) return reply({ success: false, error: "Could not load store employees." }, 503);
    const details = await Promise.all((rows || []).map(async (m: any) => {
      const { data } = await db.auth.admin.getUserById(m.user_id);
      return { ...m, username: usernameOf(data?.user) };
    }));
    return reply({ success: true, stores: store ? [store] : [], members: details, myRole: membership.store_role });
  }

  if (action === "create_store" || action === "rename_store") {
    const denied = requireAdmin(); if (denied) return reply({ success: false, error: denied }, 403);
    const name = cleanName(body.name);
    if (name.length < 2 || name.length > 80) return reply({ success: false, error: "Store name must be 2–80 characters." }, 400);
    if (action === "create_store") {
      const { data, error } = await db.from("jio_stores").insert({ name, created_by: actor.id }).select("*").single();
      if (error) return reply({ success: false, error: "Could not create store. Check whether the name or database migration is valid." }, 503);
      return reply({ success: true, store: data });
    }
    const storeId = String(body.store_id || "");
    const { data, error } = await db.from("jio_stores").update({ name, updated_at: new Date().toISOString() }).eq("id", storeId).select("*").single();
    if (error || !data) return reply({ success: false, error: "Could not update store." }, 503);
    return reply({ success: true, store: data });
  }

  if (action === "create_employee") {
    const denied = requireManager(); if (denied) return reply({ success: false, error: denied }, 403);
    const storeId = isAdmin ? String(body.store_id || "") : String(membership.store_id);
    if (!storeId) return reply({ success: false, error: "Choose a store first." }, 400);
    if (!isAdmin && body.store_id && String(body.store_id) !== storeId) return reply({ success: false, error: "Managers can create employees only in their own store." }, 403);
    const uid = String(body.username || "").trim().toLowerCase(), password = String(body.password || "");
    if (!validUser(uid)) return reply({ success: false, error: "User ID must be 3–20 letters or numbers." }, 400);
    if (password.length < 8) return reply({ success: false, error: "Password must contain at least 8 characters." }, 400);
    const { data: store } = await db.from("jio_stores").select("id").eq("id", storeId).maybeSingle();
    if (!store) return reply({ success: false, error: "Selected store was not found." }, 404);
    const { data: created, error: createErr } = await db.auth.admin.createUser({
      email: uid + "@users.jio-play-v2.invalid", password, email_confirm: true,
      user_metadata: { jio_username: uid },
      app_metadata: { jio_role: "user", jio_username: uid, jio_status: "active" }
    });
    if (createErr || !created.user) return reply({ success: false, error: /already|registered|exists/i.test(createErr?.message || "") ? "This User ID already exists." : (createErr?.message || "Could not create employee account."), }, 409);
    const { error: assignErr } = await db.from("jio_store_members").insert({ user_id: created.user.id, store_id: storeId, store_role: "employee", assigned_by: actor.id });
    if (assignErr) {
      await db.auth.admin.deleteUser(created.user.id);
      return reply({ success: false, error: "Employee account could not be assigned to the store; the incomplete account was rolled back." }, 503);
    }
    return reply({ success: true, employee: { id: created.user.id, username: uid, store_id: storeId, store_role: "employee" } });
  }

  if (action === "assign" || action === "transfer" || action === "remove") {
    const denied = requireAdmin(); if (denied) return reply({ success: false, error: denied }, 403);
    const uid = String(body.username || "").trim().toLowerCase();
    if (!validUser(uid)) return reply({ success: false, error: "Enter a valid employee User ID." }, 400);
    const { data: page } = await db.from("jio_play_state").select("data").eq("id", "main").maybeSingle();
    const listed = Array.isArray(page?.data?.meta?.users) ? page.data.meta.users : [];
    const userProfile = listed.find((u: any) => String(u?.id || "").trim().toLowerCase() === uid && String(u?.role || "user") !== "admin");
    if (!userProfile) return reply({ success: false, error: "User ID was not found in JIO PLAY." }, 404);
    let target: any = null;
    for (let pageNo = 1; pageNo <= 100; pageNo++) {
      const { data: authList, error: listErr } = await db.auth.admin.listUsers({ page: pageNo, perPage: 1000 });
      if (listErr) return reply({ success: false, error: "Could not search secure employee logins." }, 503);
      const pageUsers = authList?.users || [];
      target = pageUsers.find((u: any) => usernameOf(u) === uid) || null;
      if (target || pageUsers.length < 1000) break;
    }
    if (!target) return reply({ success: false, error: "Secure employee login was not found." }, 404);
    if (action === "remove") {
      const { error } = await db.from("jio_store_members").delete().eq("user_id", target.id);
      if (error) return reply({ success: false, error: "Could not remove store assignment." }, 503);
      return reply({ success: true });
    }
    const storeId = String(body.store_id || "");
    const storeRole = String(body.store_role || "employee");
    if (!storeId || !["owner","manager","employee"].includes(storeRole)) return reply({ success: false, error: "Choose a valid store and role." }, 400);
    const { data: store } = await db.from("jio_stores").select("id").eq("id", storeId).maybeSingle();
    if (!store) return reply({ success: false, error: "Selected store was not found." }, 404);
    const { error } = await db.from("jio_store_members").upsert({ user_id: target.id, store_id: storeId, store_role: storeRole, assigned_by: actor.id, assigned_at: new Date().toISOString() }, { onConflict: "user_id" });
    if (error) return reply({ success: false, error: "Could not assign or transfer employee." }, 503);
    return reply({ success: true, username: uid, store_id: storeId, store_role: storeRole });
  }

  return reply({ success: false, error: "Unknown Store Management action." }, 400);
});
