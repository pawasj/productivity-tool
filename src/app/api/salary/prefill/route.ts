import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient, createServiceRoleClient } from "@/lib/supabase-server";
import { salaryTotals, salaryBreakdown, type SalaryAmounts } from "@/lib/salary";

// POST /api/salary/prefill  { month: "YYYY-MM" }
// Creates a salary entry for every employee whose salary structure applies to
// that month and who has no entry yet. Never touches an existing entry, so a
// figure someone edited by hand is never overwritten, and never fills future
// months.
export async function POST(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const svc = createServiceRoleClient();
  const { data: me } = await svc.from("profiles").select("role, access_levels").eq("id", user.id).single();
  const levels = Array.isArray(me?.access_levels) ? me!.access_levels as string[] : [];
  if (me?.role !== "admin" && !levels.includes("salary")) {
    return NextResponse.json({ error: "No access to Salary & Payouts" }, { status: 403 });
  }

  const { month } = await req.json().catch(() => ({}));
  if (typeof month !== "string" || !/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json({ error: "month must be YYYY-MM" }, { status: 400 });
  }
  const current = new Date().toISOString().slice(0, 7);
  if (month > current) return NextResponse.json({ created: 0, skipped: "future month" });

  const { data: structures, error } = await svc.from("salary_structures")
    .select("*").lte("effective_from", month);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!structures?.length) return NextResponse.json({ created: 0 });

  const ids = structures.map(s => s.user_id);
  const [{ data: people }, { data: existing }] = await Promise.all([
    svc.from("profiles").select("*").in("id", ids),
    svc.from("salary_entries").select("member_id").eq("month", month).in("member_id", ids),
  ]);
  const have = new Set((existing || []).map(e => e.member_id));
  const byId = new Map((people || []).map(p => [p.id, p]));

  const rows = [];
  for (const s of structures) {
    if (have.has(s.user_id)) continue;
    const p = byId.get(s.user_id);
    if (!p) continue;
    // Nobody is paid for months after they left
    if (p.employment_status === "discontinued" && p.exit_date && month > String(p.exit_date).slice(0, 7)) continue;
    const t = salaryTotals(s as SalaryAmounts);
    if (t.gross <= 0) continue;
    rows.push({
      member_id: p.id,
      member_name: p.full_name || p.email,
      // Profiles appear under Employees in Salary & Payouts, whatever their contract
      member_type: "employee",
      department: p.department || null,
      amount: t.gross,
      net_amount: t.net,
      breakdown: salaryBreakdown(s as SalaryAmounts),
      auto_filled: true,
      month,
      notes: "Auto-filled from salary structure",
      created_by: user.id,
    });
  }
  if (rows.length === 0) return NextResponse.json({ created: 0 });

  const { error: insErr } = await svc.from("salary_entries").insert(rows);
  if (insErr) return NextResponse.json({ error: insErr.message }, { status: 500 });

  // Mirror the manual save path, which also records salaries as expenses for the P&L
  await svc.from("expenses").upsert(rows.map(r => ({
    category: "Salaries",
    description: `${r.member_name} (${r.member_type})`,
    amount: r.amount,
    month,
    created_by: user.id,
    updated_at: new Date().toISOString(),
  })), { onConflict: "category,description,month" });

  return NextResponse.json({ created: rows.length });
}
