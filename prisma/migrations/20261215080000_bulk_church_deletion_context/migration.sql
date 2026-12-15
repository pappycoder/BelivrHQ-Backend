BEGIN;
-- AFTER-row cascades can run after multiple BEFORE-root triggers in one DELETE.
-- Keep each approved church context until transaction end, scoped to its own root.
CREATE FUNCTION public.belivrhq_deletion_church_context(church_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $context$
 SELECT EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.kind='church' AND d.target_id=church_key
  AND (d.id=current_setting('belivrhq.deletion_job',true) OR
   COALESCE(NULLIF(current_setting('belivrhq.deletion_church_jobs',true),''),'[]')::jsonb ? d.id))
$context$;
REVOKE ALL ON FUNCTION public.belivrhq_deletion_church_context(text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.belivrhq_church_cascade() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
DECLARE users_to_remove text[]; operation_id text;
BEGIN
 PERFORM public.belivrhq_deletion_assert_clear('church',OLD.id);
 SELECT COALESCE(array_agg(u),'{}') INTO users_to_remove FROM public.belivrhq_church_auth_ids(OLD.id) u;
 INSERT INTO public.account_deletions(id,kind,target_id,requested_by,state,approved_digest,finished_at)
 VALUES(gen_random_uuid()::text,'church',OLD.id,'database','complete','direct-database-delete',CURRENT_TIMESTAMP)
 ON CONFLICT(kind,target_id) DO NOTHING;
 SELECT id INTO operation_id FROM public.account_deletions WHERE kind='church' AND target_id=OLD.id;
 PERFORM set_config('belivrhq.deletion_job',operation_id,true);
 PERFORM set_config('belivrhq.deletion_church_jobs',(COALESCE(NULLIF(current_setting('belivrhq.deletion_church_jobs',true),''),'[]')::jsonb||jsonb_build_array(operation_id))::text,true);
 PERFORM set_config('belivrhq.deletion_auth_ids',to_jsonb(users_to_remove)::text,true);
 -- Remove attendance before member/context SET NULL actions can violate its checks.
 DELETE FROM public.attendance WHERE church_id=OLD.id;
 DELETE FROM public.cell_group_attendance WHERE cell_group_id IN (SELECT id FROM public.cell_groups WHERE church_id=OLD.id);
 DELETE FROM public.department_attendance WHERE department_id IN (SELECT id FROM public.departments WHERE church_id=OLD.id);
 -- Bulk cleanup keeps a large church deletion bounded. Auth metadata without FKs
 -- is included; missing auth.users rows are deliberately harmless.
 PERFORM public.belivrhq_delete_auth_children('church',OLD.id);
 DELETE FROM public.profiles WHERE church_id=OLD.id AND user_id=ANY(users_to_remove);
 IF to_regclass('auth.users') IS NOT NULL THEN EXECUTE 'DELETE FROM auth.users WHERE id::text=ANY($1)' USING users_to_remove; END IF;
 INSERT INTO public.account_deletions(id,kind,target_id,requested_by,state,approved_digest,finished_at) SELECT gen_random_uuid()::text,'auth_user',u,'database','complete','parent-church-deletion',CURRENT_TIMESTAMP FROM unnest(users_to_remove) u ON CONFLICT(kind,target_id) DO NOTHING;
 RETURN OLD;
END $fn$;

CREATE OR REPLACE FUNCTION public.belivrhq_deletion_write_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
DECLARE data jsonb; church_key text; user_key text; profile_key text; member_key text; fence text; context text:=current_setting('belivrhq.deletion_job',true);
BEGIN
 FOREACH data IN ARRAY CASE WHEN TG_OP='INSERT' THEN ARRAY[to_jsonb(NEW)] WHEN TG_OP='DELETE' THEN ARRAY[to_jsonb(OLD)] ELSE ARRAY[to_jsonb(OLD),to_jsonb(NEW)] END LOOP
  church_key:=public.belivrhq_deletion_row_church(TG_TABLE_NAME,data);
  IF church_key IS NOT NULL THEN
   -- Row locking serializes new writes with the approved start. Old repeatable-read
   -- snapshots cannot bypass the fence after the church row is touched at start.
   PERFORM id FROM public.churches WHERE id=church_key FOR KEY SHARE;
   SELECT id INTO fence FROM public.account_deletions WHERE kind='church' AND target_id=church_key;
   IF fence IS NOT NULL AND fence IS DISTINCT FROM context AND NOT public.belivrhq_deletion_church_context(church_key) THEN RAISE EXCEPTION 'This church is being permanently deleted'; END IF;
  END IF;
  user_key:=COALESCE(data->>'user_id',data->>'uploaded_by_user_id',data->>'requested_by');
  profile_key:=COALESCE(data->>'profile_id',data->>'assigned_to_id');
  IF TG_TABLE_NAME='profiles' THEN user_key:=COALESCE(data->>'user_id',data->>'uploaded_by_user_id',data->>'requested_by'); END IF;
  IF profile_key IS NOT NULL THEN SELECT user_id INTO user_key FROM public.profiles WHERE id=profile_key; END IF;
  IF TG_TABLE_NAME IN ('sermon_bookmarks','department_members','cell_group_members') THEN
   member_key:=data->>'member_id';SELECT user_id INTO user_key FROM public.profiles WHERE member_id=member_key;
  END IF;
  IF user_key IS NOT NULL THEN
   PERFORM id FROM public.profiles WHERE user_id=user_key FOR KEY SHARE;
   SELECT id INTO fence FROM public.account_deletions WHERE (kind='auth_user' AND target_id=user_key) OR (kind='church' AND state='cleaning' AND auth_ids @> ARRAY[user_key]);
   IF fence IS NOT NULL AND fence IS DISTINCT FROM context AND NOT public.belivrhq_deletion_church_context(church_key) THEN RAISE EXCEPTION 'This user account is being permanently deleted'; END IF;
  END IF;
 END LOOP;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;RETURN NEW;
END $fn$;

CREATE OR REPLACE FUNCTION log_audit_event()
RETURNS TRIGGER AS $$
DECLARE
  v_action TEXT;
  v_entity TEXT;
  v_entity_id TEXT;
  v_old JSONB;
  v_new JSONB;
  v_church_id TEXT;
BEGIN
  IF public.belivrhq_deletion_church_context(CASE WHEN TG_OP='DELETE' THEN OLD.church_id ELSE NEW.church_id END) THEN RETURN COALESCE(NEW,OLD); END IF;
  IF TG_OP = 'INSERT' THEN
    v_action := 'create';
    v_entity := TG_TABLE_NAME;
    v_entity_id := NEW.id;
    v_church_id := NEW.church_id;
    v_new := to_jsonb(NEW);
  ELSIF TG_OP = 'UPDATE' THEN
    v_action := 'update';
    v_entity := TG_TABLE_NAME;
    v_entity_id := NEW.id;
    v_church_id := NEW.church_id;
    v_old := to_jsonb(OLD);
    v_new := to_jsonb(NEW);
  ELSIF TG_OP = 'DELETE' THEN
    v_action := 'delete';
    v_entity := TG_TABLE_NAME;
    v_entity_id := OLD.id;
    v_church_id := OLD.church_id;
    v_old := to_jsonb(OLD);
  END IF;

  INSERT INTO audit_logs (id, church_id, action, entity, entity_id, old_values, new_values, created_at)
  VALUES (
    gen_random_uuid()::TEXT,
    v_church_id,
    v_action,
    v_entity,
    v_entity_id,
    v_old,
    v_new,
    NOW()
  );

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  ELSE
    RETURN NEW;
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp;

CREATE OR REPLACE FUNCTION sync_outbox_event()
RETURNS TRIGGER AS $$
DECLARE
  v_action TEXT;
  v_entity TEXT;
  v_entity_id TEXT;
  v_church_id TEXT;
  v_data JSONB;
BEGIN
  IF public.belivrhq_deletion_church_context(CASE WHEN TG_OP='DELETE' THEN OLD.church_id ELSE NEW.church_id END) THEN RETURN COALESCE(NEW,OLD); END IF;
  IF current_setting('app.sync_outbox.skip', true) = 'true' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_action := 'create';
    v_entity_id := NEW.id;
    v_church_id := NEW.church_id;
    v_data := to_jsonb(NEW);
  ELSIF TG_OP = 'UPDATE' THEN
    v_action := 'update';
    v_entity_id := NEW.id;
    v_church_id := NEW.church_id;
    v_data := to_jsonb(NEW);
  ELSIF TG_OP = 'DELETE' THEN
    v_action := 'delete';
    v_entity_id := OLD.id;
    v_church_id := OLD.church_id;
    v_data := to_jsonb(OLD);
  END IF;

  v_entity := CASE TG_TABLE_NAME
    WHEN 'members' THEN 'member'
    WHEN 'services' THEN 'service'
    WHEN 'attendance' THEN 'attendance'
    WHEN 'giving_categories' THEN 'givingCategory'
    WHEN 'transactions' THEN 'transaction'
    WHEN 'event_registrations' THEN 'eventRegistration'
    WHEN 'sermon_bookmarks' THEN 'sermonBookmark'
    WHEN 'life_events' THEN 'lifeEvent'
    WHEN 'visitors' THEN 'visitor'
    ELSE TG_TABLE_NAME
  END;

  INSERT INTO sync_queue (id, church_id, entity, entity_id, action, data, synced, created_at)
  VALUES (
    gen_random_uuid()::TEXT,
    v_church_id,
    v_entity,
    v_entity_id,
    v_action,
    v_data,
    FALSE,
    NOW()
  );

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  ELSE
    RETURN NEW;
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp;

COMMIT;
