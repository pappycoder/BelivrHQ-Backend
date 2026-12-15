-- Stop external charges at freeze and prefer recorded storage ownership to path hints.
CREATE OR REPLACE FUNCTION public.belivrhq_deletion_start(kind text,target text,expected_digest text,operator_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_variable
DECLARE preview jsonb; operation_id text:=gen_random_uuid()::text; church_key text;
BEGIN
 IF kind='church' THEN
  PERFORM id FROM public.churches WHERE id=target FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Church not found'; END IF;
 ELSE
  SELECT church_id INTO church_key FROM public.profiles WHERE user_id=target LIMIT 1;
  IF church_key IS NOT NULL THEN PERFORM id FROM public.churches WHERE id=church_key FOR KEY SHARE; END IF;
  PERFORM id FROM public.profiles WHERE user_id=target FOR UPDATE;
  IF NOT FOUND AND to_regclass('auth.users') IS NOT NULL THEN EXECUTE 'SELECT id FROM auth.users WHERE id::text=$1 FOR UPDATE' USING target; END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM public.account_deletions WHERE state='cleaning' AND (
  (kind='church' AND (target_id=target OR (account_deletions.kind='auth_user' AND target_id IN (SELECT user_id FROM public.profiles WHERE church_id=target)))) OR
  (kind='auth_user' AND (target_id=target OR (account_deletions.kind='church' AND target_id=church_key))))) THEN RAISE EXCEPTION 'A related deletion is already in progress'; END IF;
 preview:=public.belivrhq_deletion_preview(kind,target);
 IF preview->>'digest' IS DISTINCT FROM expected_digest THEN RAISE EXCEPTION 'Deletion preview changed. Review the records again'; END IF;
 IF jsonb_array_length(preview->'blockers')>0 THEN RAISE EXCEPTION 'Resolve the listed deletion blockers first'; END IF;
 INSERT INTO public.account_deletions(id,kind,target_id,requested_by,approved_digest,auth_ids,member_ids) VALUES(operation_id,kind,target,operator_id,expected_digest,CASE WHEN kind='church' THEN ARRAY(SELECT public.belivrhq_church_auth_ids(target)) ELSE ARRAY[target] END,ARRAY(SELECT member_id FROM public.profiles WHERE user_id=target AND member_id IS NOT NULL));
 PERFORM set_config('belivrhq.deletion_job',operation_id,true);
 IF kind='church' THEN
  UPDATE public.churches SET archived_at=COALESCE(archived_at,CURRENT_TIMESTAMP),updated_at=CURRENT_TIMESTAMP WHERE id=target;
  UPDATE public.billing_mandates SET enabled=false WHERE church_id=target;
  UPDATE public.recurring_giving SET is_active=false WHERE church_id=target;
  UPDATE public.profiles SET status='inactive',updated_at=CURRENT_TIMESTAMP WHERE church_id=target;
 ELSE
  UPDATE public.profiles SET status='inactive',updated_at=CURRENT_TIMESTAMP WHERE user_id=target;
 END IF;
 RETURN jsonb_build_object('id',operation_id,'kind',kind,'targetId',target,'state','cleaning','waitUntil',preview->'waitUntil');
END $fn$;

