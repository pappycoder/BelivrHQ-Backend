BEGIN;
CREATE TABLE public.account_deletions (
 id text PRIMARY KEY,
 kind text NOT NULL CHECK(kind IN ('church','auth_user')),
 target_id text NOT NULL, requested_by text NOT NULL,
 state text NOT NULL DEFAULT 'cleaning' CHECK(state IN ('cleaning','complete')),
 approved_digest text NOT NULL, auth_ids text[] NOT NULL DEFAULT '{}', member_ids text[] NOT NULL DEFAULT '{}', created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 finished_at timestamp(3), UNIQUE(kind,target_id)
);
CREATE INDEX account_deletions_active_auth_ids_idx ON public.account_deletions USING gin(auth_ids) WHERE kind='church' AND state='cleaning';
CREATE INDEX account_deletions_active_targets_idx ON public.account_deletions(target_id) WHERE kind='church' AND state='cleaning';
ALTER TABLE public.account_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_deletions FROM PUBLIC,anon,authenticated;

-- Add the missing ownership edges and replace existing church edges with cascades.
DO $migration$
DECLARE t text; c record;
BEGIN
 FOREACH t IN ARRAY ARRAY['branches','church_configs','platform_subscriptions','subscription_payments','subscription_alert_keys','profiles','staff_invitation_reservations','roles','church_role_permissions','members','visitors','families','custom_field_definitions','intake_links','intake_submissions','services','attendance_sessions','attendance','giving_categories','transactions','recurring_giving','events','event_registrations','departments','cell_groups','messages','templates','broadcasts','email_messages','company_email_notifications','notifications','integration_accounts','integration_channels','sermons','sermon_bookmarks','media_assets','pastoral_notes','life_events','risk_scores','engagement_scores','appointments','asset_categories','assets','forms','form_submissions','sync_devices','sync_queue','offline_receipts','audit_logs','webhook_subscriptions','church_acquisition','church_usage_anchors','church_usage_ledger','church_upload_reservations','billing_mandates'] LOOP
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid=format('public.%I',t)::regclass
    AND contype='f' AND confrelid='public.churches'::regclass LOOP
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',t,c.conname);
  END LOOP;
  EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY(church_id) REFERENCES public.churches(id) ON DELETE CASCADE ON UPDATE CASCADE NOT VALID',t,t||'_church_id_fkey');
 END LOOP;
 -- Immediate RESTRICT checks can otherwise fire between two cascades in one church deletion.
 -- NO ACTION remains restrictive for ordinary deletes, checked at transaction end.
 FOR c IN SELECT conrelid::regclass AS rel,conname,pg_get_constraintdef(oid) AS def
   FROM pg_constraint WHERE contype='f' AND confdeltype='r'
   AND connamespace='public'::regnamespace LOOP
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',c.rel,c.conname);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s DEFERRABLE INITIALLY DEFERRED',c.rel,c.conname,
    regexp_replace(c.def,'ON DELETE RESTRICT','ON DELETE NO ACTION'));
 END LOOP;
END $migration$;
DO $edge$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.role_permissions'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.role_permissions'::regclass AND attname='role_id')]::smallint[] LOOP
  EXECUTE format('ALTER TABLE public.role_permissions DROP CONSTRAINT %I',k.conname);
 END LOOP;
 ALTER TABLE public.role_permissions ADD CONSTRAINT role_permissions_role_id_fkey FOREIGN KEY(role_id) REFERENCES public.roles(id) ON DELETE CASCADE ON UPDATE CASCADE;
END $edge$;
DO $edge$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.family_members'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.family_members'::regclass AND attname='family_id')]::smallint[] LOOP
  EXECUTE format('ALTER TABLE public.family_members DROP CONSTRAINT %I',k.conname);
 END LOOP;
 ALTER TABLE public.family_members ADD CONSTRAINT family_members_family_id_fkey FOREIGN KEY(family_id) REFERENCES public.families(id) ON DELETE CASCADE ON UPDATE CASCADE;
END $edge$;
DO $edge$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.event_ticket_tiers'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.event_ticket_tiers'::regclass AND attname='event_id')]::smallint[] LOOP
  EXECUTE format('ALTER TABLE public.event_ticket_tiers DROP CONSTRAINT %I',k.conname);
 END LOOP;
 ALTER TABLE public.event_ticket_tiers ADD CONSTRAINT event_ticket_tiers_event_id_fkey FOREIGN KEY(event_id) REFERENCES public.events(id) ON DELETE CASCADE ON UPDATE CASCADE;
END $edge$;
DO $edge$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.tickets'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.tickets'::regclass AND attname='event_id')]::smallint[] LOOP
  EXECUTE format('ALTER TABLE public.tickets DROP CONSTRAINT %I',k.conname);
 END LOOP;
 ALTER TABLE public.tickets ADD CONSTRAINT tickets_event_id_fkey FOREIGN KEY(event_id) REFERENCES public.events(id) ON DELETE CASCADE ON UPDATE CASCADE;
