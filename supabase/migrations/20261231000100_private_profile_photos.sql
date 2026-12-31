-- Private profile photos. APPLY ONLY AFTER the application that serves signed
-- URLs is live: older builds use public object URLs, which stop working here.
-- Rollback: update storage.buckets set public = true where id = 'profile-photos';
create or replace function freeborn_private.can_view_photo_object(p_name text) returns boolean
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare v_owner uuid; v_me uuid := auth.uid();
begin
  if v_me is null or split_part(p_name,'/',1) !~ '^[0-9a-fA-F-]{36}$' then return false; end if;
  v_owner := split_part(p_name,'/',1)::uuid;
  if v_owner = v_me then return true; end if;  -- own objects: export and erasure
  if freeborn_private.is_account_suspended(v_me) or freeborn_private.is_account_suspended(v_owner) then return false; end if;
  -- Someone who blocked me is never visible. My own blocked list may still show them to me.
  if exists (select 1 from public.blocked_users b where b.blocker_id = v_owner and b.blocked_id = v_me) then return false; end if;
  if not exists (select 1 from public.profile_photos ph where ph.user_id = v_owner and ph.storage_path = p_name) then return false; end if;
  return freeborn_private.can_view_member(v_owner)
    or exists (select 1 from public.blocked_users b where b.blocker_id = v_me and b.blocked_id = v_owner)
    or exists (select 1 from public.matches m where (m.user_a = v_owner and m.user_b = v_me) or (m.user_a = v_me and m.user_b = v_owner))
    or exists (select 1 from public.message_requests r where (r.from_id = v_owner and r.to_id = v_me) or (r.from_id = v_me and r.to_id = v_owner))
    or exists (select 1 from public.user_swipes w where w.liker_id = v_owner and w.liked_id = v_me and w.action <> 'pass');
end $$;
revoke all on function freeborn_private.can_view_photo_object(text) from public, anon;
grant execute on function freeborn_private.can_view_photo_object(text) to authenticated, service_role;

update storage.buckets set public = false where id = 'profile-photos';
drop policy if exists "Public read profile photos" on storage.objects;
drop policy if exists "Members read permitted profile photos" on storage.objects;
create policy "Members read permitted profile photos" on storage.objects for select to authenticated
  using (bucket_id = 'profile-photos' and freeborn_private.can_view_photo_object(name));
-- Suspended members cannot upload or replace media. Deleting their own stays possible.
drop policy if exists freeborn_no_suspended_upload on storage.objects;
create policy freeborn_no_suspended_upload on storage.objects as restrictive for insert to authenticated
  with check ((select freeborn_private.viewer_allowed()));
drop policy if exists freeborn_no_suspended_update on storage.objects;
create policy freeborn_no_suspended_update on storage.objects as restrictive for update to authenticated
  using ((select freeborn_private.viewer_allowed()));