CREATE OR REPLACE FUNCTION public.belivrhq_deletion_storage(kind text,target text)
RETURNS TABLE(bucket text,path text,object_id text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
BEGIN
 IF to_regclass('storage.objects') IS NULL THEN
  IF kind='church' AND (EXISTS(SELECT 1 FROM public.media_assets WHERE church_id=target) OR EXISTS(SELECT 1 FROM public.church_upload_reservations WHERE church_id=target)) THEN RAISE EXCEPTION 'Storage inventory is unavailable'; END IF;
  RETURN;
 END IF;
 IF kind='church' THEN
  RETURN QUERY EXECUTE $q$SELECT o.bucket_id::text,o.name::text,o.id::text FROM storage.objects o WHERE
   EXISTS(SELECT 1 FROM public.media_assets a WHERE a.church_id=$1 AND a.storage_bucket=o.bucket_id AND a.storage_path=o.name) OR
   EXISTS(SELECT 1 FROM public.church_upload_reservations r WHERE r.church_id=$1 AND r.bucket=o.bucket_id AND r.path=o.name) OR
   (NOT EXISTS(SELECT 1 FROM public.media_assets a WHERE a.storage_bucket=o.bucket_id AND a.storage_path=o.name)
    AND NOT EXISTS(SELECT 1 FROM public.church_upload_reservations r WHERE r.bucket=o.bucket_id AND r.path=o.name)
    AND (
     COALESCE(to_jsonb(o)->>'owner_id',to_jsonb(o)->>'owner') IN (SELECT public.belivrhq_church_auth_ids($1)) OR
     ((split_part(o.name,'/',2)=$1 OR
       (split_part(o.name,'/',1)=$1 AND NOT EXISTS(SELECT 1 FROM public.churches c WHERE c.id=split_part(o.name,'/',2))))
      AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.user_id=COALESCE(to_jsonb(o)->>'owner_id',to_jsonb(o)->>'owner') AND p.church_id<>$1))
    ))
   ORDER BY o.bucket_id,o.name$q$ USING target;
 ELSE
  RETURN QUERY EXECUTE $q$SELECT o.bucket_id::text,o.name::text,o.id::text FROM storage.objects o
   WHERE COALESCE(to_jsonb(o)->>'owner_id',to_jsonb(o)->>'owner')=$1
   ORDER BY o.bucket_id,o.name$q$ USING target;
 END IF;
END $fn$;