END $edge$;
DO $edge$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.event_registrations'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.event_registrations'::regclass AND attname='event_id')]::smallint[] LOOP
  EXECUTE format('ALTER TABLE public.event_registrations DROP CONSTRAINT %I',k.conname);
 END LOOP;
 ALTER TABLE public.event_registrations ADD CONSTRAINT event_registrations_event_id_fkey FOREIGN KEY(event_id) REFERENCES public.events(id) ON DELETE CASCADE ON UPDATE CASCADE;
END $edge$;
DO $edge$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.department_members'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.department_members'::regclass AND attname='department_id')]::smallint[] LOOP
  EXECUTE format('ALTER TABLE public.department_members DROP CONSTRAINT %I',k.conname);
 END LOOP;
 ALTER TABLE public.department_members ADD CONSTRAINT department_members_department_id_fkey FOREIGN KEY(department_id) REFERENCES public.departments(id) ON DELETE CASCADE ON UPDATE CASCADE;
END $edge$;
DO $edge$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.cell_group_members'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.cell_group_members'::regclass AND attname='cell_group_id')]::smallint[] LOOP
  EXECUTE format('ALTER TABLE public.cell_group_members DROP CONSTRAINT %I',k.conname);
 END LOOP;
 ALTER TABLE public.cell_group_members ADD CONSTRAINT cell_group_members_cell_group_id_fkey FOREIGN KEY(cell_group_id) REFERENCES public.cell_groups(id) ON DELETE CASCADE ON UPDATE CASCADE;
END $edge$;
DO $edge$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.form_submissions'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.form_submissions'::regclass AND attname='form_id')]::smallint[] LOOP
  EXECUTE format('ALTER TABLE public.form_submissions DROP CONSTRAINT %I',k.conname);
 END LOOP;
 ALTER TABLE public.form_submissions ADD CONSTRAINT form_submissions_form_id_fkey FOREIGN KEY(form_id) REFERENCES public.forms(id) ON DELETE CASCADE ON UPDATE CASCADE;
END $edge$;
DO $edge$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.webhook_deliveries'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.webhook_deliveries'::regclass AND attname='subscription_id')]::smallint[] LOOP
  EXECUTE format('ALTER TABLE public.webhook_deliveries DROP CONSTRAINT %I',k.conname);
 END LOOP;
 ALTER TABLE public.webhook_deliveries ADD CONSTRAINT webhook_deliveries_subscription_id_fkey FOREIGN KEY(subscription_id) REFERENCES public.webhook_subscriptions(id) ON DELETE CASCADE ON UPDATE CASCADE;
END $edge$;
DO $personal$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.notifications'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.notifications'::regclass AND attname='profile_id')]::smallint[] LOOP EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT %I',k.conname); END LOOP;
 ALTER TABLE public.notifications ADD CONSTRAINT notifications_profile_id_fkey FOREIGN KEY(profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
END $personal$;
DO $personal$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.email_recipients'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.email_recipients'::regclass AND attname='profile_id')]::smallint[] LOOP EXECUTE format('ALTER TABLE public.email_recipients DROP CONSTRAINT %I',k.conname); END LOOP;
 ALTER TABLE public.email_recipients ADD CONSTRAINT email_recipients_profile_id_fkey FOREIGN KEY(profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
END $personal$;
DO $personal$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.offline_receipts'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.offline_receipts'::regclass AND attname='profile_id')]::smallint[] LOOP EXECUTE format('ALTER TABLE public.offline_receipts DROP CONSTRAINT %I',k.conname); END LOOP;
 ALTER TABLE public.offline_receipts ADD CONSTRAINT offline_receipts_profile_id_fkey FOREIGN KEY(profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
END $personal$;
DO $personal$ DECLARE k record; BEGIN
 FOR k IN SELECT conname FROM pg_constraint WHERE conrelid='public.subscription_alert_keys'::regclass AND contype='f' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.subscription_alert_keys'::regclass AND attname='profile_id')]::smallint[] LOOP EXECUTE format('ALTER TABLE public.subscription_alert_keys DROP CONSTRAINT %I',k.conname); END LOOP;
 ALTER TABLE public.subscription_alert_keys ADD CONSTRAINT subscription_alert_keys_profile_id_fkey FOREIGN KEY(profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
END $personal$;
-- Reuse existing leading-column indexes; add only missing cascade lookup indexes.
DO $indexes$ DECLARE edge record; BEGIN
 FOR edge IN SELECT k.conrelid,k.conkey[1] AS column_n,c.relname,a.attname FROM pg_constraint k
 JOIN pg_class c ON c.oid=k.conrelid JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=k.conkey[1]
 WHERE k.contype='f' AND k.connamespace='public'::regnamespace AND k.confdeltype='c' AND array_length(k.conkey,1)=1 LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_index i WHERE i.indrelid=edge.conrelid AND i.indkey[0]=edge.column_n AND i.indisvalid AND i.indpred IS NULL) THEN
   EXECUTE format('CREATE INDEX %I ON %s(%I)',left(edge.relname||'_'||edge.attname||'_cascade_idx',63),edge.conrelid::regclass,edge.attname);
  END IF;
 END LOOP;
END $indexes$;
-- An identity used in another church is retained, even without a second login profile.
CREATE FUNCTION public.belivrhq_church_auth_ids(church_key text) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
 SELECT unnest(d.auth_ids) FROM public.account_deletions d WHERE d.kind='church' AND d.target_id=church_key AND d.state='cleaning'
 UNION
 SELECT p.user_id FROM public.profiles p WHERE p.church_id=church_key AND NOT EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.kind='church' AND d.target_id=church_key AND d.state='cleaning')
 AND NOT EXISTS(SELECT 1 FROM public.profiles other WHERE other.user_id=p.user_id AND other.church_id<>church_key)
 AND NOT EXISTS(SELECT 1 FROM public.audit_logs a WHERE a.user_id=p.user_id AND a.church_id<>church_key)
 AND NOT EXISTS(SELECT 1 FROM public.media_assets a WHERE a.uploaded_by_user_id=p.user_id AND a.church_id<>church_key)
 AND NOT EXISTS(SELECT 1 FROM public.church_upload_reservations a WHERE a.requested_by=p.user_id AND a.church_id<>church_key)
