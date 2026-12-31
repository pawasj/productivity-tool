"use client";

import { useState, useEffect, useCallback } from "react";
import { createClient } from "@/lib/supabase";
import {
  Users2, Plus, X, Search, Pencil, Trash2, Building2, Phone, Mail,
  CreditCard, FileText, Loader2, RefreshCw, UserCircle, TrendingUp,
  TrendingDown, CheckSquare, ChevronDown, ChevronUp, IndianRupee, Tag,
  Calendar, Repeat, Ban,
} from "lucide-react";
import type { Client, Vertical, Profile } from "@/lib/types";
import MonthPicker from "@/components/ui/MonthPicker";

const OFFERINGS = [
  "Social Media", "SEO", "Design", "Performance Marketing",
  "Video Editing", "Video Shoot", "GEO / AEO",
];

interface Offering {
  service: string;
  in_house: boolean;
  responsible_type: "member" | "vendor" | "intern" | "";
  responsible_id: string;
  responsible_name: string;
  outsource_cost: number;
  /** % of this person's month spent on this client. Blank = share evenly. */
  effort_pct?: number;
}

interface ExtClient extends Client {
  /** Paid out to creators / pages for placements — a direct cost of delivery */
  distribution_payout?: number;
  /** true once someone types a payout in; false = follow paid media-plan rows */
  distribution_payout_manual?: boolean;
  poc_name?: string;
  poc_role?: string;
  poc_phone?: string;
  poc_email?: string;
  team_member_ids?: string[];
  offerings?: Offering[];
}

interface VendorRow { id: string; name: string; type: string; service_type?: string; rate?: number }

interface Props {
  verticals: Vertical[];
  members: Profile[];
  vendors: VendorRow[];
  userId: string;
  isAdmin: boolean;
}

const EMPTY: Omit<ExtClient, "id" | "created_at" | "updated_at" | "vertical"> = {
  name: "", office_address: "", gst_number: "", contact_name: "",
  contact_phone: "", contact_email: "", engagement_type: "one_time",
  amount: 0, monthly_value: 0, deliverables: "", vertical_id: "",
  status: "active", notes: "",
  start_month: "", end_month: "", distribution_payout: 0, distribution_payout_manual: false,
  poc_name: "", poc_role: "", poc_phone: "", poc_email: "",
  team_member_ids: [], offerings: [],
};

function fmt(n: number) { return `₹${n.toLocaleString("en-IN")}`; }
function monthLabel(ym: string) {
  return new Date(ym + "-01").toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}
function thisMonth() { return new Date().toISOString().slice(0, 7); }

interface Assignment { clientId: string; memberId: string; weight?: number }

/**
 * Work out what share of each person's month goes to each client.
 *
 * An entered weight is ABSOLUTE: 25% means a quarter of that person's salary
 * lands on this client, and the other 75% stays unallocated unless it is
 * claimed elsewhere. It is not a share relative to their other clients.
 *
 * Anyone left blank splits whatever percentage is still unclaimed, evenly —
 * so 60% on one client across four leaves the other three on 13.3% each. With
 * no weights at all everyone splits 100% evenly, matching the old behaviour.
 *
 * Only if entered weights exceed 100% are they scaled down proportionally,
 * so a person can never be costed at more than one salary.
 */
function allocateEffort(assignments: Assignment[]): Record<string, Record<string, number>> {
  const byMember: Record<string, Assignment[]> = {};
  for (const a of assignments) (byMember[a.memberId] ||= []).push(a);

  const out: Record<string, Record<string, number>> = {};
  for (const [memberId, list] of Object.entries(byMember)) {
    const weighted = list.filter(a => (a.weight ?? 0) > 0);
    const unweighted = list.filter(a => !((a.weight ?? 0) > 0));
    const claimed = weighted.reduce((s, a) => s + (a.weight || 0), 0);

    const pct: Record<string, number> = {};

    if (weighted.length === 0) {
      // Nothing specified — spread the whole month evenly
      for (const a of list) pct[a.clientId] = 100 / list.length;
    } else {
      // Over-committed: scale entered weights back to fit 100%
      const scale = claimed > 100 ? 100 / claimed : 1;
      for (const a of weighted) pct[a.clientId] = (a.weight || 0) * scale;
      const leftover = Math.max(0, 100 - claimed * scale);
      for (const a of unweighted) pct[a.clientId] = unweighted.length ? leftover / unweighted.length : 0;
    }

    out[memberId] = {};
    for (const [clientId, v] of Object.entries(pct)) out[memberId][clientId] = v / 100;
  }
  return out;
}

/**
 * Is this client billable in the given month?
 *  · retainer  — runs from start_month until end_month (inclusive); an unset
 *                end_month means it is still running, so it keeps counting
 *  · one-time  — only ever counts in the month the deal was approved
 * String comparison is safe here because YYYY-MM sorts chronologically.
 */
function activeInMonth(c: ExtClient, month: string): boolean {
  const start = c.start_month || (c.created_at || "").slice(0, 7);
  if (!start) return true;                 // undated legacy row — never hide it
  if (start > month) return false;         // engagement had not begun yet
  if (c.engagement_type === "retainer") {
    return !c.end_month || month <= c.end_month;
  }
  return start === month;                  // one-time
}

/**
 * Every month this client is billed for, up to and including `upTo`.
 * Same rules as activeInMonth: a retainer bills each month from its start
 * until it ends; a one-time deal bills once, in its own month.
 */