CREATE OR REPLACE FUNCTION public.belivrhq_deletion_preview(kind text,target text,verify_versions boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
DECLARE scope jsonb; item record; r record; keys text; rows_n bigint; fingerprint text; tables jsonb:='[]'; blockers jsonb:='[]'; changes jsonb:='[]'; digest_parts text:=''; boundary bigint; parent text; child text; cp text; label text; storage_n bigint; wait_until timestamp; root_exists boolean;
BEGIN
 scope:=public.belivrhq_deletion_scope(kind,target);
 FOR item IN SELECT key,value FROM jsonb_each(scope) ORDER BY key LOOP
  SELECT string_agg(format('%L,to_jsonb(t)->%L',a.attname,a.attname),',' ORDER BY a.attnum) INTO keys
   FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey)
   WHERE i.indrelid=item.key::regclass AND i.indisprimary;
  IF keys IS NULL THEN RAISE EXCEPTION 'Deletion preview requires a primary key: %',item.key; END IF;
  IF verify_versions THEN
  EXECUTE format('SELECT count(*),md5(COALESCE(string_agg(jsonb_build_object(%s)::text||'':''||t.xmin::text,'','' ORDER BY jsonb_build_object(%s)::text),'''')) FROM %s t WHERE %s',keys,keys,item.key::regclass,replace(item.value->>'where','@row@','t')) INTO rows_n,fingerprint USING target;
  ELSE EXECUTE format('SELECT count(*) FROM %s t WHERE %s',item.key::regclass,replace(item.value->>'where','@row@','t')) INTO rows_n USING target;fingerprint:=''; END IF;
  digest_parts:=digest_parts||item.key||':'||rows_n||':'||fingerprint||';';
  IF rows_n>0 THEN tables:=tables||jsonb_build_array(jsonb_build_object('table',item.key,'effect','delete','count',rows_n)); END IF;
 END LOOP;
 -- Any referential effect outside a church's owned set is a blocker, including SET NULL.
 FOR r IN SELECT k.oid,k.confdeltype,cn.nspname AS cs,ct.relname AS ct,pn.nspname AS ps,pt.relname AS pt,ca.attname AS ck,pa.attname AS pk
  FROM pg_constraint k JOIN pg_class ct ON ct.oid=k.conrelid JOIN pg_namespace cn ON cn.oid=ct.relnamespace
  JOIN pg_class pt ON pt.oid=k.confrelid JOIN pg_namespace pn ON pn.oid=pt.relnamespace
  JOIN pg_attribute ca ON ca.attrelid=k.conrelid AND ca.attnum=k.conkey[1]
  JOIN pg_attribute pa ON pa.attrelid=k.confrelid AND pa.attnum=k.confkey[1]
  WHERE k.contype='f' AND array_length(k.conkey,1)=1 AND cn.nspname IN ('public','auth') LOOP
  parent:=r.ps||'.'||r.pt;child:=r.cs||'.'||r.ct;
  IF NOT scope ? parent THEN CONTINUE; END IF;
  cp:=CASE WHEN scope ? child THEN replace(scope->child->>'where','@row@','c') ELSE 'FALSE' END;
  EXECUTE format('SELECT count(*) FROM %I.%I c WHERE NOT (%s) AND EXISTS(SELECT 1 FROM %I.%I p WHERE (%s) AND p.%I=c.%I)',r.cs,r.ct,cp,r.ps,r.pt,replace(scope->parent->>'where','@row@','p'),r.pk,r.ck) INTO boundary USING target;
  IF boundary>0 THEN
   IF kind='auth_user' AND r.confdeltype='n' AND r.cs='public' THEN changes:=changes||jsonb_build_array(jsonb_build_object('table',child,'effect','detach','column',r.ck,'count',boundary));
   ELSE blockers:=blockers||jsonb_build_array(jsonb_build_object('table',child,'count',boundary,'reason','References records outside the approved ownership boundary')); END IF;
  END IF;
 END LOOP;
 IF kind='auth_user' THEN
  FOREACH child IN ARRAY ARRAY['audit_logs','media_assets','church_upload_reservations'] LOOP
   cp:=CASE child WHEN 'audit_logs' THEN 'user_id' WHEN 'media_assets' THEN 'uploaded_by_user_id' ELSE 'requested_by' END;
   EXECUTE format('SELECT count(*) FROM public.%I WHERE %I=$1',child,cp) INTO rows_n USING target;
   IF rows_n>0 THEN changes:=changes||jsonb_build_array(jsonb_build_object('table','public.'||child,'effect','detach','column',cp,'count',rows_n)); END IF;
  END LOOP;
 END IF;
 SELECT count(*) INTO storage_n FROM public.belivrhq_deletion_storage(kind,target);
 IF verify_versions THEN
  SELECT digest_parts||COALESCE(md5(string_agg(bucket||':'||path||':'||object_id,',' ORDER BY bucket,path,object_id)),'') INTO digest_parts FROM public.belivrhq_deletion_storage(kind,target);
 END IF;
 -- A user must not take church-owned media with them, even when provider ownership is old.
 IF kind='church' AND EXISTS(SELECT 1 FROM public.belivrhq_deletion_storage(kind,target) o WHERE
  EXISTS(SELECT 1 FROM public.media_assets a WHERE a.storage_bucket=o.bucket AND a.storage_path=o.path AND a.church_id<>target) OR
  EXISTS(SELECT 1 FROM public.church_upload_reservations u WHERE u.bucket=o.bucket AND u.path=o.path AND u.church_id<>target) OR
  (NOT EXISTS(SELECT 1 FROM public.media_assets a WHERE a.storage_bucket=o.bucket AND a.storage_path=o.path AND a.church_id=target)
   AND NOT EXISTS(SELECT 1 FROM public.church_upload_reservations u WHERE u.bucket=o.bucket AND u.path=o.path AND u.church_id=target)
   AND EXISTS(SELECT 1 FROM public.churches c WHERE c.id<>target AND
    (split_part(o.path,'/',2)=c.id OR
     (split_part(o.path,'/',1)=c.id AND NOT EXISTS(SELECT 1 FROM public.churches p WHERE p.id=split_part(o.path,'/',2))))))) THEN
  blockers:=blockers||jsonb_build_array(jsonb_build_object('reason','Storage ownership crosses into another church. Review shared identities before deletion'));
 END IF;
 IF kind='auth_user' AND EXISTS(SELECT 1 FROM public.belivrhq_deletion_storage(kind,target) o WHERE
  EXISTS(SELECT 1 FROM public.media_assets a WHERE a.storage_bucket=o.bucket AND a.storage_path=o.path) OR
  EXISTS(SELECT 1 FROM public.church_upload_reservations r WHERE r.bucket=o.bucket AND r.path=o.path) OR
  EXISTS(SELECT 1 FROM public.churches c WHERE (split_part(o.path,'/',1)=c.id OR split_part(o.path,'/',2)=c.id))) THEN
  blockers:=blockers||jsonb_build_array(jsonb_build_object('reason','Shared church files owned by this Auth identity must be reassigned through Storage before deleting the user'));
 END IF;
 IF kind='church' THEN
  SELECT max(expires_at) INTO wait_until FROM public.church_upload_reservations WHERE church_id=target AND expires_at>CURRENT_TIMESTAMP;
  IF EXISTS(SELECT 1 FROM public.billing_mandates WHERE church_id=target AND (attempt_reference IS NOT NULL OR state='processing')) OR EXISTS(SELECT 1 FROM public.subscription_payments WHERE church_id=target AND status='pending' AND checkout_closed_at IS NULL) THEN
   blockers:=blockers||jsonb_build_array(jsonb_build_object('reason','Resolve pending checkout or renewal attempts before starting church deletion'));
  END IF;
  SELECT name INTO label FROM public.churches WHERE id=target;root_exists:=FOUND;
 ELSE
  SELECT max(expires_at) INTO wait_until FROM public.church_upload_reservations WHERE requested_by=target AND expires_at>CURRENT_TIMESTAMP;
  SELECT concat_ws(' ',first_name,last_name) INTO label FROM public.profiles WHERE user_id=target LIMIT 1;
  IF to_regclass('auth.users') IS NOT NULL THEN EXECUTE 'SELECT EXISTS(SELECT 1 FROM auth.users WHERE id::text=$1)' INTO root_exists USING target; ELSE root_exists:=false; END IF;
  label:=COALESCE(NULLIF(label,''),'Auth user '||target);
 END IF;
 digest_parts:=digest_parts||changes::text||blockers::text||COALESCE(wait_until::text,'');
 RETURN jsonb_build_object('kind',kind,'targetId',target,'label',label,'rootExists',root_exists,'operationId',(SELECT d.id FROM public.account_deletions d WHERE d.kind=$1 AND d.target_id=$2),'tables',tables||changes,'storageObjects',storage_n,'waitUntil',wait_until AT TIME ZONE 'UTC','blockers',blockers,'digest',md5(digest_parts),'at',CURRENT_TIMESTAMP);
END $fn$;

-- Keep account erasure cascades; preserve paid history in ordinary event/tier management.
CREATE FUNCTION public.belivrhq_paid_event_delete_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
DECLARE event_key text; church_key text;
BEGIN
 IF TG_TABLE_NAME='events' THEN event_key:=OLD.id; church_key:=OLD.church_id;
 ELSE
  event_key:=OLD.event_id;
  SELECT church_id INTO church_key FROM public.events WHERE id=event_key FOR UPDATE;
  -- The parent event guard already authorized an event cascade.
  IF NOT FOUND THEN RETURN OLD; END IF;
 END IF;
 IF NOT COALESCE(public.belivrhq_deletion_church_context(church_key),false)
  AND EXISTS(SELECT 1 FROM public.tickets WHERE event_id=event_key
   AND (COALESCE(price_paid,0)>0 OR transaction_id IS NOT NULL OR payment_reference IS NOT NULL)) THEN
  RAISE EXCEPTION 'This event has paid tickets. Archive it or its ticket tier instead of deleting it' USING ERRCODE='23503';
 END IF;
 RETURN OLD;
END $fn$;
REVOKE ALL ON FUNCTION public.belivrhq_paid_event_delete_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER belivrhq_paid_event_delete_guard BEFORE DELETE ON public.events FOR EACH ROW EXECUTE FUNCTION public.belivrhq_paid_event_delete_guard();
CREATE TRIGGER belivrhq_paid_tier_delete_guard BEFORE DELETE ON public.event_ticket_tiers FOR EACH ROW EXECUTE FUNCTION public.belivrhq_paid_event_delete_guard();