$fn$;

-- Scope expressions are generated from trusted catalogue identifiers, never browser SQL.
CREATE FUNCTION public.belivrhq_deletion_scope(kind text,target text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
DECLARE scope jsonb:='{}'; r record; parent text; child text; alias text; pred text; old_count int; pass int:=0;
BEGIN
 IF kind NOT IN ('church','auth_user') THEN RAISE EXCEPTION 'Unsupported deletion target'; END IF;
 IF kind='church' THEN
  scope:=jsonb_build_object('public.churches',jsonb_build_object('where','@row@.id=$1','effect','delete'));
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
   WHERE n.nspname='public' AND c.relkind='r' AND a.attname='church_id' AND NOT a.attisdropped LOOP
   IF NOT EXISTS(SELECT 1 FROM pg_constraint k WHERE k.conrelid=format('public.%I',r.relname)::regclass AND k.contype='f' AND k.confrelid='public.churches'::regclass AND k.confdeltype='c') THEN
    RAISE EXCEPTION 'Missing church ownership cascade for %',r.relname;
   END IF;
   scope:=scope||jsonb_build_object('public.'||r.relname,jsonb_build_object('where','@row@.church_id=$1','effect','delete'));
  END LOOP;
  IF to_regclass('auth.users') IS NOT NULL THEN
   scope:=scope||jsonb_build_object('auth.users',jsonb_build_object('where', '@row@.id::text IN (SELECT public.belivrhq_church_auth_ids($1))','effect','delete'));
  END IF;
 ELSE
  scope:=jsonb_build_object('public.profiles',jsonb_build_object('where','@row@.user_id=$1','effect','delete'));
  IF to_regclass('auth.users') IS NOT NULL THEN scope:=scope||jsonb_build_object('auth.users',jsonb_build_object('where','@row@.id::text=$1','effect','delete')); END IF;
  FOREACH child IN ARRAY ARRAY['sermon_bookmarks','department_members','cell_group_members'] LOOP
   scope:=scope||jsonb_build_object('public.'||child,jsonb_build_object('where','@row@.member_id IN (SELECT member_id FROM public.profiles WHERE user_id=$1 AND member_id IS NOT NULL UNION SELECT unnest(d.member_ids) FROM public.account_deletions d WHERE d.kind=''auth_user'' AND d.target_id=$1 AND d.state=''cleaning'')','effect','delete'));
  END LOOP;
 END IF;
 -- Include old provider rows keyed by user_id even where GoTrue has no FK.
 FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
  WHERE n.nspname='auth' AND c.relkind='r' AND a.attname='user_id' AND NOT a.attisdropped LOOP
  pred:=CASE WHEN kind='church' THEN '@row@.user_id::text IN (SELECT public.belivrhq_church_auth_ids($1))' ELSE '@row@.user_id::text=$1' END;
  scope:=scope||jsonb_build_object('auth.'||r.relname,jsonb_build_object('where',pred,'effect','delete'));
 END LOOP;
 LOOP
  old_count:=(SELECT count(*) FROM jsonb_object_keys(scope));pass:=pass+1;
  IF pass>32 THEN RAISE EXCEPTION 'Deletion ownership graph exceeds its bound'; END IF;
  FOR r IN SELECT k.oid,k.conrelid,k.confrelid,cn.nspname AS cs,ct.relname AS ct,pn.nspname AS ps,pt.relname AS pt,
    ca.attname AS ck,pa.attname AS pk FROM pg_constraint k
    JOIN pg_class ct ON ct.oid=k.conrelid JOIN pg_namespace cn ON cn.oid=ct.relnamespace
    JOIN pg_class pt ON pt.oid=k.confrelid JOIN pg_namespace pn ON pn.oid=pt.relnamespace
    JOIN pg_attribute ca ON ca.attrelid=k.conrelid AND ca.attnum=k.conkey[1]
    JOIN pg_attribute pa ON pa.attrelid=k.confrelid AND pa.attnum=k.confkey[1]
    WHERE k.contype='f' AND k.confdeltype='c' AND array_length(k.conkey,1)=1 AND cn.nspname IN ('public','auth') LOOP
   parent:=r.ps||'.'||r.pt;child:=r.cs||'.'||r.ct;
   IF scope ? parent AND NOT scope ? child THEN
    alias:='parent_'||r.oid;
    pred:=format('EXISTS(SELECT 1 FROM %I.%I %I WHERE (%s) AND %I.%I=@row@.%I)',r.ps,r.pt,alias,replace(scope->parent->>'where','@row@',quote_ident(alias)),alias,r.pk,r.ck);
    scope:=scope||jsonb_build_object(child,jsonb_build_object('where',pred,'effect','delete'));
   END IF;
  END LOOP;
  EXIT WHEN (SELECT count(*) FROM jsonb_object_keys(scope))=old_count;
 END LOOP;
 RETURN scope;
END $fn$;

CREATE FUNCTION public.belivrhq_deletion_storage(kind text,target text)
RETURNS TABLE(bucket text,path text,object_id text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
BEGIN
 IF to_regclass('storage.objects') IS NULL THEN
  IF kind='church' AND (EXISTS(SELECT 1 FROM public.media_assets WHERE church_id=target) OR EXISTS(SELECT 1 FROM public.church_upload_reservations WHERE church_id=target)) THEN RAISE EXCEPTION 'Storage inventory is unavailable'; END IF;
  RETURN;
 END IF;
 IF kind='church' THEN
  RETURN QUERY EXECUTE $q$SELECT o.bucket_id::text,o.name::text,o.id::text FROM storage.objects o WHERE
   (split_part(o.name,'/',1)=$1 OR split_part(o.name,'/',2)=$1) OR
   EXISTS(SELECT 1 FROM public.media_assets a WHERE a.church_id=$1 AND a.storage_bucket=o.bucket_id AND a.storage_path=o.name) OR
   EXISTS(SELECT 1 FROM public.church_upload_reservations r WHERE r.church_id=$1 AND r.bucket=o.bucket_id AND r.path=o.name) OR
   COALESCE(to_jsonb(o)->>'owner_id',to_jsonb(o)->>'owner') IN (SELECT public.belivrhq_church_auth_ids($1))
   ORDER BY o.bucket_id,o.name$q$ USING target;
 ELSE
  RETURN QUERY EXECUTE $q$SELECT o.bucket_id::text,o.name::text,o.id::text FROM storage.objects o
   WHERE COALESCE(to_jsonb(o)->>'owner_id',to_jsonb(o)->>'owner')=$1
   ORDER BY o.bucket_id,o.name$q$ USING target;
 END IF;
END $fn$;

-- Preview lists identities only, never provider credentials, message content or private fields.
CREATE FUNCTION public.belivrhq_deletion_preview(kind text,target text,verify_versions boolean DEFAULT true) RETURNS jsonb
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
  EXISTS(SELECT 1 FROM public.churches c WHERE c.id<>target AND (split_part(o.path,'/',1)=c.id OR split_part(o.path,'/',2)=c.id))) THEN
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

CREATE FUNCTION public.belivrhq_deletion_records(kind text,target text,qualified_table text,page_n int DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
DECLARE scope jsonb; keys text; rows jsonb; pred text;
BEGIN
 IF page_n<0 OR page_n>100000 THEN RAISE EXCEPTION 'Invalid preview page'; END IF;
 IF qualified_table='storage.objects' THEN
  SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO rows FROM (SELECT bucket,path,object_id FROM public.belivrhq_deletion_storage(kind,target) LIMIT 100 OFFSET page_n*100) x;
  RETURN rows;
 END IF;
 scope:=public.belivrhq_deletion_scope(kind,target);
 IF scope ? qualified_table THEN pred:=scope->qualified_table->>'where';
 ELSIF kind='auth_user' AND qualified_table IN ('public.audit_logs','public.media_assets','public.church_upload_reservations') THEN
  pred:=CASE qualified_table WHEN 'public.audit_logs' THEN '@row@.user_id=$1' WHEN 'public.media_assets' THEN '@row@.uploaded_by_user_id=$1' ELSE '@row@.requested_by=$1' END;
 ELSIF kind='auth_user' AND qualified_table='public.visitors' THEN
  pred:='@row@.assigned_to_id IN (SELECT id FROM public.profiles WHERE user_id=$1)';
 ELSE RAISE EXCEPTION 'Choose a table from this deletion preview'; END IF;
 SELECT string_agg(format('%L,CASE WHEN %L ~* ''password|secret|token|ciphertext|hash'' THEN to_jsonb(''[REDACTED]''::text) ELSE to_jsonb(t)->%L END',a.attname,a.attname,a.attname),',' ORDER BY a.attnum) INTO keys
  FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey) WHERE i.indrelid=qualified_table::regclass AND i.indisprimary;
 EXECUTE format('SELECT COALESCE(jsonb_agg(x.identity),''[]'') FROM (SELECT jsonb_build_object(%s) AS identity FROM %s t WHERE %s ORDER BY jsonb_build_object(%s)::text LIMIT 100 OFFSET $2) x',keys,qualified_table::regclass,replace(pred,'@row@','t'),keys) INTO rows USING target,page_n*100;
 RETURN rows;
END $fn$;
CREATE FUNCTION public.belivrhq_delete_auth_children(scope_kind text,user_key text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
DECLARE scope jsonb; pending text[]; table_key text; leaf text; pred text;
BEGIN
 scope:=public.belivrhq_deletion_scope(scope_kind,user_key);
 SELECT array_agg(key ORDER BY key) INTO pending FROM jsonb_each(scope) WHERE key LIKE 'auth.%' AND key<>'auth.users';
 WHILE COALESCE(array_length(pending,1),0)>0 LOOP
  leaf:=NULL;
  FOREACH table_key IN ARRAY pending LOOP
   IF NOT EXISTS(SELECT 1 FROM pg_constraint k WHERE k.contype='f' AND k.confrelid=table_key::regclass
      AND k.conrelid<>k.confrelid AND k.conrelid IN (SELECT x::regclass FROM unnest(pending) x)) THEN leaf:=table_key;EXIT;END IF;
  END LOOP;
  IF leaf IS NULL THEN RAISE EXCEPTION 'Provider identity dependencies require review'; END IF;
  pred:=replace(scope->leaf->>'where','@row@','t');
  EXECUTE format('DELETE FROM %s t WHERE %s',leaf::regclass,pred) USING user_key;
  pending:=array_remove(pending,leaf);
 END LOOP;
END $fn$;

-- Personal login data is distinct from church-owned directory and business history.
CREATE FUNCTION public.belivrhq_delete_personal_records(user_key text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
BEGIN
 PERFORM public.belivrhq_delete_auth_children('auth_user',user_key);
 DELETE FROM public.sermon_bookmarks WHERE member_id IN (SELECT member_id FROM public.profiles WHERE user_id=user_key UNION SELECT unnest(member_ids) FROM public.account_deletions WHERE kind='auth_user' AND target_id=user_key AND state='cleaning');
 DELETE FROM public.department_members WHERE member_id IN (SELECT member_id FROM public.profiles WHERE user_id=user_key UNION SELECT unnest(member_ids) FROM public.account_deletions WHERE kind='auth_user' AND target_id=user_key AND state='cleaning');
 DELETE FROM public.cell_group_members WHERE member_id IN (SELECT member_id FROM public.profiles WHERE user_id=user_key UNION SELECT unnest(member_ids) FROM public.account_deletions WHERE kind='auth_user' AND target_id=user_key AND state='cleaning');
 UPDATE public.audit_logs SET user_id=NULL WHERE user_id=user_key;
 UPDATE public.media_assets SET uploaded_by_user_id=NULL WHERE uploaded_by_user_id=user_key;
 UPDATE public.church_upload_reservations SET requested_by=NULL WHERE requested_by=user_key;
 DELETE FROM public.profiles WHERE user_id=user_key;
END $fn$;

CREATE FUNCTION public.belivrhq_deletion_assert_clear(kind text,target text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
DECLARE preview jsonb;
BEGIN
 preview:=public.belivrhq_deletion_preview(kind,target,false);
 IF jsonb_array_length(preview->'blockers')>0 THEN RAISE EXCEPTION 'Deletion has unresolved ownership or billing blockers'; END IF;
 IF (preview->>'storageObjects')::bigint>0 THEN RAISE EXCEPTION 'Delete the approved files through Storage API before final database deletion'; END IF;
 IF preview->>'waitUntil' IS NOT NULL THEN RAISE EXCEPTION 'Outstanding signed upload authorizations must expire before account deletion'; END IF;
END $fn$;

CREATE FUNCTION public.belivrhq_auth_user_cascade() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
BEGIN
 IF NOT (EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.id=current_setting('belivrhq.deletion_job',true) AND d.kind='church') AND
    COALESCE(NULLIF(current_setting('belivrhq.deletion_auth_ids',true),''),'[]')::jsonb ? OLD.id::text) THEN
  PERFORM id FROM public.profiles WHERE user_id=OLD.id::text FOR UPDATE;
  PERFORM public.belivrhq_deletion_assert_clear('auth_user',OLD.id::text);
  PERFORM public.belivrhq_delete_personal_records(OLD.id::text);
 END IF;
 INSERT INTO public.account_deletions(id,kind,target_id,requested_by,state,approved_digest,finished_at)
 VALUES(gen_random_uuid()::text,'auth_user',OLD.id::text,'database','complete','direct-database-delete',CURRENT_TIMESTAMP)
 ON CONFLICT(kind,target_id) DO NOTHING;
 RETURN OLD;
END $fn$;

CREATE FUNCTION public.belivrhq_church_cascade() RETURNS trigger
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
CREATE TRIGGER belivrhq_church_owned_delete BEFORE DELETE ON public.churches FOR EACH ROW EXECUTE FUNCTION public.belivrhq_church_cascade();
DO $trigger$ BEGIN
 IF to_regclass('auth.users') IS NOT NULL THEN EXECUTE 'CREATE TRIGGER belivrhq_auth_owned_delete BEFORE DELETE ON auth.users FOR EACH ROW EXECUTE FUNCTION public.belivrhq_auth_user_cascade()'; END IF;
END $trigger$;

-- Resolve the church for indirect owned rows without walking the full graph on every write.
CREATE FUNCTION public.belivrhq_deletion_row_church(table_key text,row_data jsonb) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
DECLARE parent_table text; parent_column text; result text;
BEGIN
 IF row_data ? 'church_id' THEN RETURN row_data->>'church_id'; END IF;
 IF table_key='churches' THEN RETURN row_data->>'id'; END IF;
 IF table_key IN ('profile_authenticators','verified_mfa_sessions') THEN SELECT church_id INTO result FROM public.profiles WHERE user_id=row_data->>'user_id';RETURN result; END IF;
 SELECT v.p,v.c INTO parent_table,parent_column FROM (VALUES
  ('role_permissions','roles','role_id'),('family_members','families','family_id'),
  ('event_ticket_tiers','events','event_id'),('tickets','events','event_id'),
  ('department_members','departments','department_id'),('cell_group_members','cell_groups','cell_group_id'),
  ('asset_maintenance','assets','asset_id'),('asset_depreciation','assets','asset_id'),('asset_loans','assets','asset_id'),('asset_scan_logs','assets','asset_id'),
  ('email_recipients','email_messages','message_id'),('broadcast_recipients','broadcasts','broadcast_id'),('webhook_deliveries','webhook_subscriptions','subscription_id')
 ) v(t,p,c) WHERE v.t=table_key;
 IF parent_table IS NOT NULL THEN EXECUTE format('SELECT church_id FROM public.%I WHERE id=$1',parent_table) INTO result USING row_data->>parent_column; END IF;
 RETURN result;
END $fn$;

CREATE FUNCTION public.belivrhq_deletion_write_fence() RETURNS trigger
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
   IF fence IS NOT NULL AND fence IS DISTINCT FROM context THEN RAISE EXCEPTION 'This church is being permanently deleted'; END IF;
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
   IF fence IS NOT NULL AND fence IS DISTINCT FROM context AND NOT EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.id=context AND d.kind='church' AND d.target_id=church_key) THEN RAISE EXCEPTION 'This user account is being permanently deleted'; END IF;
  END IF;
 END LOOP;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;RETURN NEW;
END $fn$;
DO $fences$ DECLARE t record; BEGIN
 FOR t IN SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'
  AND relname NOT IN ('_prisma_migrations','account_deletions','permissions','plan_usage_policies','acquisition_daily','billing_job_states') LOOP
  EXECUTE format('CREATE TRIGGER belivrhq_deletion_fence BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.belivrhq_deletion_write_fence()',t.relname);
 END LOOP;
END $fences$;
REVOKE DELETE ON public.churches FROM anon,authenticated;

CREATE FUNCTION public.belivrhq_storage_deletion_fenced() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
DECLARE church_key text; user_key text:=COALESCE(NULLIF(current_setting('request.jwt.claim.sub',true),''),NULLIF(current_setting('request.jwt.claims',true),'')::jsonb->>'sub');
BEGIN
 -- Serialize file writes with account freezing; an already-running upload must
 -- commit before the deletion inventory is checked, rather than appear afterward.
 IF current_setting('transaction_read_only')='off' THEN
 FOR church_key IN SELECT church_id FROM public.profiles WHERE user_id=user_key ORDER BY church_id LOOP
  PERFORM id FROM public.churches WHERE id=church_key FOR KEY SHARE;
 END LOOP;
 PERFORM id FROM public.profiles WHERE user_id=user_key FOR KEY SHARE;
 IF NOT FOUND AND to_regclass('auth.users') IS NOT NULL THEN
  EXECUTE 'SELECT id FROM auth.users WHERE id::text=$1 FOR KEY SHARE' USING user_key;
 END IF;
 END IF;
 RETURN EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.kind='auth_user' AND d.target_id=user_key)
  OR EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.kind='church' AND d.state='cleaning' AND d.auth_ids @> ARRAY[user_key])
  OR EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.kind='church' AND d.state='cleaning' AND d.target_id IN (SELECT church_id FROM public.profiles WHERE user_id=user_key));
