-- Salary structure per employee, used to pre-fill Salary & Payouts each month.
--
-- Admin-only. salary_entries is readable by every signed-in user (its policy
-- is `using (true)`), so this table deliberately does not follow that pattern:
-- only admins can read or change it, and the server routes that create users
-- and pre-fill salaries use the service role.

create table if not exists salary_structures (
  user_id uuid primary key references profiles(id) on delete cascade,
  -- First month this structure applies, YYYY-MM
  effective_from text not null,

  -- Earnings (monthly)
  basic numeric not null default 0,
  hra numeric not null default 0,
  special_allowance numeric not null default 0,
  other_allowance numeric not null default 0,

  -- Employer contributions: a cost to the company, not paid to the employee
  employer_pf numeric not null default 0,
  employer_esi numeric not null default 0,

  -- Deductions from the employee's pay
  employee_pf numeric not null default 0,
  professional_tax numeric not null default 0,
  tds numeric not null default 0,
  employee_esi numeric not null default 0,
  other_deduction numeric not null default 0,

  notes text,
  updated_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table salary_structures enable row level security;
drop policy if exists "admins_manage_salary_structures" on salary_structures;
create policy "admins_manage_salary_structures" on salary_structures for all to authenticated
  using (exists (select 1 from profiles where id = auth.uid() and role = 'admin'))
  with check (exists (select 1 from profiles where id = auth.uid() and role = 'admin'));

-- Pre-filled entries keep amount = gross salary (what amount has meant so far)
-- and record take-home pay and the breakdown alongside it.
alter table salary_entries add column if not exists net_amount numeric;
alter table salary_entries add column if not exists breakdown jsonb;
alter table salary_entries add column if not exists auto_filled boolean not null default false;
