-- Discontinuing an employee: they stay in the records (salary history, leaves,
-- documents) but can no longer sign in and stop being paid after they leave.
-- Deleting remains a separate, permanent action.

alter table profiles add column if not exists employment_status text not null default 'active';
alter table profiles drop constraint if exists profiles_employment_status_check;
alter table profiles add constraint profiles_employment_status_check
  check (employment_status in ('active', 'discontinued'));
alter table profiles add column if not exists exit_date date;
alter table profiles add column if not exists exit_reason text;

-- Extend the guard so only admins can change someone's employment status.
-- Same function as before, with the three new columns added to the HR list.
create or replace function guard_profile_changes() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  caller_role text;
begin
  if auth.uid() is null then
    return coalesce(new, old);
  end if;
  select role into caller_role from profiles where id = auth.uid();
  if caller_role = 'admin' then
    return coalesce(new, old);
  end if;

  if tg_op = 'DELETE' then
    raise exception 'Only admins can delete profiles';
  end if;

  if tg_op = 'INSERT' then
    if new.role is distinct from 'member'
       or jsonb_array_length(coalesce(to_jsonb(new.access_levels), '[]'::jsonb)) > 0 then
      raise exception 'New profiles start as members with no access';
    end if;
    return new;
  end if;

  -- UPDATE
  if new.id <> auth.uid() then
    raise exception 'You can only edit your own profile';
  end if;
  if new.role is distinct from old.role
     or to_jsonb(new.access_levels) is distinct from to_jsonb(old.access_levels)
     or new.reporting_manager_id is distinct from old.reporting_manager_id
     or new.locked_reporting_manager_id is distinct from old.locked_reporting_manager_id
     or new.locked_designation is distinct from old.locked_designation
     or new.locked_department is distinct from old.locked_department
     or new.employee_id is distinct from old.employee_id
     or new.employment_type is distinct from old.employment_type
     or new.employment_status is distinct from old.employment_status
     or new.exit_date is distinct from old.exit_date
     or new.exit_reason is distinct from old.exit_reason then
    raise exception 'Only admins can change roles, access or HR fields';
  end if;
  return new;
end $$;
