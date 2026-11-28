-- Fix forward for 20261128200000: on a shared front-desk device, every "who did it" column names the person
-- who switched in with their PIN, not the device. Found on the test project: an enrollment made on a device
-- recorded the device's own (nameless) account. Also refuses these writes from a locked device.

alter table public.enrollments alter column created_by set default public.acting_uid();
alter table public.sessions alter column created_by set default public.acting_uid();
alter table public.teachers alter column created_by set default public.acting_uid();
alter table public.teacher_pay_rules alter column created_by set default public.acting_uid();
alter table public.classes alter column created_by set default public.acting_uid();
alter table public.assistant_teachers alter column created_by set default public.acting_uid();

create trigger enrollments_acting_person before insert or update on public.enrollments
  for each row execute function public.require_acting_person();
create trigger sessions_acting_person before insert or update on public.sessions
  for each row execute function public.require_acting_person();
create trigger guardians_acting_person before insert or update or delete on public.guardians
  for each row execute function public.require_acting_person();

-- approve_session stamps approved_by with auth.uid(); name the acting person instead.
create function public.sessions_stamp_approver()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and new.approved_by is not null and new.approved_by is distinct from old.approved_by then
    new.approved_by := public.acting_uid();
  end if;
  return new;
end;
$$;
create trigger sessions_stamp_approver before update of approved_by on public.sessions
  for each row execute function public.sessions_stamp_approver();
revoke all on function public.sessions_stamp_approver() from public, anon, authenticated;
