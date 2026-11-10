"use client";

import { useState, useEffect, useRef } from "react";
import { createClient } from "@/lib/supabase";
import { X, Loader2, Plus, Briefcase, Sparkles, Check } from "lucide-react";
import MediaPlanUpload from "./MediaPlanUpload";
import MonthPicker from "@/components/ui/MonthPicker";

const supabase = createClient();

interface Deal {
  key: string;
  kind: "lead" | "brief";
  id: string;
  /** For a lead already linked to a brief */
  briefId?: string;
  name: string;
  engagement: "retainer" | "one_time";
  month: string;
  amount: number;
  vertical_id?: string | null;
}

const thisMonth = () => new Date().toISOString().slice(0, 7);
const toMonth = (v?: string | null) => (v ? String(v).slice(0, 7) : "");

interface Props {
  userId: string;
  onClose: () => void;
  onCreated: (briefId: string) => void;
}

export default function AddLivePlan({ userId, onClose, onCreated }: Props) {
  const [mode, setMode] = useState<"deal" | "new">("deal");
  const [deals, setDeals] = useState<Deal[]>([]);
  const [clients, setClients] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [dealKey, setDealKey] = useState("");
  const [form, setForm] = useState({ name: "", month: thisMonth(), amount: "", engagement: "one_time" as "retainer" | "one_time" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // The brief is created once and reused, so a retried upload never duplicates it
  const createdBrief = useRef<string | null>(null);

  useEffect(() => {
    (async () => {
      const [leadsRes, briefsRes, clientsRes] = await Promise.all([
        supabase.from("leads")
          .select("id, company_name, engagement_type, deal_value, monthly_value, deal_month, approved_at, vertical_id, brief_id")
          .eq("status", "approved").order("updated_at", { ascending: false }),
        supabase.from("client_briefs")
          .select("id, brand_name, engagement_type, total_budget, budget, retainer_start_month, created_at, updated_at, vertical_id, status")
          .in("status", ["approved", "live"]).order("updated_at", { ascending: false }),
        supabase.from("clients").select("id, name"),
      ]);
      const briefs: Deal[] = (briefsRes.data || []).map(b => ({
        key: `brief:${b.id}`, kind: "brief", id: b.id, name: b.brand_name,
        engagement: b.engagement_type === "retainer" ? "retainer" : "one_time",
        month: toMonth(b.retainer_start_month) || toMonth(b.updated_at) || thisMonth(),
        amount: Number(b.total_budget || b.budget || 0),
        vertical_id: b.vertical_id,
      }));
      const briefIds = new Set(briefs.map(b => b.id));
      const leads: Deal[] = (leadsRes.data || [])
        // A lead whose brief is already listed would appear twice
        .filter(l => !(l.brief_id && briefIds.has(l.brief_id)))
        .map(l => {
          const retainer = l.engagement_type === "retainer";
          return {
            key: `lead:${l.id}`, kind: "lead" as const, id: l.id, briefId: l.brief_id || undefined,
            name: l.company_name,
            engagement: retainer ? "retainer" as const : "one_time" as const,
            month: toMonth(l.deal_month) || toMonth(l.approved_at) || thisMonth(),
            amount: Number((retainer ? l.monthly_value : l.deal_value) || l.deal_value || 0),
            vertical_id: l.vertical_id,
          };
        });
      setDeals([...leads, ...briefs].sort((a, b) => a.name.localeCompare(b.name)));
      setClients(clientsRes.data || []);
      setLoading(false);
    })();
  }, []);

  function pick(key: string) {
    setDealKey(key);
    createdBrief.current = null;
    const d = deals.find(x => x.key === key);
    if (d) setForm({ name: d.name, month: d.month, amount: d.amount ? String(d.amount) : "", engagement: d.engagement });
  }

  const deal = deals.find(d => d.key === dealKey);
  const ready = mode === "deal" ? Boolean(deal) && Boolean(form.month) : Boolean(form.name.trim()) && Boolean(form.month);
  const amount = Number(form.amount.replace(/[^0-9.]/g, "")) || 0;
  const clientId = () => clients.find(c => c.name.trim().toLowerCase() === form.name.trim().toLowerCase())?.id || null;

  /** Find or create the brief the plan hangs on */
  async function ensureBrief(): Promise<string | null> {
    setError("");
    if (createdBrief.current) return createdBrief.current;
    const existing = mode === "deal" && deal
      ? (deal.kind === "brief" ? deal.id : deal.briefId) : undefined;
    if (existing) { createdBrief.current = existing; return existing; }
    if (!form.name.trim()) { setError("Enter a client name."); return null; }

    const { data, error } = await supabase.from("client_briefs").insert({
      brand_name: form.name.trim(),
      engagement_type: form.engagement,
      budget: amount, total_budget: amount,
      // Created from Live Media Plans, so it is already running
      status: "live",
      source: "live_plans",
      created_by: userId,
      vertical_id: deal?.vertical_id || null,
      retainer_start_month: form.engagement === "retainer" ? form.month : null,
    }).select("id").single();
    if (error || !data) { setError(`Couldn't create the campaign: ${error?.message}`); return null; }
    createdBrief.current = data.id;
    // Keep the pipeline lead pointing at its campaign
    if (mode === "deal" && deal?.kind === "lead") {
      await supabase.from("leads").update({ brief_id: data.id }).eq("id", deal.id);
    }
    return data.id;
  }

  const meta = () => ({ month: form.month, client_id: clientId(), total_budget: amount || null });

  async function createEmpty() {
    setSaving(true);
    const briefId = await ensureBrief();
    if (!briefId) { setSaving(false); return; }
    const { error } = await supabase.from("media_plans").insert({
      brief_id: briefId, source: "manual", ...meta(),
      plan_notes: "Created in Live Media Plans",
    });
    setSaving(false);
    if (error) { setError(`Couldn't create the plan: ${error.message}`); return; }
    onCreated(briefId);
  }

  const input = "w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500";

  return (
    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-lg max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <h3 className="font-semibold text-slate-900">Add Live Media Plan</h3>
          <button onClick={onClose} aria-label="Close"><X className="w-4 h-4 text-slate-400" /></button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-2">
            {([
              ["deal", "From approved deal", Briefcase],
              ["new", "New client", Sparkles],
            ] as const).map(([k, label, Icon]) => (
              <button key={k} type="button" onClick={() => { setMode(k); setDealKey(""); createdBrief.current = null; setError(""); if (k === "new") setForm({ name: "", month: thisMonth(), amount: "", engagement: "one_time" }); }}
                className={`flex items-center justify-center gap-2 py-2.5 rounded-xl border text-sm font-medium transition-colors ${mode === k ? "bg-emerald-50 border-emerald-300 text-emerald-800" : "border-slate-200 text-slate-600 hover:border-slate-300"}`}>
                <Icon className="w-4 h-4" /> {label}
              </button>
            ))}
          </div>

          {mode === "deal" && (
            <label className="block">
              <span className="block text-xs font-medium text-slate-600 mb-1">Approved deal</span>
              {loading ? (
                <div className="flex items-center gap-2 text-sm text-slate-400 py-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
              ) : deals.length === 0 ? (
                <p className="text-sm text-slate-400 py-2">No approved deals in the Sales Pipeline yet — use New client instead.</p>
              ) : (
                <select value={dealKey} onChange={e => pick(e.target.value)} className={`${input} bg-white`}>
                  <option value="">Select a deal…</option>
                  {deals.map(d => (
                    <option key={d.key} value={d.key}>
                      {d.name} · {d.engagement === "retainer" ? "Retainer" : "One-time"}{d.kind === "brief" ? " · campaign" : ""}
                    </option>
                  ))}
                </select>
              )}
              {deal && <span className="block text-[11px] text-slate-400 mt-1">Month and amount filled from the deal — adjust if needed.</span>}
            </label>
          )}

          {(mode === "new" || deal) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block sm:col-span-2">
                <span className="block text-xs font-medium text-slate-600 mb-1">Client *</span>
                <input value={form.name} onChange={e => { setForm(f => ({ ...f, name: e.target.value })); createdBrief.current = null; }}
                  disabled={mode === "deal"} list="live-plan-clients" placeholder="Client or brand name"
                  className={`${input} disabled:bg-slate-50`} />
                <datalist id="live-plan-clients">{clients.map(c => <option key={c.id} value={c.name} />)}</datalist>
              </label>
              <div>
                <span className="block text-xs font-medium text-slate-600 mb-1">Month *</span>
                <MonthPicker value={form.month} onChange={m => setForm(f => ({ ...f, month: m }))} accent="focus:ring-emerald-500" />
              </div>
              <label className="block">
                <span className="block text-xs font-medium text-slate-600 mb-1">Campaign value (₹)</span>
                <input inputMode="decimal" value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))}
                  placeholder="0" className={input} />
              </label>
              {mode === "new" && (
                <div className="sm:col-span-2 flex gap-2">
                  {(["one_time", "retainer"] as const).map(t => (
                    <button key={t} type="button" onClick={() => setForm(f => ({ ...f, engagement: t }))}
                      className={`flex-1 py-2 rounded-lg text-xs font-medium border ${form.engagement === t ? "bg-slate-800 text-white border-slate-800" : "border-slate-200 text-slate-600"}`}>
                      {t === "retainer" ? "Retainer" : "One-time"}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {error && <p className="text-sm text-rose-600">{error}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2 px-5 py-4 border-t border-slate-100">
          <button onClick={createEmpty} disabled={!ready || saving}
            title="Create the plan now and add pages one by one"
            className="flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium border border-slate-200 rounded-xl text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Start empty
          </button>
          <div className="flex-1" />
          <MediaPlanUpload ensureBrief={ensureBrief} planMeta={meta} disabled={!ready}
            label="Upload Excel plan"
            onSaved={() => { if (createdBrief.current) onCreated(createdBrief.current); }} />
        </div>
        {!ready && (
          <p className="px-5 pb-4 -mt-2 text-[11px] text-slate-400 flex items-center gap-1">
            <Check className="w-3 h-3" /> {mode === "deal" ? "Pick a deal" : "Enter the client"} and month to continue
          </p>
        )}
      </div>
    </div>
  );
}
