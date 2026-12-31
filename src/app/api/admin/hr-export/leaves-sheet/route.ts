import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient, createServiceRoleClient } from "@/lib/supabase-server";
import { getValidGoogleToken } from "@/lib/google-token";
import { daysInPeriod } from "@/lib/leave-period";

// POST /api/admin/hr-export/leaves-sheet  { from: "YYYY-MM-DD", to: "YYYY-MM-DD" }
// Approved leaves for a period as a Google Sheet in the admin's own Drive:
//   Summary         — per employee, days by leave type and in total
//   Approved Leaves — every approved leave touching the period
//   Employees       — the staff directory, former employees included
// Days are counted inside the period only, so a leave straddling its edges
// contributes just the overlapping days.

const TYPES = [
  ["casual", "Casual"], ["sick", "Sick"], ["earned", "Earned"],
  ["wfh", "WFH"], ["half_day", "Half Day"], ["optional", "Optional"],
] as const;
const TYPE_LABEL: Record<string, string> = Object.fromEntries(TYPES);
const EMPLOYMENT: Record<string, string> = {
  full_time: "Full-Time", part_time: "Part-Time", contract: "Contract", intern: "Intern", freelancer: "Freelancer",
};
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const fmtDate = (d?: string | null) =>
  d ? new Date(String(d).slice(0, 10) + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "";

export async function POST(req: NextRequest) {
  try {
    const supabase = await createServerSupabaseClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const svc = createServiceRoleClient();
    const { data: me } = await svc.from("profiles").select("role, full_name").eq("id", user.id).single();
    if (me?.role !== "admin") return NextResponse.json({ error: "Admins only" }, { status: 403 });

    const { from, to } = await req.json().catch(() => ({}));
    if (!isDate(from) || !isDate(to) || from > to) {
      return NextResponse.json({ error: "Choose a valid date range" }, { status: 400 });
    }

    const tokenData = await getValidGoogleToken();
    if (!tokenData) {
      return NextResponse.json({ error: "Google account not connected. Connect it under My Profile → Calendar, then try again." }, { status: 401 });
    }

    const [{ data: people }, { data: leaves, error: lvErr }] = await Promise.all([
      svc.from("profiles").select("*").order("full_name"),
      // Overlaps the period: starts on/before its end and ends on/after its start
      svc.from("leave_applications").select("*").eq("status", "approved")
        .lte("from_date", to).gte("to_date", from).order("from_date"),
    ]);
    if (lvErr) return NextResponse.json({ error: lvErr.message }, { status: 500 });

    const byId = new Map((people || []).map(p => [p.id, p]));
    const name = (id?: string | null) => (id && byId.get(id)?.full_name) || "";

    // ── Summary ──
    const totals = new Map<string, Record<string, number>>();
    for (const l of leaves || []) {
      const d = daysInPeriod(l, from, to);
      if (!d) continue;
      const t = totals.get(l.user_id) || {};
      t[l.leave_type] = (t[l.leave_type] || 0) + d;
      t._all = (t._all || 0) + d;
      totals.set(l.user_id, t);
    }
    const summaryHeader = ["Employee", "Employee ID", "Department", "Status", ...TYPES.map(([, label]) => label), "Total days"];
    const summaryRows = (people || [])
      .filter(p => totals.has(p.id))
      .map(p => {
        const t = totals.get(p.id)!;
        return [p.full_name || p.email, p.employee_id || "", p.department || "",
          p.employment_status === "discontinued" ? "Former" : "Active",
          ...TYPES.map(([k]) => t[k] || 0), t._all || 0];
      });
    const grand = TYPES.map(([k]) => summaryRows.reduce((a, r) => a + Number(r[4 + TYPES.findIndex(([x]) => x === k)] || 0), 0));
    const summaryTotal = ["TOTAL", "", "", "", ...grand, grand.reduce((a, b) => a + b, 0)];

    // ── Detail ──
    const detailHeader = ["Employee", "Employee ID", "Leave Type", "From", "To", "Days in period", "Total days", "Reason", "Approved by", "Approved on"];
    const detailRows = (leaves || [])
      .map(l => {
        const p = byId.get(l.user_id);
        return [p?.full_name || "", p?.employee_id || "", TYPE_LABEL[l.leave_type] || l.leave_type,
          fmtDate(l.from_date), fmtDate(l.to_date), daysInPeriod(l, from, to), Number(l.days) || 0,
          l.reason || "", name(l.approved_by), fmtDate(l.approved_at)];
      })
      .filter(r => Number(r[5]) > 0);

    // ── Directory ──
    const dirHeader = ["Employee ID", "Name", "Email", "Designation", "Department", "Employment Type", "Status",
      "Date of Joining", "Exit Date", "Reporting Manager", "Role"];
    const dirRows = (people || []).map(p => [
      p.employee_id || "", p.full_name || "", p.email || "", p.designation || "", p.department || "",
      EMPLOYMENT[p.employment_type] || p.employment_type || "",
      p.employment_status === "discontinued" ? "Former" : "Active",
      fmtDate(p.date_of_joining), fmtDate(p.exit_date), name(p.reporting_manager_id),
      p.role === "hrms" ? "HRMS" : p.role === "admin" ? "Admin" : "Member",
    ]);

    const period = `${fmtDate(from)} – ${fmtDate(to)}`;
    const auth = { Authorization: `Bearer ${tokenData.access_token}`, "Content-Type": "application/json" };

    const createRes = await fetch("https://sheets.googleapis.com/v4/spreadsheets", {
      method: "POST", headers: auth,
      body: JSON.stringify({
        properties: { title: `BCC Media Network — HR Leaves (${period})` },
        sheets: ["Summary", "Approved Leaves", "Employees"].map(title => ({ properties: { title } })),
      }),
    });
    if (!createRes.ok) {
      return NextResponse.json({ error: `Sheets API error: ${JSON.stringify(await createRes.json().catch(() => ({})))}` }, { status: 500 });
    }
    const sheet = await createRes.json();
    const spreadsheetId = sheet.spreadsheetId as string;
    const ids = (sheet.sheets as { properties: { sheetId: number } }[]).map(s => s.properties.sheetId);

    const meta = [`Period: ${period}`, `Generated ${fmtDate(new Date().toISOString())} by ${me.full_name || "an admin"}`];
    const data = [
      { range: "Summary!A1", values: [["Approved leave summary"], meta, [], summaryHeader, ...summaryRows, ...(summaryRows.length ? [[], summaryTotal] : [["No approved leave in this period"]])] },
      { range: "'Approved Leaves'!A1", values: [["Approved leaves"], meta, [], detailHeader, ...(detailRows.length ? detailRows : [["No approved leave in this period"]])] },
      { range: "Employees!A1", values: [["Employee directory"], meta, [], dirHeader, ...dirRows] },
    ];
    const valRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`, {
      method: "POST", headers: auth,
      body: JSON.stringify({ valueInputOption: "RAW", data }),
    });
    if (!valRes.ok) {
      return NextResponse.json({ error: `Values error: ${JSON.stringify(await valRes.json().catch(() => ({})))}` }, { status: 500 });
    }

    // Formatting is cosmetic: a failure here must not lose the sheet
    const purple = { red: 0.36, green: 0.2, blue: 0.69 };
    const widths = [summaryHeader.length, detailHeader.length, dirHeader.length];
    const requests: Record<string, unknown>[] = ids.flatMap((sheetId, i) => [
      { updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 4, frozenColumnCount: 1 } }, fields: "gridProperties.frozenRowCount,gridProperties.frozenColumnCount" } },
      { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true, fontSize: 14 } } }, fields: "userEnteredFormat.textFormat" } },
      { repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: 2 }, cell: { userEnteredFormat: { textFormat: { foregroundColor: { red: 0.4, green: 0.45, blue: 0.5 } } } }, fields: "userEnteredFormat.textFormat" } },
      { repeatCell: { range: { sheetId, startRowIndex: 3, endRowIndex: 4, startColumnIndex: 0, endColumnIndex: widths[i] }, cell: { userEnteredFormat: { textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } }, backgroundColor: purple } }, fields: "userEnteredFormat(textFormat,backgroundColor)" } },
      { autoResizeDimensions: { dimensions: { sheetId, dimension: "COLUMNS", startIndex: 0, endIndex: widths[i] } } },
    ]);
    if (summaryRows.length) {
      const r = 4 + summaryRows.length + 1;
      requests.push({ repeatCell: { range: { sheetId: ids[0], startRowIndex: r, endRowIndex: r + 1, startColumnIndex: 0, endColumnIndex: widths[0] }, cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.93, green: 0.91, blue: 0.98 } } }, fields: "userEnteredFormat(textFormat,backgroundColor)" } });
    }
    const fmtRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`, {
      method: "POST", headers: auth, body: JSON.stringify({ requests }),
    });

    return NextResponse.json({
      url: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
      employees: summaryRows.length,
      leaves: detailRows.length,
      totalDays: summaryTotal[summaryTotal.length - 1],
      formatted: fmtRes.ok,
    });
  } catch (err) {
    console.error("leaves-sheet error:", err);
    return NextResponse.json({ error: "Couldn't build the leaves report" }, { status: 500 });
  }
}