END $fn$;
DO $storage_policy$ BEGIN
 IF to_regclass('storage.objects') IS NOT NULL THEN EXECUTE 'CREATE POLICY belivrhq_account_deletion_fence ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated USING (NOT public.belivrhq_storage_deletion_fenced()) WITH CHECK (NOT public.belivrhq_storage_deletion_fenced())';END IF;
END $storage_policy$;

CREATE FUNCTION public.belivrhq_deletion_start(kind text,target text,expected_digest text,operator_id text) RETURNS jsonb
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
  UPDATE public.profiles SET status='inactive',updated_at=CURRENT_TIMESTAMP WHERE church_id=target;
 ELSE
  UPDATE public.profiles SET status='inactive',updated_at=CURRENT_TIMESTAMP WHERE user_id=target;
 END IF;
 RETURN jsonb_build_object('id',operation_id,'kind',kind,'targetId',target,'state','cleaning','waitUntil',preview->'waitUntil');
END $fn$;

-- Large accounts progress through bounded, explicit owner-approved batches.
CREATE FUNCTION public.belivrhq_deletion_batch(operation_id text,batch_limit int DEFAULT 1000) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
DECLARE job public.account_deletions%ROWTYPE; preview jsonb; scope jsonb; pending text[]; leaf text; candidate text; n bigint; pred text; detached jsonb; column_key text;
BEGIN
 IF batch_limit<1 OR batch_limit>1000 THEN RAISE EXCEPTION 'Invalid deletion batch size'; END IF;
 SELECT * INTO job FROM public.account_deletions WHERE id=operation_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Deletion operation not found'; END IF;
 IF job.state='complete' THEN RETURN jsonb_build_object('id',job.id,'state','complete'); END IF;
 preview:=public.belivrhq_deletion_preview(job.kind,job.target_id,false);
 IF jsonb_array_length(preview->'blockers')>0 OR (preview->>'storageObjects')::bigint>0 OR preview->>'waitUntil' IS NOT NULL THEN RAISE EXCEPTION 'Finish approved Storage cleanup and upload expiry before deleting records'; END IF;
 scope:=public.belivrhq_deletion_scope(job.kind,job.target_id);
 SELECT x INTO detached FROM jsonb_array_elements(preview->'tables') x WHERE x->>'effect'='detach' AND (x->>'count')::bigint>0 ORDER BY x->>'table',x->>'column' LIMIT 1;
 IF detached IS NOT NULL THEN
  candidate:=detached->>'table';column_key:=detached->>'column';
  IF candidate='public.visitors' AND column_key='assigned_to_id' THEN pred:='t.assigned_to_id IN (SELECT id FROM public.profiles WHERE user_id=$1)';
  ELSIF (candidate,column_key) IN (('public.audit_logs','user_id'),('public.media_assets','uploaded_by_user_id'),('public.church_upload_reservations','requested_by')) THEN pred:=format('t.%I=$1',column_key);
  ELSE RAISE EXCEPTION 'Shared reference clearing requires review'; END IF;
  PERFORM set_config('belivrhq.deletion_job',job.id,true);
  EXECUTE format('UPDATE %s SET %I=NULL WHERE ctid IN (SELECT t.ctid FROM %s t WHERE %s LIMIT $2 FOR UPDATE)',candidate::regclass,column_key,candidate::regclass,pred) USING job.target_id,batch_limit;
  GET DIAGNOSTICS n=ROW_COUNT;
  RETURN public.belivrhq_deletion_preview(job.kind,job.target_id,false)||jsonb_build_object('id',job.id,'state','cleaning','detachedThisBatch',n,'table',candidate);
 END IF;
 SELECT array_agg(x->>'table'  ORDER BY x->>'table') INTO pending FROM jsonb_array_elements(preview->'tables') x WHERE x->>'effect'='delete' AND x->>'table'<>CASE job.kind WHEN 'church' THEN 'public.churches' ELSE 'auth.users' END;
 IF COALESCE(array_length(pending,1),0)=0 THEN RETURN preview||jsonb_build_object('id',job.id,'state','cleaning','deletedThisBatch',0); END IF;
 FOREACH candidate IN ARRAY pending LOOP
  IF candidate='auth.users' AND array_length(pending,1)>1 THEN CONTINUE; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_constraint k WHERE k.contype='f' AND k.confrelid=candidate::regclass AND k.conrelid<>k.confrelid
    AND k.conrelid IN (SELECT x::regclass FROM unnest(pending) x)) THEN leaf:=candidate;EXIT;END IF;
 END LOOP;
 IF leaf IS NULL THEN RAISE EXCEPTION 'Linked records require a dependency review before batched deletion'; END IF;
 PERFORM set_config('belivrhq.deletion_job',job.id,true);
 IF job.kind='church' THEN PERFORM set_config('belivrhq.deletion_auth_ids',to_jsonb(job.auth_ids)::text,true); END IF;
 pred:=replace(scope->leaf->>'where','@row@','t');
 EXECUTE format('DELETE FROM %s WHERE ctid IN (SELECT t.ctid FROM %s t WHERE %s LIMIT $2 FOR UPDATE)',leaf::regclass,leaf::regclass,pred) USING job.target_id,batch_limit;
 GET DIAGNOSTICS n=ROW_COUNT;
 SET CONSTRAINTS ALL IMMEDIATE;
 RETURN public.belivrhq_deletion_preview(job.kind,job.target_id,false)||jsonb_build_object('id',job.id,'state','cleaning','deletedThisBatch',n,'table',leaf);