function billableMonths(c: ExtClient, upTo: string): string[] {
  const start = c.start_month || (c.created_at || "").slice(0, 7);
  if (!start || start > upTo) return [];
  if (c.engagement_type !== "retainer") return [start];
  const last = c.end_month && c.end_month < upTo ? c.end_month : upTo;
  const out: string[] = [];
  let [y, m] = start.split("-").map(Number);
  // Guard against a malformed date producing a runaway loop
  for (let i = 0; i < 600; i++) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    if (ym > last) break;
    out.push(ym);
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

interface PlanPayout { briefId: string; clientId?: string; brand: string; month: string; paid: number }

interface LedgerEntry { received: boolean; amount_received?: number; received_at?: string }
type PayStatus = "paid" | "partial" | "due";

const billAmount = (c: ExtClient) =>
  (c.engagement_type === "retainer" ? c.monthly_value : c.amount) || 0;

export default function ClientsClient({ verticals, members, vendors, userId, isAdmin }: Props) {
  const [clients, setClients] = useState<ExtClient[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filterVertical, setFilterVertical] = useState("");
  const [month, setMonth] = useState(thisMonth);
  // Client-level P&L is admin-only, even for members who can see Client Details
  const [tab, setTab] = useState<"clients" | "profitability">("clients");
  // Payment received, per client, for the selected month
  // One ledger entry per "clientId|YYYY-MM". received=true means paid in full;
  // otherwise amount_received is what has come in so far (partial payment).
  const [ledger, setLedger] = useState<Record<string, LedgerEntry>>({});
  const [paymentEdit, setPaymentEdit] = useState<{ client: ExtClient; month: string } | null>(null);
  // Paid creator/page payouts from Live Media Plans, one entry per plan
  const [planPayouts, setPlanPayouts] = useState<PlanPayout[]>([]);
  const [briefByLead, setBriefByLead] = useState<Map<string, string>>(new Map());
  const [showDues, setShowDues] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<ExtClient | null>(null);
  const [form, setForm] = useState<typeof EMPTY>({ ...EMPTY });
  const [saving, setSaving] = useState(false);
  const [selectedClient, setSelectedClient] = useState<ExtClient | null>(null);
  // Salary data for profitability: member_id → monthly salary
  const [memberSalaries, setMemberSalaries] = useState<Record<string, number>>({});
  // client counts per in-house member across all clients
  const [memberClientCounts, setMemberClientCounts] = useState<Record<string, number>>({});
  // offering section collapse
  const [offeringOpen, setOfferingOpen] = useState(false);
  // custom offering input
  const [customOffering, setCustomOffering] = useState("");
  const supabase = createClient();

  const load = useCallback(async () => {
    setLoading(true);
    const { data } = await supabase
      .from("clients")
      .select("*, vertical:verticals(id,name,color)")
      .order("updated_at", { ascending: false });
    const rows = (data || []) as ExtClient[];
    setClients(rows);

    // Build member→salary map from current month's salary_entries
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const { data: salaries } = await supabase
      .from("salary_entries")
      .select("member_id, amount")
      .eq("month", month)
      .not("member_id", "is", null);
    const salMap: Record<string, number> = {};
    for (const s of salaries || []) {
      if (s.member_id) salMap[s.member_id] = (salMap[s.member_id] || 0) + s.amount;
    }
    setMemberSalaries(salMap);

    // Count how many clients each member handles in-house across all clients
    const counts: Record<string, number> = {};
    for (const c of rows) {
      for (const o of c.offerings || []) {
        if (o.in_house && o.responsible_id) {
          counts[o.responsible_id] = (counts[o.responsible_id] || 0) + 1;
        }
      }
    }
    setMemberClientCounts(counts);

    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    supabase.from("client_payments").select("client_id, month, received, received_at, amount_received")
      .then(({ data }) => {
        const map: Record<string, LedgerEntry> = {};
        for (const r of data || []) {
          map[`${r.client_id}|${r.month}`] = {
            received: r.received,
            amount_received: r.amount_received ?? undefined,
            received_at: r.received_at ?? undefined,
          };
        }
        setLedger(map);
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    (async () => {
      const [plansRes, leadsRes] = await Promise.all([
        supabase.from("media_plans")
          .select("id, brief_id, client_id, month, created_at, client_briefs(brand_name), media_plan_items(total_cost, paid)"),
        supabase.from("leads").select("id, brief_id").not("brief_id", "is", null),
      ]);
      const leadBrief = new Map((leadsRes.data || []).map(l => [l.id, l.brief_id as string]));
      setBriefByLead(leadBrief);
      setPlanPayouts((plansRes.data || []).map(p => {
        const brief = (Array.isArray(p.client_briefs) ? p.client_briefs[0] : p.client_briefs) as { brand_name?: string } | null;
        const paid = ((p.media_plan_items || []) as { total_cost?: number; paid?: boolean }[])
          .filter(i => i.paid).reduce((a, i) => a + Number(i.total_cost || 0), 0);
        return {
          briefId: p.brief_id,
          clientId: p.client_id || undefined,
          brand: (brief?.brand_name || "").trim().toLowerCase(),
          // Plans uploaded before months existed fall back to when they were made
          month: p.month || String(p.created_at).slice(0, 7),
          paid,
        };
      }).filter(p => p.paid > 0));
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Paid payouts belonging to a client. Matched on the plan's client, then the
   * client's pipeline lead, then brand name — briefs reach Client Details by
   * name, so that is often the only link there is.
   */
  function autoPayout(c: ExtClient, forMonth: string): number {
    const name = c.name.trim().toLowerCase();
    const viaLead = c.lead_id ? briefByLead.get(c.lead_id) : undefined;
    const mine = planPayouts.filter(p =>
      p.clientId === c.id || (viaLead && p.briefId === viaLead) || (!p.clientId && p.brand === name));
    // A retainer's payout is per month; a one-time deal carries all of it
    return (c.engagement_type === "retainer" ? mine.filter(p => p.month === forMonth) : mine)
      .reduce((a, p) => a + p.paid, 0);
  }
  /** What profitability uses: the typed figure if pinned, else the auto one */
  function payoutFor(c: ExtClient, forMonth: string = month): number {
    return c.distribution_payout_manual ? (c.distribution_payout || 0) : autoPayout(c, forMonth);
  }

  /** What has actually come in for a client-month, never more than the bill */
  function receivedFor(c: ExtClient, m: string): number {
    const e = ledger[`${c.id}|${m}`];
    const bill = billAmount(c);
    if (!e) return 0;
    if (e.received) return bill;
    return Math.min(Math.max(e.amount_received || 0, 0), bill);
  }
  function statusFor(c: ExtClient, m: string): PayStatus {
    const e = ledger[`${c.id}|${m}`];
    if (e?.received) return "paid";
    return receivedFor(c, m) > 0 ? "partial" : "due";
  }

  /**
   * full  — mark the month paid in full
   * amount — record the total received so far; reaching the bill marks it paid
   * clear — back to nothing received
   */
  async function recordPayment(c: ExtClient, forMonth: string, action: { full: true } | { amount: number } | { clear: true }) {
    const key = `${c.id}|${forMonth}`;
    const before = ledger[key];
    const bill = billAmount(c);
    let next: LedgerEntry;
    if ("full" in action) next = { received: true, amount_received: bill || undefined, received_at: new Date().toISOString() };
    else if ("clear" in action) next = { received: false, amount_received: undefined, received_at: undefined };
    else {
      const amt = Math.max(0, action.amount);
      const full = bill > 0 && amt >= bill;
      next = { received: full, amount_received: amt || undefined, received_at: amt > 0 ? new Date().toISOString() : undefined };
    }
    setLedger(l => ({ ...l, [key]: next }));
    const { error } = await supabase.from("client_payments").upsert({
      client_id: c.id,
      month: forMonth,
      received: next.received,
      amount_received: next.amount_received ?? null,
      received_at: next.received_at ?? null,
      marked_by: userId,
      updated_at: new Date().toISOString(),
    }, { onConflict: "client_id,month" });
    if (error) {
      setLedger(l => {
        const n = { ...l };
        if (before) n[key] = before; else delete n[key];
        return n;
      });
      alert(`Couldn't save payment: ${error.message}`);
    }
  }

  // Admins record amounts; others can only mark a month fully paid or not
  function onPaymentClick(c: ExtClient, m: string) {
    if (isAdmin) { setPaymentEdit({ client: c, month: m }); return; }
    recordPayment(c, m, statusFor(c, m) === "paid" ? { clear: true } : { full: true });
  }

  function sf(k: string, v: unknown) { setForm(f => ({ ...f, [k]: v })); }

  function openNew() {
    setForm({ ...EMPTY, start_month: month });
    setEditing(null); setShowForm(true); setOfferingOpen(false); setCustomOffering("");
  }
  function openEdit(c: ExtClient) {
    setForm({
      name: c.name, office_address: c.office_address || "",
      gst_number: c.gst_number || "", contact_name: c.contact_name || "",
      contact_phone: c.contact_phone || "", contact_email: c.contact_email || "",
      engagement_type: c.engagement_type || "one_time",
      amount: c.amount || 0, monthly_value: c.monthly_value || 0,
      deliverables: c.deliverables || "", vertical_id: c.vertical_id || "",
      status: c.status || "active", notes: c.notes || "",
      start_month: c.start_month || (c.created_at || "").slice(0, 7),
      end_month: c.end_month || "",
      // Show what is actually in use, so editing starts from the right number
      distribution_payout: payoutFor(c),
      distribution_payout_manual: !!c.distribution_payout_manual,
      poc_name: c.poc_name || "", poc_role: c.poc_role || "",
      poc_phone: c.poc_phone || "", poc_email: c.poc_email || "",
      team_member_ids: c.team_member_ids || [],
      offerings: c.offerings || [],
    });
    setEditing(c); setShowForm(true); setOfferingOpen(false); setCustomOffering("");
  }

  function toggleOffering(service: string) {
    const cur = form.offerings || [];
    const exists = cur.find(o => o.service === service);
    if (exists) {
      sf("offerings", cur.filter(o => o.service !== service));
    } else {
      sf("offerings", [...cur, { service, in_house: true, responsible_type: "", responsible_id: "", responsible_name: "", outsource_cost: 0, effort_pct: undefined }]);
    }
  }

  function updateOffering(service: string, patch: Partial<Offering>) {
    sf("offerings", (form.offerings || []).map(o => o.service === service ? { ...o, ...patch } : o));
  }

  function addCustomOffering() {
    const s = customOffering.trim();
    if (!s) return;
    const cur = form.offerings || [];
    if (!cur.find(o => o.service === s)) {
      sf("offerings", [...cur, { service: s, in_house: true, responsible_type: "", responsible_id: "", responsible_name: "", outsource_cost: 0, effort_pct: undefined }]);
    }
    setCustomOffering("");
  }

  function toggleTeamMember(id: string) {
    const cur = form.team_member_ids || [];
    sf("team_member_ids", cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id]);
  }

  // Approved leads can miss the clients table if the sync failed at approval
  // time (e.g. a migration had not been applied yet). This re-runs it.
  const [syncing, setSyncing] = useState(false);
  async function syncApprovedLeads() {
    setSyncing(true);
    // Engagements arrive from two places: pipeline leads and Distribution Hub briefs
    const [leadsRes, briefsRes] = await Promise.all([
      supabase.from("leads").select("id, company_name").eq("status", "approved"),
      supabase.from("client_briefs").select("id, brand_name").eq("status", "approved"),
    ]);
    if (leadsRes.error) { setSyncing(false); alert(`Couldn't read leads: ${leadsRes.error.message}`); return; }

    const { data: existing } = await supabase.from("clients").select("lead_id, name");
    const haveLeadIds = new Set((existing || []).map(c => c.lead_id).filter(Boolean));
    const haveNames = new Set((existing || []).map(c => (c.name || "").toLowerCase()));

    const missing: { key: "lead_id" | "brief_id"; id: string; name: string }[] = [
      ...(leadsRes.data || [])
        .filter(l => !haveLeadIds.has(l.id) && !haveNames.has((l.company_name || "").toLowerCase()))
        .map(l => ({ key: "lead_id" as const, id: l.id, name: l.company_name })),
      ...(briefsRes.data || [])
        .filter(b => !haveNames.has((b.brand_name || "").toLowerCase()))
        .map(b => ({ key: "brief_id" as const, id: String(b.id), name: b.brand_name })),
    ];

    if (missing.length === 0) {
      setSyncing(false);
      alert("Every approved lead and brief is already in Client Details.");
      return;
    }

    const failed: string[] = [];
    for (const m of missing) {
      try {
        const res = await fetch("/api/pipeline/approve-client", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ [m.key]: m.id }),
        });
        const json = await res.json();
        if (!res.ok || json.error) failed.push(`${m.name}: ${json.error || res.status}`);
      } catch (e) {
        failed.push(`${m.name}: ${(e as Error).message}`);
      }
    }
    setSyncing(false);
    alert(failed.length
      ? `Synced ${missing.length - failed.length} of ${missing.length}.\n\nFailed:\n${failed.join("\n")}`
      : `Added ${missing.length} client${missing.length === 1 ? "" : "s"} from approved leads and briefs.`);
    load();
  }

  async function save() {
    if (!form.name.trim()) return;
    setSaving(true);
    const payload = {
      name: form.name, office_address: form.office_address, gst_number: form.gst_number,
      contact_name: form.contact_name, contact_phone: form.contact_phone, contact_email: form.contact_email,
      engagement_type: form.engagement_type,
      // Only admins may set/change client value — non-admin saves leave it untouched
      ...(isAdmin ? {
        amount: Number(form.amount) || 0,
        monthly_value: Number(form.monthly_value) || 0,
        distribution_payout: Number(form.distribution_payout) || 0,
        distribution_payout_manual: !!form.distribution_payout_manual,
      } : {}),
      deliverables: form.deliverables, vertical_id: form.vertical_id || null,
      status: form.status, notes: form.notes,
      start_month: form.start_month || thisMonth(),
      // Retainers only — a one-time deal has no run-length to end
      end_month: form.engagement_type === "retainer" ? (form.end_month || null) : null,
      poc_name: form.poc_name || null, poc_role: form.poc_role || null,
      poc_phone: form.poc_phone || null, poc_email: form.poc_email || null,
      team_member_ids: form.team_member_ids || [],
      offerings: form.offerings || [],
      updated_at: new Date().toISOString(),
    };
    const { error } = editing
      ? await supabase.from("clients").update(payload).eq("id", editing.id)
      : await supabase.from("clients").insert({ ...payload, created_at: new Date().toISOString() });
    setSaving(false);

    if (error) {
      // A missing column rejects the whole row, so nothing at all gets saved —
      // say so plainly instead of closing the form as if it worked.
      const missingColumn = /column .* does not exist|schema cache/i.test(error.message);
      alert(missingColumn
        ? `Couldn't save — the database is missing a column this form writes to.\n\n${error.message}\n\nRun supabase-pending.sql in the Supabase SQL editor, then try again.`
        : `Couldn't save: ${error.message}`);
      return;
    }

    setShowForm(false); setEditing(null);
    load();
  }

  // Stop a retainer billing after the selected month, without deleting history
  async function discontinue(c: ExtClient) {
    if (!confirm(`Stop billing ${c.name} after ${monthLabel(month)}?\n\nThey stay on every month up to and including this one.`)) return;
    const { error } = await supabase.from("clients")
      .update({ end_month: month, status: "discontinued", updated_at: new Date().toISOString() })
      .eq("id", c.id);
    if (error) { alert(`Couldn't discontinue: ${error.message}`); return; }
    load();
  }

  async function resume(c: ExtClient) {
    const { error } = await supabase.from("clients")
      .update({ end_month: null, status: "active", updated_at: new Date().toISOString() })
      .eq("id", c.id);
    if (error) { alert(`Couldn't resume: ${error.message}`); return; }
    load();
  }

  async function remove(id: string) {
    if (!confirm("Delete this client?")) return;
    await supabase.from("clients").delete().eq("id", id);
    setClients(c => c.filter(x => x.id !== id));
    if (selectedClient?.id === id) setSelectedClient(null);
  }

  // Profitability for a client
  function calcProfitability(c: ExtClient) {
    const revenue = c.engagement_type === "retainer" ? (c.monthly_value || 0) : (c.amount || 0);
    let totalCost = 0;
    const breakdown: { service: string; cost: number; note: string }[] = [];

    let salaryCost = 0;      // allocated share of in-house salaries
    let outsourcedCost = 0;  // freelancers / vendors / interns

    for (const o of c.offerings || []) {
      if (o.in_house && o.responsible_id) {
        const sal = memberSalaries[o.responsible_id] || 0;
        const share = effortShares[o.responsible_id]?.[c.id];
        const count = memberClientCounts[o.responsible_id] || 1;
        // Fall back to the even split if this client is not in the current
        // month's allocation set (e.g. viewing an ended engagement)
        const fraction = share ?? (count > 0 ? 1 / count : 0);
        const allocated = sal * fraction;
        salaryCost += allocated;
        totalCost += allocated;
        breakdown.push({
          service: o.service,
          cost: allocated,
          note: `${o.responsible_name} — ${(fraction * 100).toFixed(0)}% of ${fmt(sal)}/mo`,
        });
      } else if (!o.in_house && o.outsource_cost) {
        outsourcedCost += o.outsource_cost;
        totalCost += o.outsource_cost;
        breakdown.push({ service: o.service, cost: o.outsource_cost, note: `Outsourced — ${o.responsible_name || "vendor"}` });
      }
    }

    // Money paid straight out to creators / pages for placements
    const distribution = payoutFor(c);
    if (distribution > 0) {
      totalCost += distribution;
      breakdown.push({ service: "Distribution Payout", cost: distribution, note: "Creators / pages for placements" });
    }

    const profit = revenue - totalCost;
    const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
    return { revenue, totalCost, profit, margin, distribution, salaryCost, outsourcedCost, breakdown };
  }

  // Everything below is scoped to the selected month
  const monthClients = clients.filter(c => activeInMonth(c, month));

  // Effort shares are computed over the clients running this month, so a
  // person's time is not diluted by engagements that already ended.
  const effortShares = allocateEffort(
    monthClients.flatMap(c =>
      (c.offerings || [])
        .filter(o => o.in_house && o.responsible_id)
        .map(o => ({ clientId: c.id, memberId: o.responsible_id, weight: o.effort_pct }))
    )
  );

  const filtered = monthClients.filter(c => {
    const q = search.toLowerCase();
    const matchQ = !q || c.name.toLowerCase().includes(q) || (c.contact_name || "").toLowerCase().includes(q);
    const matchV = !filterVertical || c.vertical_id === filterVertical;
    return matchQ && matchV;
  });

  const monthRetainers = monthClients.filter(c => c.engagement_type === "retainer");
  const monthOneTime = monthClients.filter(c => c.engagement_type !== "retainer");
  const totalMRR = monthRetainers.reduce((s, c) => s + (c.monthly_value || 0), 0);
  const totalRevenue = monthOneTime.reduce((s, c) => s + (c.amount || 0), 0);
  const isCurrentMonth = month === thisMonth();


  // Outstanding as of the month being viewed: every billed month not yet received
  const dues = clients.flatMap(c =>
    billableMonths(c, month)
      .map(m => ({ client: c, month: m, amount: billAmount(c) - receivedFor(c, m), partial: statusFor(c, m) === "partial" })))
    .filter(d => d.amount > 0);
  const totalDue = dues.reduce((a, d) => a + d.amount, 0);
  const dueThisMonth = dues.filter(d => d.month === month).reduce((a, d) => a + d.amount, 0);
  const dueCarried = totalDue - dueThisMonth;
  const duesByClient = Object.values(dues.reduce<Record<string, { client: ExtClient; months: string[]; amount: number }>>((acc, d) => {
    const e = acc[d.client.id] ||= { client: d.client, months: [], amount: 0 };
    e.months.push(d.month); e.amount += d.amount;
    return acc;
  }, {})).sort((a, b) => b.amount - a.amount);
  const carriedMonthsFor = (c: ExtClient) =>
    dues.filter(d => d.client.id === c.id && d.month < month).length;

  const receivedCount = monthClients.filter(c => statusFor(c, month) === "paid").length;
  // Partial payments count toward money received
  const receivedAmount = monthClients.reduce((a, c) => a + receivedFor(c, month), 0);

  const interns = vendors.filter(v => v.type === "intern");
  const vendorList = vendors.filter(v => v.type === "vendor");

  return (
    <div className="flex-1 overflow-hidden flex flex-col bg-slate-50">
      {/* Header */}
      <div className="bg-white border-b border-slate-200 px-6 py-4">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-violet-600 rounded-xl flex items-center justify-center shadow-sm shadow-violet-200">
              <Users2 className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900">Client Details</h1>
              <p className="text-sm text-slate-400">
                Showing <span className="font-medium text-slate-600">{monthLabel(month)}</span>
                {" · "}retainers carry forward automatically until discontinued
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {isAdmin && (
              <div className="flex gap-1 p-1 bg-slate-100 rounded-lg mr-1">
                {([["clients", "Clients"], ["profitability", "Profitability"]] as const).map(([k, label]) => (
                  <button key={k} onClick={() => setTab(k)}
                    className={`px-3 py-1 rounded-md text-xs font-medium transition-all ${tab === k ? "bg-white shadow text-violet-700" : "text-slate-500 hover:text-slate-700"}`}>
                    {label}
                  </button>
                ))}
              </div>
            )}
            <Calendar className="w-4 h-4 text-slate-400" />
            <MonthPicker value={month} onChange={setMonth} accent="focus:ring-violet-500" />
            {!isCurrentMonth && (
              <button onClick={() => setMonth(thisMonth())}
                className="px-2.5 py-1.5 text-xs font-medium text-violet-700 bg-violet-50 hover:bg-violet-100 border border-violet-200 rounded-lg">
                This month
              </button>
            )}
            {isAdmin && tab === "clients" && (
              <button onClick={syncApprovedLeads} disabled={syncing}
                title="Pull in any approved lead or brief that is missing here"
                className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-60">
                {syncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                Sync approved leads
              </button>
            )}
            <button onClick={load} className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg">
              <RefreshCw className="w-4 h-4" />
            </button>
            {tab === "clients" && (
              <button onClick={openNew} className="flex items-center gap-2 px-4 py-2 bg-violet-600 text-white rounded-xl text-sm font-medium hover:bg-violet-700">
                <Plus className="w-4 h-4" /> Add Client
              </button>
            )}
          </div>
        </div>
        {/* Outstanding payments — cumulative up to the month being viewed */}
        <div className={`mb-3 rounded-xl border ${totalDue > 0 ? "border-rose-200 bg-rose-50/60" : "border-emerald-200 bg-emerald-50/60"}`}>
          <button type="button" onClick={() => setShowDues(v => !v)} disabled={dues.length === 0}
            className="w-full flex items-center justify-between gap-4 px-4 py-3 text-left flex-wrap disabled:cursor-default">
            <div>
              <p className={`text-xs font-semibold uppercase tracking-wide ${totalDue > 0 ? "text-rose-600" : "text-emerald-600"}`}>
                Payment due · as of {monthLabel(month)}
              </p>
              {isAdmin ? (
                <p className={`text-2xl font-bold mt-0.5 ${totalDue > 0 ? "text-rose-700" : "text-emerald-700"}`}>
                  {totalDue > 0 ? fmt(totalDue) : "All clear"}
                </p>
              ) : (
                <p className={`text-2xl font-bold mt-0.5 ${totalDue > 0 ? "text-rose-700" : "text-emerald-700"}`}>
                  {dues.length > 0 ? `${dues.length} payment${dues.length === 1 ? "" : "s"} due` : "All clear"}
                </p>
              )}
            </div>
            {dues.length > 0 && (
              <div className="flex items-center gap-4 text-xs">
                {isAdmin && (
                  <>
                    <div>
                      <p className="text-slate-500">This month</p>
                      <p className="font-semibold text-slate-800">{fmt(dueThisMonth)}</p>
                    </div>
                    <div>
                      <p className="text-slate-500">Carried from earlier</p>
                      <p className={`font-semibold ${dueCarried > 0 ? "text-rose-700" : "text-slate-800"}`}>{fmt(dueCarried)}</p>
                    </div>
                  </>
                )}
                <div>
                  <p className="text-slate-500">Clients</p>
                  <p className="font-semibold text-slate-800">{duesByClient.length}</p>
                </div>
                <span className="text-rose-500 font-medium">{showDues ? "Hide ▲" : "Details ▼"}</span>
              </div>
            )}
          </button>

          {showDues && dues.length > 0 && (
            <div className="border-t border-rose-200 px-4 py-3 space-y-2 max-h-72 overflow-y-auto">
              <p className="text-[11px] text-slate-500">Click a month to mark it received — the total updates straight away.</p>
              {duesByClient.map(d => (
                <div key={d.client.id} className="flex items-start justify-between gap-3 bg-white rounded-lg border border-rose-100 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">{d.client.name}</p>
                    <div className="flex flex-wrap gap-1 mt-1">
                      {d.months.map(m => (
                        <button key={m} type="button" onClick={() => onPaymentClick(d.client, m)}
                          title={isAdmin ? `Record a payment for ${monthLabel(m)}` : `Mark ${monthLabel(m)} received`}
                          className={`text-[11px] px-2 py-0.5 rounded-full border font-medium transition-colors ${statusFor(d.client, m) === "partial"
                            ? "bg-sky-50 text-sky-700 border-sky-200 hover:bg-emerald-100 hover:text-emerald-700 hover:border-emerald-200"
                            : m < month
                              ? "bg-rose-100 text-rose-700 border-rose-200 hover:bg-emerald-100 hover:text-emerald-700 hover:border-emerald-200"
                              : "bg-amber-50 text-amber-700 border-amber-200 hover:bg-emerald-100 hover:text-emerald-700 hover:border-emerald-200"}`}>
                          {monthLabel(m)}
                          {isAdmin && <span className="opacity-75"> · {fmt(billAmount(d.client) - receivedFor(d.client, m))}</span>}
                          {statusFor(d.client, m) === "partial" && <span className="opacity-75"> left</span>}
                        </button>
                      ))}
                    </div>
                  </div>
                  {isAdmin && <p className="text-sm font-bold text-rose-700 shrink-0">{fmt(d.amount)}</p>}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            { label: "Clients This Month", value: monthClients.length as string | number, color: "text-violet-600" },
            { label: "Running Retainers", value: monthRetainers.length as string | number, color: "text-emerald-600" },
            {
              label: "Payment Received",
              value: (isAdmin
                ? `${fmt(receivedAmount)} · ${receivedCount}/${monthClients.length}`
                : `${receivedCount} of ${monthClients.length}`) as string | number,
              color: receivedCount === monthClients.length && monthClients.length > 0 ? "text-emerald-600" : "text-amber-600",
            },
            ...(isAdmin ? [
              { label: "One-time Revenue", value: fmt(totalRevenue) as string | number, color: "text-blue-600" },
              { label: "Retainer Revenue", value: fmt(totalMRR) as string | number, color: "text-amber-600" },
              { label: "Total Revenue", value: fmt(totalRevenue + totalMRR) as string | number, color: "text-slate-900" },
            ] : []),
          ].map(s => (
            <div key={s.label} className="bg-slate-50 rounded-xl p-3 border border-slate-100">
              <p className="text-xs text-slate-500">{s.label}</p>
              <p className={`text-lg font-bold ${s.color} mt-0.5`}>{s.value}</p>
            </div>
          ))}
        </div>
      </div>

      {isAdmin && tab === "profitability" ? (
        <ProfitabilityTable
          rows={monthClients.map(c => ({ client: c, ...calcProfitability(c) }))}
          month={month}
          members={members}
          memberSalaries={memberSalaries}
          effortShares={effortShares}
        />
      ) : (
      <div className="flex flex-col md:flex-row flex-1 overflow-hidden">
        {/* Client List */}
        <div className="flex flex-col w-full md:w-80 max-h-64 md:max-h-none border-b md:border-b-0 md:border-r border-slate-200 bg-white overflow-hidden shrink-0">
          <div className="p-3 border-b border-slate-100 space-y-2">
            <div className="relative">
              <Search className="absolute left-3 top-2.5 w-3.5 h-3.5 text-slate-400" />
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search clients…"
                className="w-full pl-8 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-violet-500" />
            </div>
            <select value={filterVertical} onChange={e => setFilterVertical(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-violet-500">
              <option value="">All Verticals</option>
              {verticals.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </div>
          <div className="flex-1 overflow-y-auto">
            {loading ? (
              <div className="flex items-center justify-center h-32"><Loader2 className="w-5 h-5 animate-spin text-violet-400" /></div>
            ) : filtered.length === 0 ? (
              <div className="text-center py-12 text-slate-400 text-sm">
                <Users2 className="w-10 h-10 mx-auto mb-2 opacity-30" />
                {clients.length === 0
                  ? "No clients yet."
                  : monthClients.length === 0
                    ? `No clients running in ${monthLabel(month)}.`
                    : "No matches"}
              </div>
            ) : filtered.map(c => {
              const { margin, profit } = calcProfitability(c);
              const hasOfferings = (c.offerings || []).length > 0;
              return (
                <div key={c.id} role="button" tabIndex={0}
                  onClick={() => setSelectedClient(c)}
                  onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelectedClient(c); } }}
                  className={`w-full text-left p-4 border-b border-slate-50 hover:bg-slate-50 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${selectedClient?.id === c.id ? "bg-violet-50 border-l-2 border-l-violet-500" : ""}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 text-sm truncate">{c.name}</p>
                      <p className="text-xs text-slate-400 mt-0.5 truncate">{c.poc_name || c.contact_name || "—"}</p>
                      <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                        {c.vertical && (
                          <span className="text-xs px-1.5 py-0.5 rounded-full font-medium"
                            style={{ background: `${c.vertical.color}20`, color: c.vertical.color }}>
                            {c.vertical.name}
                          </span>
                        )}
                        <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${c.engagement_type === "retainer" ? "bg-amber-100 text-amber-700" : "bg-blue-100 text-blue-700"}`}>
                          {c.engagement_type === "retainer" ? "Retainer" : "One-time"}
                        </span>
                        {c.engagement_type === "retainer" && c.end_month === month && (
                          <span className="text-xs px-1.5 py-0.5 rounded-full font-medium bg-rose-100 text-rose-700">
                            final month
                          </span>
                        )}
                        {c.engagement_type === "retainer" && c.start_month === month && (
                          <span className="text-xs px-1.5 py-0.5 rounded-full font-medium bg-emerald-100 text-emerald-700">
                            new
                          </span>
                        )}
                        {hasOfferings && isAdmin && (
                          <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${margin >= 0 ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700"}`}>
                            {margin >= 0 ? "+" : ""}{margin.toFixed(0)}% margin
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="text-right shrink-0 flex flex-col items-end gap-1.5">
                      {isAdmin && (
                        <p className="text-xs font-semibold text-slate-700">
                          {c.engagement_type === "retainer" ? `${fmt(c.monthly_value || 0)}/mo` : fmt(c.amount || 0)}
                        </p>
                      )}
                      <PaymentChip status={statusFor(c, month)} received={receivedFor(c, month)} bill={billAmount(c)}
                        showAmounts={isAdmin}
                        onClick={e => { e.stopPropagation(); onPaymentClick(c, month); }} />
                      {carriedMonthsFor(c) > 0 && (
                        <span className="text-[10px] font-semibold text-rose-600">
                          +{carriedMonthsFor(c)} earlier month{carriedMonthsFor(c) === 1 ? "" : "s"} due
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Detail Panel */}
        <div className="flex-1 overflow-y-auto p-6">
          {!selectedClient ? (
            <div className="flex flex-col items-center justify-center h-full text-slate-400">
              <Users2 className="w-14 h-14 mb-3 opacity-20" />
              <p className="text-sm">Select a client to view details</p>
            </div>
          ) : (() => {
            const sc = selectedClient;
            const { revenue, totalCost, profit, margin, breakdown } = calcProfitability(sc);
            const teamMembers = members.filter(m => (sc.team_member_ids || []).includes(m.id));
            return (
              <div className="max-w-2xl mx-auto space-y-5">
                {/* Header */}
                <div className="flex items-start justify-between">
                  <div>
                    <h2 className="text-2xl font-bold text-slate-900">{sc.name}</h2>
                    <div className="flex items-center gap-2 mt-1 flex-wrap">
                      {sc.vertical && (
                        <span className="text-xs px-2 py-1 rounded-full font-medium"
                          style={{ background: `${sc.vertical.color}20`, color: sc.vertical.color }}>
                          {sc.vertical.name}
                        </span>
                      )}
                      <span className={`text-xs px-2 py-1 rounded-full font-medium ${sc.status === "active" ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
                        {sc.status}
                      </span>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={() => openEdit(sc)} className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50">
                      <Pencil className="w-3.5 h-3.5" /> Edit
                    </button>
                    <button onClick={() => remove(sc.id)} className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-rose-600 border border-rose-200 rounded-lg hover:bg-rose-50">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Profitability — admin only */}
                {isAdmin && breakdown.length > 0 && (
                  <div className={`rounded-xl border p-5 ${margin >= 30 ? "bg-emerald-50 border-emerald-200" : margin >= 0 ? "bg-amber-50 border-amber-200" : "bg-rose-50 border-rose-200"}`}>
                    <div className="flex items-center gap-2 mb-3">
                      {margin >= 0 ? <TrendingUp className="w-4 h-4 text-emerald-600" /> : <TrendingDown className="w-4 h-4 text-rose-600" />}
                      <p className="font-semibold text-slate-900 text-sm">Profitability</p>
                      <span className={`ml-auto text-lg font-bold ${margin >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                        {margin >= 0 ? "+" : ""}{margin.toFixed(1)}% margin
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
                      {[
                        { label: "Revenue", value: fmt(revenue), cls: "text-slate-800" },
                        { label: "Total Cost", value: fmt(totalCost), cls: "text-rose-700" },
                        { label: "Net Profit", value: fmt(profit), cls: profit >= 0 ? "text-emerald-700" : "text-rose-700" },
                      ].map(x => (
                        <div key={x.label}>
                          <p className="text-xs text-slate-500">{x.label}</p>
                          <p className={`font-bold ${x.cls}`}>{x.value}</p>
                        </div>
                      ))}
                    </div>
                    <div className="space-y-1.5 border-t border-black/10 pt-3">
                      {breakdown.map(b => (
                        <div key={b.service} className="flex items-center justify-between text-xs">
                          <span className="text-slate-600">{b.service}</span>
                          <span className="text-slate-500 mx-2 flex-1 truncate text-right">{b.note}</span>
                          <span className="font-semibold text-slate-700 shrink-0">{fmt(b.cost)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Engagement */}
                <div className="bg-white rounded-xl border border-slate-100 p-5">
                  <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-3">Engagement</p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <p className="text-xs text-slate-400">Type</p>
                      <p className="font-semibold text-slate-800 mt-0.5">{sc.engagement_type === "retainer" ? "Monthly Retainer" : "One-time"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-400">{sc.engagement_type === "retainer" ? "Running" : "Revenue Month"}</p>
                      <p className="font-semibold text-slate-800 mt-0.5 text-sm">
                        {sc.start_month ? monthLabel(sc.start_month) : "—"}
                        {sc.engagement_type === "retainer" && (
                          sc.end_month
                            ? ` → ${monthLabel(sc.end_month)}`
                            : <span className="text-emerald-600"> → ongoing</span>
                        )}
                      </p>
                    </div>
                    {isAdmin && (
                      <div>
                        <p className="text-xs text-slate-400">{sc.engagement_type === "retainer" ? "Monthly Value" : "Deal Value"}</p>
                        <p className="font-semibold text-slate-800 mt-0.5">
                          {fmt((sc.engagement_type === "retainer" ? sc.monthly_value : sc.amount) ?? 0)}
                          {sc.engagement_type === "retainer" && "/mo"}
                        </p>
                      </div>
                    )}
                    {isAdmin && payoutFor(sc) > 0 && (
                      <div>
                        <p className="text-xs text-slate-400">Distribution Payouts</p>
                        <p className="font-semibold text-rose-600 mt-0.5">
                          −{fmt(payoutFor(sc))}
                          {sc.engagement_type === "retainer" && <span className="text-xs font-normal text-slate-400"> · {monthLabel(month)}</span>}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          {sc.distribution_payout_manual ? "set manually" : "auto · paid in Live Media Plans"}
                        </p>
                      </div>
                    )}
                    <div>
                      <p className="text-xs text-slate-400">Payment · {monthLabel(month)}</p>
                      <div className="mt-1">
                        <PaymentChip size="md" status={statusFor(sc, month)} received={receivedFor(sc, month)} bill={billAmount(sc)}
                          showAmounts={isAdmin} onClick={() => onPaymentClick(sc, month)} />
                      </div>
                      {ledger[`${sc.id}|${month}`]?.received_at && (
                        <p className="text-[11px] text-slate-400 mt-1">
                          last payment {new Date(ledger[`${sc.id}|${month}`]!.received_at!).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
                        </p>
                      )}
                    </div>
                    {sc.engagement_type === "retainer" && isAdmin && (
                      <div className="sm:col-span-3 pt-1">
                        {sc.end_month ? (
                          <button onClick={() => resume(sc)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg">
                            <Repeat className="w-3.5 h-3.5" /> Resume retainer
                          </button>
                        ) : (
                          <button onClick={() => discontinue(sc)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg">
                            <Ban className="w-3.5 h-3.5" /> Discontinue after {monthLabel(month)}
                          </button>
                        )}
                      </div>
                    )}
                    {sc.deliverables && (
                      <div>
                        <p className="text-xs text-slate-400">Deliverables</p>
                        <p className="text-sm text-slate-700 mt-0.5">{sc.deliverables}</p>
                      </div>
                    )}
                  </div>
                </div>

                {/* POC */}
                {(sc.poc_name || sc.contact_name) && (
                  <div className="bg-white rounded-xl border border-slate-100 p-5">
                    <div className="flex items-center gap-2 mb-3">
                      <UserCircle className="w-4 h-4 text-slate-400" />
                      <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Point of Contact</p>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      {[
                        { label: "Name", value: sc.poc_name || sc.contact_name },
                        { label: "Role", value: sc.poc_role },
                        { label: "Phone", value: sc.poc_phone || sc.contact_phone },
                        { label: "Email", value: sc.poc_email || sc.contact_email },
                      ].filter(x => x.value).map(x => (
                        <div key={x.label}>
                          <p className="text-xs text-slate-400">{x.label}</p>
                          <p className="text-sm font-medium text-slate-800 mt-0.5">{x.value}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Team */}
                {teamMembers.length > 0 && (
                  <div className="bg-white rounded-xl border border-slate-100 p-5">
                    <div className="flex items-center gap-2 mb-3">
                      <Users2 className="w-4 h-4 text-slate-400" />
                      <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Account Team</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {teamMembers.map(m => (
                        <div key={m.id} className="flex items-center gap-2 bg-violet-50 border border-violet-100 px-3 py-1.5 rounded-full">
                          <div className="w-5 h-5 rounded-full bg-violet-200 flex items-center justify-center text-violet-700 text-xs font-bold">
                            {m.full_name?.charAt(0)}
                          </div>
                          <span className="text-xs font-medium text-violet-800">{m.full_name}</span>
                          {m.designation && <span className="text-xs text-violet-400">· {m.designation}</span>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Offerings */}
                {(sc.offerings || []).length > 0 && (
                  <div className="bg-white rounded-xl border border-slate-100 p-5">
                    <div className="flex items-center gap-2 mb-3">
                      <CheckSquare className="w-4 h-4 text-slate-400" />
                      <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Offerings & Allocation</p>
                    </div>
                    <div className="space-y-2">
                      {(sc.offerings || []).map(o => (
                        <div key={o.service} className="flex items-center justify-between py-2 border-b border-slate-50 last:border-0">
                          <div>
                            <span className="text-sm font-medium text-slate-800">{o.service}</span>
                            <span className={`ml-2 text-xs px-1.5 py-0.5 rounded-full ${o.in_house ? "bg-blue-100 text-blue-700" : "bg-amber-100 text-amber-700"}`}>
                              {o.in_house ? "In-house" : "Outsourced"}
                            </span>
                          </div>
                          <div className="text-right">
                            <p className="text-xs text-slate-600">{o.responsible_name || "—"}</p>
                            {!o.in_house && o.outsource_cost > 0 && (
                              <p className="text-xs font-semibold text-rose-600">{fmt(o.outsource_cost)}/mo</p>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Contact info */}
                {(sc.office_address || sc.gst_number || sc.contact_name) && (
                  <div className="bg-white rounded-xl border border-slate-100 p-5">
                    <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-3">Contact Info</p>
                    <div className="grid grid-cols-2 gap-3">
                      {[
                        { icon: Building2, label: "Office", value: sc.office_address },
                        { icon: CreditCard, label: "GST", value: sc.gst_number },
                        { icon: Phone, label: "Phone", value: sc.contact_phone },
                        { icon: Mail, label: "Email", value: sc.contact_email },
                      ].filter(x => x.value).map(({ icon: Icon, label, value }) => (
                        <div key={label} className="flex items-start gap-2">
                          <Icon className="w-3.5 h-3.5 text-slate-300 mt-0.5 shrink-0" />
                          <div>
                            <p className="text-xs text-slate-400">{label}</p>
                            <p className="text-sm text-slate-700">{value}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {sc.notes && (
                  <div className="bg-amber-50 border border-amber-100 rounded-xl p-4">
                    <div className="flex items-center gap-2 mb-1"><FileText className="w-3.5 h-3.5 text-amber-600" /><p className="text-xs font-medium text-amber-700">Notes</p></div>
                    <p className="text-sm text-slate-700">{sc.notes}</p>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      </div>
      )}

      {paymentEdit && (
        <PaymentEditor
          clientName={paymentEdit.client.name}
          monthName={monthLabel(paymentEdit.month)}
          bill={billAmount(paymentEdit.client)}
          received={receivedFor(paymentEdit.client, paymentEdit.month)}
          onClose={() => setPaymentEdit(null)}
          onSave={action => { recordPayment(paymentEdit.client, paymentEdit.month, action); setPaymentEdit(null); }}
        />
      )}

      {/* Form Modal */}
      {showForm && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 sticky top-0 bg-white z-10">
              <h3 className="font-semibold text-slate-900">{editing ? "Edit Client" : "Add Client"}</h3>
              <button onClick={() => setShowForm(false)}><X className="w-4 h-4 text-slate-400" /></button>
            </div>
            <div className="p-6 space-y-5">

              {/* Basic info */}
              <section>
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">Basic Info</p>
                <div className="grid grid-cols-2 gap-3">
                  <div className="col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Client / Brand Name *</label>
                    <input value={form.name} onChange={e => sf("name", e.target.value)} placeholder="e.g. Samsung India"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Office Address</label>
                    <input value={form.office_address} onChange={e => sf("office_address", e.target.value)} placeholder="Full address"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">GST Number</label>
                    <input value={form.gst_number} onChange={e => sf("gst_number", e.target.value)} placeholder="22AAAAA0000A1Z5"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Vertical</label>
                    <select value={form.vertical_id || ""} onChange={e => sf("vertical_id", e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500">
                      <option value="">Select vertical</option>
                      {verticals.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Engagement Type</label>
                    <select value={form.engagement_type} onChange={e => sf("engagement_type", e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500">
                      <option value="one_time">One-time</option>
                      <option value="retainer">Monthly Retainer</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {form.engagement_type === "retainer" ? "Retainer Starts" : "Revenue Month"}
                    </label>
                    <input type="month" value={form.start_month || ""}
                      onChange={e => sf("start_month", e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
                    <p className="text-[11px] text-slate-400 mt-1">
                      {form.engagement_type === "retainer"
                        ? "Bills every month from here until discontinued"
                        : "Counts once, in this month only"}
                    </p>
                  </div>
                  {form.engagement_type === "retainer" && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Discontinued After <span className="text-slate-400 font-normal">(optional)</span>
                      </label>
                      <input type="month" value={form.end_month || ""} min={form.start_month || undefined}
                        onChange={e => sf("end_month", e.target.value)}
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
                      <p className="text-[11px] text-slate-400 mt-1">Leave blank while the retainer is running</p>
                    </div>
                  )}
                  {isAdmin && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        {form.engagement_type === "retainer" ? "Monthly Value (₹)" : "Deal Value (₹)"}
                      </label>
                      <input type="number" onWheel={e => e.currentTarget.blur()} value={form.engagement_type === "retainer" ? (form.monthly_value || "") : (form.amount || "")}
                        onChange={e => sf(form.engagement_type === "retainer" ? "monthly_value" : "amount", e.target.value)}
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
                    </div>
                  )}
                  {isAdmin && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Distribution Payout (₹)</label>
                      <input type="number" onWheel={e => e.currentTarget.blur()} value={form.distribution_payout || ""}
                        // Typing a figure pins it; auto-updates stop until reset
                        onChange={e => { sf("distribution_payout", e.target.value); sf("distribution_payout_manual", true); }}
                        placeholder="0"
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
                      {(() => {
                        const auto = editing ? autoPayout({ ...editing, engagement_type: form.engagement_type }, month) : 0;
                        return form.distribution_payout_manual ? (
                          <p className="text-[11px] text-amber-600 mt-1">
                            Set manually.{" "}
                            <button type="button" className="underline hover:text-amber-700"
                              onClick={() => { sf("distribution_payout_manual", false); sf("distribution_payout", auto); }}>
                              Use paid media plans instead{auto ? ` (${fmt(auto)})` : ""}
                            </button>
                          </p>
                        ) : (
                          <p className="text-[11px] text-emerald-600 mt-1">
                            Auto — total of pages marked Paid in Live Media Plans{form.engagement_type === "retainer" ? ` for ${monthLabel(month)}` : ""}. Type a figure to override.
                          </p>
                        );
                      })()}
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Status</label>
                    <select value={form.status || "active"} onChange={e => sf("status", e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500">
                      {["active", "paused", "churned", "prospect"].map(s => <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>)}
                    </select>
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Deliverables</label>
                    <input value={form.deliverables} onChange={e => sf("deliverables", e.target.value)} placeholder="e.g. 4 Reels/month"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
                  </div>
                </div>
              </section>

              {/* POC */}
              <section>
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">Point of Contact (Client Side)</p>
                <div className="grid grid-cols-2 gap-3">
                  {[
                    { label: "POC Name", key: "poc_name", placeholder: "Contact person" },
                    { label: "POC Role / Designation", key: "poc_role", placeholder: "e.g. Marketing Manager" },
                    { label: "POC Phone", key: "poc_phone", placeholder: "+91 98765 43210" },
                    { label: "POC Email", key: "poc_email", placeholder: "poc@client.com" },
                  ].map(({ label, key, placeholder }) => (
                    <div key={key}>
                      <label className="block text-xs font-medium text-slate-700 mb-1">{label}</label>
                      <input value={String((form as Record<string, unknown>)[key] || "")} onChange={e => sf(key, e.target.value)} placeholder={placeholder}
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
                    </div>
                  ))}
                </div>
              </section>

              {/* Account team */}
              <section>
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Account Team (Internal)</p>
                <div className="border border-slate-200 rounded-xl p-3 max-h-36 overflow-y-auto">
                  {members.map(m => (
                    <label key={m.id} className="flex items-center gap-2 py-1.5 cursor-pointer hover:bg-slate-50 rounded px-1">
                      <input type="checkbox" checked={(form.team_member_ids || []).includes(m.id)} onChange={() => toggleTeamMember(m.id)}
                        className="accent-violet-600 w-3.5 h-3.5 shrink-0" />
                      <span className="text-sm text-slate-800">{m.full_name}</span>
                      {m.designation && <span className="text-xs text-slate-400">· {m.designation}</span>}
                    </label>
                  ))}
                </div>
              </section>

              {/* Offerings */}
              <section>
                <button onClick={() => setOfferingOpen(v => !v)}
                  className="w-full flex items-center justify-between py-2 text-xs font-semibold text-slate-400 uppercase tracking-wider">
                  <span className="flex items-center gap-2"><Tag className="w-3.5 h-3.5" /> Offerings & Allocation ({(form.offerings || []).length} selected)</span>
                  {offeringOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>

                {offeringOpen && (
                  <div className="mt-2 space-y-3">
                    {/* Checklist */}
                    <div className="flex flex-wrap gap-2">
                      {OFFERINGS.map(svc => {
                        const checked = !!(form.offerings || []).find(o => o.service === svc);
                        return (
                          <button key={svc} onClick={() => toggleOffering(svc)}
                            className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${checked ? "bg-violet-600 text-white border-violet-600" : "border-slate-200 text-slate-600 hover:border-violet-400"}`}>
                            {checked ? "✓ " : ""}{svc}
                          </button>
                        );
                      })}
                      {/* Custom */}
                      {(form.offerings || []).filter(o => !OFFERINGS.includes(o.service)).map(o => (
                        <button key={o.service} onClick={() => toggleOffering(o.service)}
                          className="px-3 py-1.5 rounded-full text-xs font-medium border bg-violet-600 text-white border-violet-600">
                          ✓ {o.service}
                        </button>
                      ))}
                    </div>
                    {/* Add custom */}
                    <div className="flex gap-2">
                      <input value={customOffering} onChange={e => setCustomOffering(e.target.value)} placeholder="Add other offering…"
                        onKeyDown={e => e.key === "Enter" && addCustomOffering()}
                        className="flex-1 px-3 py-1.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
                      <button onClick={addCustomOffering} className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm text-slate-600">+ Add</button>
                    </div>

                    {/* Per-offering config */}
                    {(form.offerings || []).length > 0 && (
                      <div className="space-y-3 border border-slate-100 rounded-xl p-3">
                        {(form.offerings || []).map(o => (
                          <div key={o.service} className="bg-slate-50 rounded-xl p-3 space-y-2">
                            <div className="flex items-center justify-between">
                              <span className="text-sm font-semibold text-slate-800">{o.service}</span>
                              <div className="flex gap-1">
                                {[true, false].map(val => (
                                  <button key={String(val)} onClick={() => updateOffering(o.service, { in_house: val, responsible_type: "", responsible_id: "", responsible_name: "" })}
                                    className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${o.in_house === val ? (val ? "bg-blue-600 text-white" : "bg-amber-500 text-white") : "bg-white border border-slate-200 text-slate-500"}`}>
                                    {val ? "In-house" : "Outsourced"}
                                  </button>
                                ))}
                              </div>
                            </div>

                            {o.in_house ? (
                              <div>
                                <label className="block text-xs text-slate-500 mb-1">Responsible Team Member</label>
                                <select
                                  value={o.responsible_id || ""}
                                  onChange={e => {
                                    const m = members.find(x => x.id === e.target.value);
                                    updateOffering(o.service, { responsible_type: "member", responsible_id: e.target.value, responsible_name: m?.full_name || "" });
                                  }}
                                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-400">
                                  <option value="">Select team member</option>
                                  {members.map(m => <option key={m.id} value={m.id}>{m.full_name}{m.designation ? ` (${m.designation})` : ""}</option>)}
                                </select>
                                {o.responsible_id && (
                                  <div className="mt-2">
                                    <label className="block text-xs text-slate-500 mb-1">
                                      Effort on this client <span className="text-slate-400">(optional)</span>
                                    </label>
                                    <div className="relative w-32">
                                      <input type="number" min="0" max="100" onWheel={e => e.currentTarget.blur()}
                                        value={o.effort_pct ?? ""} placeholder="auto"
                                        onChange={e => updateOffering(o.service, {
                                          effort_pct: e.target.value === "" ? undefined : Math.max(0, Math.min(100, parseFloat(e.target.value) || 0)),
                                        })}
                                        className="w-full pr-7 pl-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-400" />
                                      <span className="absolute right-3 top-2.5 text-xs text-slate-400">%</span>
                                    </div>
                                    {memberSalaries[o.responsible_id] ? (
                                      <p className="text-xs text-slate-400 mt-1">
                                        <IndianRupee className="w-3 h-3 inline" />{memberSalaries[o.responsible_id].toLocaleString("en-IN")}/mo salary
                                        {" · "}
                                        {o.effort_pct
                                          ? `${o.effort_pct}% costed here`
                                          : `split evenly across ${memberClientCounts[o.responsible_id] || 1} client(s)`}
                                      </p>
                                    ) : (
                                      <p className="text-xs text-slate-400 mt-1">Leave blank to split their time evenly</p>
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="grid grid-cols-2 gap-2">
                                <div>
                                  <label className="block text-xs text-slate-500 mb-1">Vendor / Intern</label>
                                  <select
                                    value={o.responsible_id || ""}
                                    onChange={e => {
                                      const v = vendors.find(x => x.id === e.target.value);
                                      updateOffering(o.service, { responsible_type: v?.type === "intern" ? "intern" : "vendor", responsible_id: e.target.value, responsible_name: v?.name || "" });
                                    }}
                                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-400">
                                    <option value="">Select vendor / intern</option>
                                    {vendorList.length > 0 && <optgroup label="Vendors">{vendorList.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</optgroup>}
                                    {interns.length > 0 && <optgroup label="Interns">{interns.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</optgroup>}
                                  </select>
                                </div>
                                <div>
                                  <label className="block text-xs text-slate-500 mb-1">Monthly Cost (₹)</label>
                                  <input type="number" onWheel={e => e.currentTarget.blur()} value={o.outsource_cost || ""} placeholder="0"
                                    onChange={e => updateOffering(o.service, { outsource_cost: parseFloat(e.target.value) || 0 })}
                                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-400" />
                                </div>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Notes */}
              <section>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <textarea value={form.notes} onChange={e => sf("notes", e.target.value)} placeholder="Any additional notes…" rows={2}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500 resize-none" />
              </section>
            </div>

            <div className="flex gap-3 px-6 py-4 border-t border-slate-100 sticky bottom-0 bg-white">
              <button onClick={() => setShowForm(false)} className="flex-1 py-2.5 text-sm text-slate-600 hover:bg-slate-100 rounded-lg">Cancel</button>
              <button onClick={save} disabled={saving || !form.name.trim()}
                className="flex-1 py-2.5 text-sm bg-violet-600 text-white rounded-lg font-medium hover:bg-violet-700 disabled:opacity-50 flex items-center justify-center gap-2">
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                {saving ? "Saving…" : editing ? "Save Changes" : "Add Client"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


interface ProfitRow {
  client: ExtClient;
  revenue: number;
  totalCost: number;
  profit: number;
  margin: number;
  distribution: number;
  salaryCost: number;
  outsourcedCost: number;
}

interface ProfitTableProps {
  rows: ProfitRow[];
  month: string;
  members: Profile[];
  memberSalaries: Record<string, number>;
  effortShares: Record<string, Record<string, number>>;
}

function ProfitabilityTable({ rows, month, members, memberSalaries, effortShares }: ProfitTableProps) {
  const [view, setView] = useState<"client" | "employee">("client");
  const [sortKey, setSortKey] = useState<"name" | "revenue" | "profit" | "margin">("profit");

  const sorted = [...rows].sort((a, b) => {
    if (sortKey === "name") return a.client.name.localeCompare(b.client.name);
    if (sortKey === "revenue") return b.revenue - a.revenue;
    if (sortKey === "margin") return b.margin - a.margin;
    return b.profit - a.profit;
  });

  const t = rows.reduce((acc, r) => ({
    revenue: acc.revenue + r.revenue,
    salary: acc.salary + r.salaryCost,
    outsourced: acc.outsourced + r.outsourcedCost,
    distribution: acc.distribution + r.distribution,
    cost: acc.cost + r.totalCost,
    profit: acc.profit + r.profit,
  }), { revenue: 0, salary: 0, outsourced: 0, distribution: 0, cost: 0, profit: 0 });
  const totalMargin = t.revenue > 0 ? (t.profit / t.revenue) * 100 : 0;

  function marginCls(m: number) {
    if (m >= 50) return "text-emerald-700 bg-emerald-50";
    if (m >= 25) return "text-amber-700 bg-amber-50";
    return "text-rose-700 bg-rose-50";
  }

  return (
    <div className="flex-1 overflow-auto p-4 sm:p-6">
      <div className="max-w-7xl mx-auto space-y-4">
        {/* Summary */}
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
          {[
            { label: "Revenue", value: fmt(t.revenue), cls: "text-slate-900" },
            { label: "Salary Allocation", value: `−${fmt(Math.round(t.salary))}`, cls: "text-rose-600" },
            { label: "Freelancers / Vendors", value: `−${fmt(t.outsourced)}`, cls: "text-rose-600" },
            { label: "Distribution Payout", value: `−${fmt(t.distribution)}`, cls: "text-rose-600" },
            { label: "Total Profit", value: fmt(Math.round(t.profit)), cls: t.profit >= 0 ? "text-emerald-600" : "text-rose-600" },
            { label: "Blended Margin", value: `${totalMargin.toFixed(1)}%`, cls: totalMargin >= 25 ? "text-emerald-600" : "text-rose-600" },
          ].map(c => (
            <div key={c.label} className="bg-white rounded-xl p-3 border border-slate-200">
              <p className="text-xs text-slate-500">{c.label}</p>
              <p className={`text-lg font-bold mt-0.5 ${c.cls}`}>{c.value}</p>
            </div>
          ))}
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 flex-wrap gap-2">
            <div>
              <h2 className="font-semibold text-slate-900 text-sm">
                {view === "client" ? "Client Level Profitability" : "Team Utilisation & Billability"}
              </h2>
              <p className="text-xs text-slate-400">{monthLabel(month)} · {rows.length} client{rows.length === 1 ? "" : "s"}</p>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex gap-1 p-1 bg-slate-100 rounded-lg mr-1">
                {([["client", "Client-wise"], ["employee", "Employee-wise"]] as const).map(([k, label]) => (
                  <button key={k} onClick={() => setView(k)}
                    className={`px-3 py-1 rounded-md text-xs font-medium transition-all ${view === k ? "bg-white shadow text-violet-700" : "text-slate-500 hover:text-slate-700"}`}>
                    {label}
                  </button>
                ))}
              </div>
              <span className="text-xs text-slate-400">Sort by</span>
              {view === "client" && (
                <select value={sortKey} onChange={e => setSortKey(e.target.value as typeof sortKey)}
                  className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-violet-500">
                  <option value="profit">Profit</option>
                  <option value="margin">Margin %</option>
                  <option value="revenue">Revenue</option>
                  <option value="name">Name</option>
                </select>
              )}
            </div>
          </div>

          {rows.length === 0 ? (
            <div className="text-center py-16 text-slate-400 text-sm">
              <TrendingUp className="w-10 h-10 mx-auto mb-2 opacity-30" />
              No clients running in {monthLabel(month)}.
            </div>
          ) : view === "employee" ? (
            <EmployeeTable rows={rows} members={members} memberSalaries={memberSalaries} effortShares={effortShares} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/60">
                    <th className="text-left px-5 py-2.5 text-xs font-semibold text-slate-500 uppercase">Client</th>
                    <th className="text-left px-3 py-2.5 text-xs font-semibold text-slate-500 uppercase">Type</th>
                    <th className="text-right px-3 py-2.5 text-xs font-semibold text-slate-500 uppercase">Revenue</th>
                    <th className="text-right px-3 py-2.5 text-xs font-semibold text-slate-500 uppercase">Salary</th>
                    <th className="text-right px-3 py-2.5 text-xs font-semibold text-slate-500 uppercase">Freelance</th>
                    <th className="text-right px-3 py-2.5 text-xs font-semibold text-slate-500 uppercase">Distribution</th>
                    <th className="text-right px-3 py-2.5 text-xs font-semibold text-slate-500 uppercase">Total Cost</th>
                    <th className="text-right px-3 py-2.5 text-xs font-semibold text-slate-500 uppercase">Profit</th>
                    <th className="text-right px-5 py-2.5 text-xs font-semibold text-slate-500 uppercase">Margin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {sorted.map(r => (
                    <tr key={r.client.id} className="hover:bg-slate-50/50 transition-colors">
                      <td className="px-5 py-3">
                        <span className="font-medium text-slate-900">{r.client.name}</span>
                      </td>
                      <td className="px-3 py-3">
                        <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${r.client.engagement_type === "retainer" ? "bg-amber-100 text-amber-700" : "bg-blue-100 text-blue-700"}`}>
                          {r.client.engagement_type === "retainer" ? "Retainer" : "One-time"}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right font-semibold text-slate-900 tabular-nums">{fmt(r.revenue)}</td>
                      <td className="px-3 py-3 text-right text-slate-500 tabular-nums">{r.salaryCost > 0 ? `−${fmt(Math.round(r.salaryCost))}` : "—"}</td>
                      <td className="px-3 py-3 text-right text-slate-500 tabular-nums">{r.outsourcedCost > 0 ? `−${fmt(r.outsourcedCost)}` : "—"}</td>
                      <td className="px-3 py-3 text-right text-slate-500 tabular-nums">{r.distribution > 0 ? `−${fmt(r.distribution)}` : "—"}</td>
                      <td className="px-3 py-3 text-right font-medium text-rose-600 tabular-nums">{r.totalCost > 0 ? `−${fmt(Math.round(r.totalCost))}` : "—"}</td>
                      <td className={`px-3 py-3 text-right font-bold tabular-nums ${r.profit >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                        {fmt(Math.round(r.profit))}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold tabular-nums ${marginCls(r.margin)}`}>
                          {r.margin.toFixed(1)}%
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                    <td className="px-5 py-3 text-slate-900" colSpan={2}>Total</td>
                    <td className="px-3 py-3 text-right text-slate-900 tabular-nums">{fmt(t.revenue)}</td>
                    <td className="px-3 py-3 text-right text-slate-600 tabular-nums">−{fmt(Math.round(t.salary))}</td>
                    <td className="px-3 py-3 text-right text-slate-600 tabular-nums">−{fmt(t.outsourced)}</td>
                    <td className="px-3 py-3 text-right text-slate-600 tabular-nums">−{fmt(t.distribution)}</td>
                    <td className="px-3 py-3 text-right text-rose-600 tabular-nums">−{fmt(Math.round(t.cost))}</td>
                    <td className={`px-3 py-3 text-right tabular-nums ${t.profit >= 0 ? "text-emerald-700" : "text-rose-700"}`}>{fmt(Math.round(t.profit))}</td>
                    <td className="px-5 py-3 text-right tabular-nums">{totalMargin.toFixed(1)}%</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          <p className="px-5 py-3 text-xs text-slate-400 border-t border-slate-100">
            {view === "client"
              ? "Salary is each in-house owner's monthly payout split by the effort % set on their offerings — evenly where none is set. Freelance covers outsourced offerings; distribution is what goes out to creators and pages."
              : "Effort is what share of a person's month each client takes. Revenue credited splits a client's revenue across its delivery costs, so it reflects contribution rather than headcount. Ratio is revenue credited ÷ salary cost — above 1.0 means they are billing more than they cost."}
          </p>
        </div>
      </div>
    </div>
  );
}


function EmployeeTable({ rows, members, memberSalaries, effortShares }: {
  rows: ProfitRow[];
  members: Profile[];
  memberSalaries: Record<string, number>;
  effortShares: Record<string, Record<string, number>>;
}) {
  const byClient = new Map(rows.map(r => [r.client.id, r]));

  // One entry per person who has in-house work on a client running this month
  const people = Object.keys(effortShares).map(memberId => {
    const member = members.find(m => m.id === memberId);
    const salary = memberSalaries[memberId] || 0;
    const shares = effortShares[memberId] || {};

    const lines = Object.entries(shares)
      .filter(([clientId]) => byClient.has(clientId))
      .map(([clientId, fraction]) => {
        const r = byClient.get(clientId)!;
        const cost = salary * fraction;
        // Credit revenue in proportion to this person's share of what the
        // client costs to deliver — contribution, not headcount.
        const credited = r.totalCost > 0 ? r.revenue * (cost / r.totalCost) : 0;
        return { client: r.client, fraction, cost, credited };
      })
      .sort((a, b) => b.fraction - a.fraction);

    const cost = lines.reduce((s, l) => s + l.cost, 0);
    const credited = lines.reduce((s, l) => s + l.credited, 0);
    const allocated = lines.reduce((s, l) => s + l.fraction, 0);
    return {
      memberId,
      name: member?.full_name || "Unknown",
      designation: member?.designation,
      salary, lines, cost, credited, allocated,
      unallocated: Math.max(0, 1 - allocated),
      ratio: cost > 0 ? credited / cost : 0,
    };
  }).filter(p => p.lines.length > 0)
    .sort((a, b) => b.ratio - a.ratio);

  if (people.length === 0) {
    return (
      <div className="text-center py-16 text-slate-400 text-sm">
        <UserCircle className="w-10 h-10 mx-auto mb-2 opacity-30" />
        No team members are assigned to any client this month.
        <p className="text-xs mt-1">Assign owners under a client&apos;s offerings to see utilisation here.</p>
      </div>
    );
  }

  const t = people.reduce((a, p) => ({
    cost: a.cost + p.cost,
    credited: a.credited + p.credited,
  }), { cost: 0, credited: 0 });

  function ratioCls(r: number) {
    if (r >= 1.5) return "text-emerald-700 bg-emerald-50";
    if (r >= 1) return "text-amber-700 bg-amber-50";
    return "text-rose-700 bg-rose-50";
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-100 bg-slate-50/60">
            <th className="text-left px-5 py-2.5 text-xs font-semibold text-slate-500 uppercase">Team Member</th>
            <th className="text-left px-3 py-2.5 text-xs font-semibold text-slate-500 uppercase">Clients &amp; Effort</th>
            <th className="text-right px-3 py-2.5 text-xs font-semibold text-slate-500 uppercase">Salary</th>
            <th className="text-right px-3 py-2.5 text-xs font-semibold text-slate-500 uppercase">Cost Allocated</th>
            <th className="text-right px-3 py-2.5 text-xs font-semibold text-slate-500 uppercase">Revenue Credited</th>
            <th className="text-right px-5 py-2.5 text-xs font-semibold text-slate-500 uppercase">Ratio</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-50">
          {people.map(p => (
            <tr key={p.memberId} className="hover:bg-slate-50/50 transition-colors align-top">
              <td className="px-5 py-3">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-full bg-violet-100 flex items-center justify-center text-violet-700 font-bold text-xs shrink-0">
                    {p.name.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900 truncate">{p.name}</p>
                    {p.designation && <p className="text-xs text-slate-400 truncate">{p.designation}</p>}
                  </div>
                </div>
              </td>
              <td className="px-3 py-3">
                <div className="space-y-1">
                  {p.lines.map(l => (
                    <div key={l.client.id} className="flex items-center gap-2">
                      <div className="w-20 h-1.5 bg-slate-100 rounded-full overflow-hidden shrink-0">
                        <div className="h-full bg-violet-500 rounded-full" style={{ width: `${Math.round(l.fraction * 100)}%` }} />
                      </div>
                      <span className="text-xs text-slate-600 truncate max-w-[160px]">{l.client.name}</span>
                      <span className="text-xs font-medium text-slate-400 tabular-nums">{Math.round(l.fraction * 100)}%</span>
                    </div>
                  ))}
                  {p.unallocated > 0.005 && (
                    <div className="flex items-center gap-2">
                      <div className="w-20 h-1.5 bg-slate-100 rounded-full overflow-hidden shrink-0">
                        <div className="h-full bg-slate-300 rounded-full" style={{ width: `${Math.round(p.unallocated * 100)}%` }} />
                      </div>
                      <span className="text-xs text-slate-400 italic truncate">unallocated</span>
                      <span className="text-xs font-medium text-slate-400 tabular-nums">{Math.round(p.unallocated * 100)}%</span>
                    </div>
                  )}
                </div>
              </td>
              <td className="px-3 py-3 text-right text-slate-500 tabular-nums">
                {p.salary > 0 ? fmt(p.salary) : "—"}
                {p.salary > 0 && p.unallocated > 0.005 && (
                  <span className="block text-[11px] text-slate-400">
                    {Math.round(p.allocated * 100)}% costed
                  </span>
                )}
              </td>
              <td className="px-3 py-3 text-right font-medium text-rose-600 tabular-nums">{p.cost > 0 ? `−${fmt(Math.round(p.cost))}` : "—"}</td>
              <td className="px-3 py-3 text-right font-semibold text-emerald-700 tabular-nums">{fmt(Math.round(p.credited))}</td>
              <td className="px-5 py-3 text-right">
                <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold tabular-nums ${ratioCls(p.ratio)}`}>
                  {p.ratio.toFixed(2)}x
                </span>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold">
            <td className="px-5 py-3 text-slate-900" colSpan={3}>Total</td>
            <td className="px-3 py-3 text-right text-rose-600 tabular-nums">−{fmt(Math.round(t.cost))}</td>
            <td className="px-3 py-3 text-right text-emerald-700 tabular-nums">{fmt(Math.round(t.credited))}</td>
            <td className="px-5 py-3 text-right tabular-nums">{t.cost > 0 ? `${(t.credited / t.cost).toFixed(2)}x` : "—"}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function PaymentChip({ status, received, bill, showAmounts, onClick, size = "sm" }: {
  status: PayStatus;
  received: number;
  bill: number;
  showAmounts: boolean;
  onClick: (e: React.MouseEvent) => void;
  size?: "sm" | "md";
}) {
  const styles: Record<PayStatus, string> = {
    paid: "bg-emerald-100 text-emerald-700 border-emerald-200 hover:bg-emerald-200",
    partial: "bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100",
    due: "bg-white text-slate-500 border-slate-200 hover:border-amber-300 hover:text-amber-700",
  };
  const label = status === "paid" ? "Paid"
    : status === "partial" ? (showAmounts ? `Partial · ${fmt(received)} of ${fmt(bill)}` : "Partly paid")
    : "Payment due";
  return (
    <button type="button" onClick={onClick}
      title={showAmounts ? "Record a payment" : status === "paid" ? "Click to unmark" : "Mark payment received"}
      className={`inline-flex items-center gap-1 rounded-full font-medium border transition-colors ${size === "md" ? "px-3 py-1.5 text-xs" : "px-2 py-0.5 text-[11px]"} ${styles[status]}`}>
      <span className={`inline-flex items-center justify-center rounded ${size === "md" ? "w-3.5 h-3.5" : "w-3 h-3"} border ${status === "paid" ? "bg-emerald-600 border-emerald-600" : status === "partial" ? "bg-sky-500 border-sky-500" : "border-slate-300 bg-white"}`}>
        {status === "paid" && (
          <svg viewBox="0 0 12 12" className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path d="M2.5 6.5l2.5 2.5 4.5-5.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        {status === "partial" && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
      </span>
      {label}
    </button>
  );
}

function PaymentEditor({ clientName, monthName, bill, received, onSave, onClose }: {
  clientName: string;
  monthName: string;
  bill: number;
  received: number;
  onSave: (action: { full: true } | { amount: number } | { clear: true }) => void;
  onClose: () => void;
}) {
  // Entering "money just in" is how payments arrive, so that is the default;
  // the running total is shown alongside so the maths is visible.
  const [incoming, setIncoming] = useState("");
  const add = Number(incoming.replace(/[^0-9.]/g, "")) || 0;
  const after = Math.min(received + add, bill);
  const remaining = Math.max(bill - received, 0);

  return (
    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-slate-100">
          <p className="text-xs text-slate-400">Record payment · {monthName}</p>
          <h3 className="font-semibold text-slate-900">{clientName}</h3>
        </div>
        <div className="px-5 py-4 space-y-3">
          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              { label: "Billed", value: fmt(bill), cls: "text-slate-800" },
              { label: "Received", value: fmt(received), cls: "text-emerald-700" },
              { label: "Remaining", value: fmt(remaining), cls: remaining > 0 ? "text-rose-700" : "text-emerald-700" },
            ].map(t => (
              <div key={t.label} className="bg-slate-50 rounded-lg py-2">
                <p className="text-[11px] text-slate-500">{t.label}</p>
                <p className={`text-sm font-bold ${t.cls}`}>{t.value}</p>
              </div>
            ))}
          </div>
          {remaining > 0 && (
            <label className="block">
              <span className="block text-xs font-medium text-slate-600 mb-1">Amount just received (₹)</span>
              <input autoFocus inputMode="decimal" value={incoming} onChange={e => setIncoming(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter" && add > 0) onSave({ amount: received + add }); }}
                placeholder={String(remaining)}
                className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
              {add > 0 && (
                <span className="block text-[11px] text-slate-500 mt-1">
                  Total received becomes {fmt(after)}
                  {after >= bill ? " — paid in full" : ` · ${fmt(bill - after)} still due`}
                </span>
              )}
            </label>
          )}
        </div>
        <div className="flex flex-wrap gap-2 px-5 py-4 border-t border-slate-100">
          {received > 0 && (
            <button onClick={() => { if (confirm("Clear every payment recorded for this month?")) onSave({ clear: true }); }}
              className="px-3 py-2 text-xs text-rose-600 hover:bg-rose-50 rounded-lg">Clear</button>
          )}
          <div className="flex-1" />
          {remaining > 0 && (
            <button onClick={() => onSave({ full: true })}
              className="px-3 py-2 text-xs font-medium text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50">
              Mark fully paid
            </button>
          )}
          <button onClick={() => add > 0 ? onSave({ amount: received + add }) : onClose()}
            className="px-4 py-2 text-xs font-medium bg-violet-600 text-white rounded-lg hover:bg-violet-700">
            {add > 0 ? "Record" : "Close"}
          </button>
        </div>
      </div>
    </div>
  );
}
