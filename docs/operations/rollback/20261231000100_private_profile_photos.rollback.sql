-- Rollback of 20261231000100_private_profile_photos.
-- REQUIRED before (or immediately after) redeploying an application build that
-- predates #145: that build links public object URLs, which fail while the
-- bucket is private. It makes profile photos publicly readable again.
begin;
update storage.buckets set public = true where id = 'profile-photos';
drop policy if exists "Members read permitted profile photos" on storage.objects;
drop policy if exists "Public read profile photos" on storage.objects;
create policy "Public read profile photos" on storage.objects for select
  using (bucket_id = 'profile-photos');
drop policy if exists freeborn_no_suspended_upload on storage.objects;
drop policy if exists freeborn_no_suspended_update on storage.objects;
drop function if exists freeborn_private.can_view_photo_object(text);
commit;