END $fn$;

CREATE FUNCTION public.belivrhq_deletion_finish(operation_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET timezone='UTC' AS $fn$
#variable_conflict use_column
DECLARE job public.account_deletions%ROWTYPE; preview jsonb;
BEGIN
 SELECT * INTO job FROM public.account_deletions WHERE id=operation_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Deletion operation not found'; END IF;
 IF job.state='complete' THEN RETURN jsonb_build_object('id',job.id,'state','complete'); END IF;
 PERFORM set_config('belivrhq.deletion_job',job.id,true);
 PERFORM public.belivrhq_deletion_assert_clear(job.kind,job.target_id);
 preview:=public.belivrhq_deletion_preview(job.kind,job.target_id,false);
 IF (SELECT COALESCE(sum((x->>'count')::bigint),0) FROM jsonb_array_elements(preview->'tables') x)>1000 THEN RAISE EXCEPTION 'Delete remaining records in bounded batches before final confirmation'; END IF;
 IF job.kind='church' THEN
  DELETE FROM public.churches WHERE id=job.target_id;
 ELSE
  -- Cleanup remains valid when Auth was already removed outside this flow.
  PERFORM public.belivrhq_delete_personal_records(job.target_id);
  IF to_regclass('auth.users') IS NOT NULL THEN EXECUTE 'DELETE FROM auth.users WHERE id::text=$1' USING job.target_id; END IF;
 END IF;
 SET CONSTRAINTS ALL IMMEDIATE;
 INSERT INTO public.account_deletions(id,kind,target_id,requested_by,state,approved_digest,finished_at) SELECT gen_random_uuid()::text,'auth_user',u,'database','complete','parent-church-deletion',CURRENT_TIMESTAMP FROM unnest(job.auth_ids) u WHERE job.kind='church' ON CONFLICT(kind,target_id) DO NOTHING;
 UPDATE public.account_deletions SET state='complete',auth_ids='{}',member_ids='{}',finished_at=CURRENT_TIMESTAMP WHERE id=job.id;
 RETURN jsonb_build_object('id',job.id,'state','complete','kind',job.kind,'targetId',job.target_id);
END $fn$;


-- Root cascades must not recreate outbox/audit rows for a retiring church.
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
  IF EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.kind='church'
    AND d.target_id=CASE WHEN TG_OP='DELETE' THEN OLD.church_id ELSE NEW.church_id END
    AND d.id=current_setting('belivrhq.deletion_job',true)) THEN RETURN COALESCE(NEW,OLD); END IF;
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
  IF EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.kind='church'
    AND d.target_id=CASE WHEN TG_OP='DELETE' THEN OLD.church_id ELSE NEW.church_id END
    AND d.id=current_setting('belivrhq.deletion_job',true)) THEN RETURN COALESCE(NEW,OLD); END IF;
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

-- No client RPC may preview private records or invoke destructive procedures.
DO $acl$ DECLARE f record; BEGIN
 FOR f IN SELECT oid::regprocedure AS signature FROM pg_proc WHERE pronamespace='public'::regnamespace AND
  (proname LIKE 'belivrhq_deletion_%' OR proname IN ('belivrhq_auth_user_cascade','belivrhq_church_cascade','belivrhq_delete_personal_records','belivrhq_delete_auth_children','belivrhq_church_auth_ids','belivrhq_storage_deletion_fenced')) LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.signature);
 END LOOP;
END $acl$;
GRANT EXECUTE ON FUNCTION public.belivrhq_storage_deletion_fenced() TO authenticated;
COMMIT;
