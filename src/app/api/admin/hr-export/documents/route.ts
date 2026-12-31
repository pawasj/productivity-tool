import { NextRequest, NextResponse } from "next/server";
import { zipSync, strToU8 } from "fflate";
import { createServerSupabaseClient, createServiceRoleClient } from "@/lib/supabase-server";

// GET /api/admin/hr-export/documents[?user_id=<id>]
// Every employee document as a ZIP — one folder per person — plus a manifest.
// Admin-only. Files are fetched with the service role, so the export works
// whatever the bucket's visibility, and anything that can't be fetched is
// listed in the manifest instead of silently left out.

const MAX_TOTAL_BYTES = 250 * 1024 * 1024;

const DOC_LABELS: Record<string, string> = {
  aadhar: "Aadhaar", pan: "PAN", passport: "Passport", offer_letter: "Offer Letter",
  nda: "NDA", relieving_letter: "Relieving Letter", other: "Other",
};

// Safe for file and folder names on every OS
const safe = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "untitled";
const csvCell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

export async function GET(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const svc = createServiceRoleClient();
  const { data: me } = await svc.from("profiles").select("role").eq("id", user.id).single();
  if (me?.role !== "admin") return NextResponse.json({ error: "Admins only" }, { status: 403 });

  const onlyUser = req.nextUrl.searchParams.get("user_id");
  let q = svc.from("employee_documents").select("*").order("uploaded_at");
  if (onlyUser) q = q.eq("user_id", onlyUser);
  const { data: docs, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!docs?.length) return NextResponse.json({ error: "No documents to export" }, { status: 404 });

  const { data: people } = await svc.from("profiles")
    .select("id, full_name, email, employee_id, employment_status")
    .in("id", [...new Set(docs.map(d => d.user_id))]);
  const byId = new Map((people || []).map(p => [p.id, p]));

  const files: Record<string, Uint8Array> = {};
  const used = new Set<string>();
  const manifest = [["Employee", "Employee ID", "Status", "Document", "Label", "Verified", "Uploaded", "File in ZIP", "Note"]];
  let total = 0;

  for (const d of docs) {
    const p = byId.get(d.user_id);
    const person = safe(p?.full_name || p?.email || d.user_id);
    const folder = p?.employee_id ? `${person} (${safe(p.employee_id)})` : person;
    const type = DOC_LABELS[d.doc_type] || d.doc_type;
    const base = safe(d.doc_label && d.doc_label.toLowerCase() !== d.doc_type ? `${type} - ${d.doc_label}` : type);
    const ext = (d.file_path || d.file_url || "").split("?")[0].split(".").pop()?.toLowerCase().slice(0, 5) || "bin";

    // Two documents of the same type must not overwrite each other
    let name = `${folder}/${base}.${ext}`;
    for (let i = 2; used.has(name); i++) name = `${folder}/${base} (${i}).${ext}`;

    let note = "";
    if (!d.file_path) {
      note = "no stored file";
    } else {
      const { data: blob, error: dlErr } = await svc.storage.from("employee-docs").download(d.file_path);
      if (dlErr || !blob) {
        note = `could not fetch: ${dlErr?.message || "missing"}`;
      } else {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        total += bytes.byteLength;
        if (total > MAX_TOTAL_BYTES) {
          return NextResponse.json({ error: "Documents exceed 250 MB — export one employee at a time." }, { status: 413 });
        }
        files[name] = bytes;
        used.add(name);
      }
    }
    manifest.push([
      p?.full_name || "", p?.employee_id || "", p?.employment_status || "active",
      type, d.doc_label || "", d.verified ? "Yes" : "No",
      d.uploaded_at ? new Date(d.uploaded_at).toLocaleDateString("en-IN") : "",
      note ? "" : name, note,
    ]);
  }

  // BOM so Excel opens Indian names and symbols correctly
  files["_manifest.csv"] = strToU8("\uFEFF" + manifest.map(r => r.map(csvCell).join(",")).join("\n"));

  // Already-compressed formats (PDF, JPG, PNG) gain nothing from deflate
  const zip = zipSync(files, { level: 0 });
  const stamp = new Date().toISOString().slice(0, 10);
  const who = onlyUser && byId.get(onlyUser) ? safe(byId.get(onlyUser)!.full_name || "employee").replace(/ /g, "-") : "all";

  return new NextResponse(Buffer.from(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="bcc-employee-documents-${who}-${stamp}.zip"`,
      "Cache-Control": "no-store",
    },
  });
}
