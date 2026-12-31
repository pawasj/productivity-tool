/**
 * Salary structure: one definition of the fields and the arithmetic, shared by
 * the add/edit forms, the server routes and the monthly pre-fill, so a figure
 * shown in one place can never disagree with another.
 */

export const EARNINGS = [
  { key: "basic", label: "Basic" },
  { key: "hra", label: "HRA" },
  { key: "special_allowance", label: "Special Allowance" },
  { key: "other_allowance", label: "Other Allowances" },
] as const;

export const DEDUCTIONS = [
  { key: "employee_pf", label: "PF (employee)" },
  { key: "professional_tax", label: "Professional Tax" },
  { key: "tds", label: "TDS / Income Tax" },
  { key: "employee_esi", label: "ESI (employee)" },
  { key: "other_deduction", label: "Other Deductions" },
] as const;

/** Paid by the company on top of salary — a cost, not take-home */
export const EMPLOYER = [
  { key: "employer_pf", label: "PF (employer)" },
  { key: "employer_esi", label: "ESI (employer)" },
] as const;

export type SalaryKey =
  | typeof EARNINGS[number]["key"]
  | typeof DEDUCTIONS[number]["key"]
  | typeof EMPLOYER[number]["key"];

export type SalaryAmounts = Record<SalaryKey, number>;

export interface SalaryStructure extends SalaryAmounts {
  user_id?: string;
  effective_from: string;
  notes?: string | null;
}

export const ALL_SALARY_KEYS: SalaryKey[] = [
  ...EARNINGS.map(f => f.key), ...DEDUCTIONS.map(f => f.key), ...EMPLOYER.map(f => f.key),
];

export function emptySalary(effectiveFrom: string): SalaryStructure {
  const s = { effective_from: effectiveFrom } as SalaryStructure;
  for (const k of ALL_SALARY_KEYS) s[k] = 0;
  return s;
}

const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? x : 0;
};

export function salaryTotals(s: Partial<SalaryAmounts>) {
  const gross = EARNINGS.reduce((a, f) => a + n(s[f.key]), 0);
  const deductions = DEDUCTIONS.reduce((a, f) => a + n(s[f.key]), 0);
  const employer = EMPLOYER.reduce((a, f) => a + n(s[f.key]), 0);
  return {
    gross,
    deductions,
    /** Take-home: what actually reaches the employee's bank */
    net: Math.max(gross - deductions, 0),
    /** Monthly cost to company */
    ctc: gross + employer,
  };
}

/** A structure is worth saving only once some earning has been entered */
export function hasSalary(s: Partial<SalaryAmounts> | null | undefined) {
  return !!s && salaryTotals(s).gross > 0;
}

/** Strip a form value down to clean numbers for the database */
export function toSalaryRow(s: Partial<SalaryStructure>) {
  const row: Record<string, unknown> = {
    effective_from: s.effective_from,
    notes: s.notes || null,
  };
  for (const k of ALL_SALARY_KEYS) row[k] = n(s[k]);
  return row;
}

/** Snapshot stored on each pre-filled salary entry, so history survives later raises */
export function salaryBreakdown(s: Partial<SalaryAmounts>) {
  const t = salaryTotals(s);
  const pick = (list: readonly { key: SalaryKey; label: string }[]) =>
    Object.fromEntries(list.filter(f => n(s[f.key]) > 0).map(f => [f.label, n(s[f.key])]));
  return {
    earnings: pick(EARNINGS),
    deductions: pick(DEDUCTIONS),
    employer: pick(EMPLOYER),
    gross: t.gross, net: t.net, ctc: t.ctc,
  };
}
