"use client";

import { IndianRupee } from "lucide-react";
import MonthPicker from "@/components/ui/MonthPicker";
import {
  EARNINGS, DEDUCTIONS, EMPLOYER, salaryTotals,
  type SalaryStructure, type SalaryKey,
} from "@/lib/salary";

const fmt = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

interface Props {
  value: SalaryStructure;
  onChange: (next: SalaryStructure) => void;
}

/** Salary breakdown editor used when adding and editing team members */
export default function SalaryStructureFields({ value, onChange }: Props) {
  const t = salaryTotals(value);
  const set = (k: SalaryKey, raw: string) =>
    onChange({ ...value, [k]: Number(raw.replace(/[^0-9.]/g, "")) || 0 });

  const field = (f: { key: SalaryKey; label: string }) => (
    <label key={f.key} className="block">
      <span className="block text-[11px] text-slate-500 mb-0.5">{f.label}</span>
      <div className="relative">
        <span className="absolute left-2.5 top-2 text-xs text-slate-400">₹</span>
        <input inputMode="decimal" value={value[f.key] || ""} placeholder="0"
          onChange={e => set(f.key, e.target.value)}
          onWheel={e => e.currentTarget.blur()}
          className="w-full pl-6 pr-2 py-1.5 border border-slate-200 rounded-lg text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-500" />
      </div>
    </label>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <span className="block text-[11px] text-slate-500 mb-0.5">Applies from</span>
          <MonthPicker value={value.effective_from} onChange={m => onChange({ ...value, effective_from: m })} accent="focus:ring-emerald-500" />
        </div>
        <p className="text-[11px] text-slate-400 max-w-xs">
          Monthly amounts. Salary &amp; Payouts is filled from this every month starting here.
        </p>
      </div>

      <div>
        <p className="text-xs font-semibold text-slate-700 mb-2">Earnings</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{EARNINGS.map(field)}</div>
      </div>
      <div>
        <p className="text-xs font-semibold text-slate-700 mb-2">Deductions</p>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">{DEDUCTIONS.map(field)}</div>
      </div>
      <div>
        <p className="text-xs font-semibold text-slate-700 mb-0.5">Employer contributions</p>
        <p className="text-[11px] text-slate-400 mb-2">Paid by the company on top of salary — counted in cost, not take-home.</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{EMPLOYER.map(field)}</div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[
          { label: "Gross salary", value: t.gross, cls: "text-slate-900" },
          { label: "Deductions", value: -t.deductions, cls: "text-rose-600" },
          { label: "Net take-home", value: t.net, cls: "text-emerald-700" },
          { label: "Cost to company", value: t.ctc, cls: "text-violet-700" },
        ].map(x => (
          <div key={x.label} className="bg-slate-50 border border-slate-100 rounded-lg px-3 py-2">
            <p className="text-[11px] text-slate-500 flex items-center gap-1"><IndianRupee className="w-3 h-3" />{x.label}</p>
            <p className={`text-sm font-bold tabular-nums ${x.cls}`}>
              {x.value < 0 ? `−${fmt(-x.value)}` : fmt(x.value)}
            </p>
          </div>
        ))}
      </div>
      {t.deductions > t.gross && t.gross > 0 && (
        <p className="text-xs text-rose-600">Deductions are more than gross salary — check the figures.</p>
      )}
    </div>
  );
}
