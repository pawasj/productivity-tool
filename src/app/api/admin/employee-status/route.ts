import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient, createServiceRoleClient } from "@/lib/supabase-server";

// POST /api/admin/employee-status
//   { user_id, action: "discontinue", exit_date?: "YYYY-MM-DD", exit_reason?: string }
//   { user_id, action: "reactivate" }
//
// Discontinuing keeps every record (salary history, leaves, documents) but
// blocks sign-in at the auth layer and stops salary pre-fill after the exit
// month. It is reversible, unlike delete-user.
const BAN_FOREVER = "876000h"; // ~100 years: Supabase's way of saying "banned"

export async function POST(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const svc = createServiceRoleClient();
  const { data: me } = await svc.from("profiles").select("role").eq("id", user.id).single();
  if (me?.role !== "admin") return NextResponse.json({ error: "Admins only" }, { status: 403 });

  const { user_id, action, exit_date, exit_reason } = await req.json().catch(() => ({}));
  if (!user_id || !["discontinue", "reactivate"].includes(action)) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  if (user_id === user.id) {
    return NextResponse.json({ error: "You can't discontinue your own account" }, { status: 400 });
  }

  if (action === "discontinue") {
    const date = typeof exit_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(exit_date)
      ? exit_date : new Date().toISOString().slice(0, 10);

    // Lock the login first: a flag without a ban would still let them sign in
    const { error: banErr } = await svc.auth.admin.updateUserById(user_id, { ban_duration: BAN_FOREVER });
    if (banErr) return NextResponse.json({ error: `Couldn't block sign-in: ${banErr.message}` }, { status: 500 });

    const { data, error } = await svc.from("profiles").update({
      employment_status: "discontinued",
      exit_date: date,
      exit_reason: typeof exit_reason === "string" && exit_reason.trim() ? exit_reason.trim().slice(0, 500) : null,
    }).eq("id", user_id).select("*").single();
    if (error) {
      // Keep the two in step: don't leave someone banned but shown as active
      await svc.auth.admin.updateUserById(user_id, { ban_duration: "none" }).catch(() => {});
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true, profile: data });
  }

  // reactivate
  const { error: unbanErr } = await svc.auth.admin.updateUserById(user_id, { ban_duration: "none" });
  if (unbanErr) return NextResponse.json({ error: `Couldn't restore sign-in: ${unbanErr.message}` }, { status: 500 });
  const { data, error } = await svc.from("profiles").update({
    employment_status: "active", exit_date: null, exit_reason: null,
  }).eq("id", user_id).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, profile: data });
}
