-- An organiser closes an event with private photographic evidence. Staff review gates real manual payouts.
create table public.event_completions (
  event_id uuid primary key references public.events(id) on delete restrict,
  organiser_id uuid not null references public.organisers(id) on delete restrict,
  submitted_by uuid not null references public.profiles(id),
  submitted_at timestamptz not null default now(),
  photo_paths text[] not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  review_note text,
  constraint completion_photo_count check (cardinality(photo_paths) between 1 and 5)
);
create index event_completions_organiser on public.event_completions(organiser_id);
alter table public.event_completions enable row level security;
revoke all on public.event_completions from public, anon, authenticated, service_role;
grant select on public.event_completions to authenticated, service_role;
create policy event_completions_owner_read on public.event_completions for select to authenticated
  using (exists (select 1 from public.organisers o where o.id = organiser_id and o.owner_id = (select auth.uid())) or public.is_staff());

create function public.submit_event_completion(p_event uuid, p_paths text[])
returns void language plpgsql security definer set search_path = '' as $$
declare ev public.events; actor uuid := auth.uid(); path text;
begin
  select * into ev from public.events where id = p_event for update;
  if actor is null or ev.id is null or not exists
    (select 1 from public.organisers o where o.id = ev.organiser_id and o.owner_id = actor)
    then raise exception 'You cannot complete this event.' using errcode = '42501'; end if;
  if ev.status not in ('published','ended') or coalesce(ev.ends_at, ev.starts_at) is null
    or coalesce(ev.ends_at, ev.starts_at) > now() then
    raise exception 'Wait until the event has finished.'; end if;
  if p_paths is null or cardinality(p_paths) not between 1 and 5 then
    raise exception 'Upload between one and five event photos.'; end if;
  foreach path in array p_paths loop
    if path is null or path !~ ('^event-completions/' || ev.id::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$') then
      raise exception 'Invalid event photo.'; end if;
    if not exists (select 1 from storage.objects where bucket_id = 'private-files' and name = path) then
      raise exception 'Upload the event photos before submitting.'; end if;
  end loop;
  if (select count(distinct path) from unnest(p_paths) path) <> cardinality(p_paths) then
    raise exception 'Choose distinct photos.'; end if;
  if exists (select 1 from public.event_completions where event_id = ev.id and status <> 'rejected') then
    raise exception 'This event has already been submitted for review.'; end if;
  insert into public.event_completions(event_id,organiser_id,submitted_by,photo_paths)
    values(ev.id,ev.organiser_id,actor,p_paths)
    on conflict (event_id) do update set submitted_by = actor, submitted_at = now(),
      photo_paths = excluded.photo_paths, status = 'pending', reviewed_by = null,
      reviewed_at = null, review_note = null;
  update public.events set status = 'ended' where id = ev.id and status = 'published';
  insert into public.audit_log(actor_id,action,entity,entity_id,after)
    values(actor,'event_completion_submitted','events',ev.id,jsonb_build_object('photo_count',cardinality(p_paths)));
end;
$$;

create function public.review_event_completion(p_event uuid, p_approved boolean, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare actor uuid := admin_private.require_staff(); completion public.event_completions;
begin
  if p_approved is null or (not p_approved and nullif(btrim(p_note),'') is null) then
    raise exception 'Enter a reason when rejecting event photos.'; end if;
  select * into completion from public.event_completions where event_id = p_event for update;
  if not found or completion.status <> 'pending' then raise exception 'No pending event completion.'; end if;
  if exists (select 1 from public.organisers where id = completion.organiser_id and owner_id = actor) then
    raise exception 'You cannot review your own event.' using errcode = '42501'; end if;
  update public.event_completions set status = case when p_approved then 'approved' else 'rejected' end,
    reviewed_by = actor, reviewed_at = now(), review_note = left(nullif(btrim(p_note),''),1000)
    where event_id = p_event;
  insert into public.audit_log(actor_id,action,entity,entity_id,after,reason)
    values(actor,case when p_approved then 'event_completion_approved' else 'event_completion_rejected' end,
      'events',p_event,jsonb_build_object('photo_count',cardinality(completion.photo_paths)),left(p_note,1000));
end;
$$;

-- Apply to the existing payout entry point, including event-wide transfers and overrides.
create function payout_private.require_confirmed_events(p_organiser uuid, p_event uuid, p_test boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_test then return; end if;
  if p_event is not null then
    if not exists (select 1 from public.event_completions c
      join public.events e on e.id = c.event_id
      where c.event_id = p_event and c.organiser_id = p_organiser
      and c.status = 'approved' and e.status = 'ended') then
      raise exception 'Event photos need staff approval before payout.'; end if;
  elsif exists (select 1 from payout_private.manual_buckets(p_organiser,false) b
      where b.available_paise > 0 and (b.event_id is null or not exists
        (select 1 from public.event_completions c
         join public.events e on e.id = c.event_id
         where c.event_id = b.event_id and c.organiser_id = p_organiser
           and c.status = 'approved' and e.status = 'ended'))) then
    raise exception 'All events in this payout need approved completion photos.';
  end if;
end;
$$;

-- The original function remains the single writer. Rename it and put a guarded wrapper at its original signature.
alter function payout_private.record_manual_payout(uuid,uuid,bigint,text,text,date,text,text,boolean,text)
  rename to record_manual_payout_before_completion;
create function payout_private.record_manual_payout(p_organiser uuid, p_event uuid, p_amount bigint,
  p_method text, p_reference text, p_paid_on date, p_note text, p_proof text, p_test boolean, p_override_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  perform admin_private.require_staff();
  perform payout_private.lock_earnings(p_organiser);
  perform payout_private.require_confirmed_events(p_organiser,p_event,p_test);
  return payout_private.record_manual_payout_before_completion(p_organiser,p_event,p_amount,
    p_method,p_reference,p_paid_on,p_note,p_proof,p_test,p_override_reason);
end;
$$;
create or replace function public.admin_record_manual_payout(p_organiser uuid,p_event uuid,p_amount bigint,p_method text,
  p_reference text,p_paid_on date,p_note text,p_proof text,p_test boolean,p_override_reason text)
returns uuid language sql security invoker set search_path = '' as $$
  select payout_private.record_manual_payout(p_organiser,p_event,p_amount,p_method,p_reference,p_paid_on,p_note,p_proof,p_test,p_override_reason);
$$;
revoke all on function public.submit_event_completion(uuid,text[]),public.review_event_completion(uuid,boolean,text),
  payout_private.require_confirmed_events(uuid,uuid,boolean),
  payout_private.record_manual_payout_before_completion(uuid,uuid,bigint,text,text,date,text,text,boolean,text),
  payout_private.record_manual_payout(uuid,uuid,bigint,text,text,date,text,text,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.submit_event_completion(uuid,text[]),public.review_event_completion(uuid,boolean,text) to authenticated;
grant execute on function payout_private.record_manual_payout(uuid,uuid,bigint,text,text,date,text,text,boolean,text) to authenticated;
