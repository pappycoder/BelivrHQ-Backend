-- Retained records (including archives), durable monthly usage, and upload reservations.
BEGIN;
SET LOCAL TIME ZONE 'UTC';
CREATE TABLE plan_usage_policies (resource TEXT PRIMARY KEY, definition JSONB NOT NULL);
CREATE TABLE church_usage_anchors (church_id TEXT PRIMARY KEY REFERENCES churches(id) ON DELETE CASCADE, anchor TIMESTAMP(3) NOT NULL);
CREATE TABLE church_usage_ledger (
 church_id TEXT NOT NULL REFERENCES churches(id) ON DELETE CASCADE,
 resource TEXT NOT NULL, entity_id TEXT NOT NULL, period_start TIMESTAMP(3) NOT NULL,
 quantity BIGINT NOT NULL CHECK(quantity>=0), PRIMARY KEY(church_id,resource,entity_id)
);
CREATE INDEX church_usage_ledger_period ON church_usage_ledger(church_id,resource,period_start);
CREATE TABLE church_upload_reservations (
 id TEXT PRIMARY KEY, church_id TEXT NOT NULL REFERENCES churches(id) ON DELETE CASCADE,
 bytes BIGINT NOT NULL CHECK(bytes>0), bucket TEXT NOT NULL, path TEXT NOT NULL,
 expires_at TIMESTAMP(3) NOT NULL, created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX church_upload_reservations_church ON church_upload_reservations(church_id);
ALTER TABLE plan_usage_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE church_usage_anchors ENABLE ROW LEVEL SECURITY;
ALTER TABLE church_usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE church_upload_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plan_usage_policies,church_usage_anchors,church_usage_ledger,church_upload_reservations FROM PUBLIC,anon,authenticated;
INSERT INTO plan_usage_policies(resource,definition) VALUES
('members','{"key": "members", "label": "Members", "group": "People", "table": "members", "feature": null, "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 100, "community": 300, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('visitors','{"key": "visitors", "label": "Visitors", "group": "People", "table": "visitors", "feature": null, "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 100, "community": 500, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('families','{"key": "families", "label": "Families / households", "group": "People", "table": "families", "feature": null, "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 100, "community": 300, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('staff','{"key": "staff", "label": "Staff accounts", "group": "People", "table": "profiles", "feature": null, "kind": "records", "predicate": "cardinality(role)>0", "amount": "1", "limits": {"essentials": 2, "community": 5, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('locations','{"key": "locations", "label": "Locations", "group": "Church setup", "table": "branches", "feature": null, "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 1, "community": 1, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('services','{"key": "services", "label": "Service schedules", "group": "Church setup", "table": "services", "feature": null, "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 5, "community": 15, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('custom_fields','{"key": "custom_fields", "label": "Custom member fields", "group": "Church setup", "table": "custom_field_definitions", "feature": null, "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 5, "community": 15, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('giving_categories','{"key": "giving_categories", "label": "Giving categories", "group": "Giving", "table": "giving_categories", "feature": "giving", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 10, "community": 30, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('recurring_giving','{"key": "recurring_giving", "label": "Recurring giving schedules", "group": "Giving", "table": "recurring_giving", "feature": "giving", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 100, "community": 300, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('departments','{"key": "departments", "label": "Departments", "group": "Groups", "table": "departments", "feature": "groups", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 10, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('cell_groups','{"key": "cell_groups", "label": "Cell groups", "group": "Groups", "table": "cell_groups", "feature": "groups", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 20, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('custom_roles','{"key": "custom_roles", "label": "Custom staff roles", "group": "Church setup", "table": "roles", "feature": "custom_roles", "kind": "records", "predicate": "church_id IS NOT NULL", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('events','{"key": "events", "label": "Events created", "group": "Events", "table": "events", "feature": "events", "kind": "monthly", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 10, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('event_registrations','{"key": "event_registrations", "label": "Event registrations", "group": "Events", "table": "event_registrations", "feature": "events", "kind": "monthly", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 1000, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('tickets','{"key": "tickets", "label": "Paid tickets issued", "group": "Events", "table": "tickets", "feature": "tickets", "kind": "monthly", "predicate": "price_paid>0", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "(SELECT church_id FROM events WHERE id=event_id)", "uncapped": false}'::jsonb),
('ticket_tiers','{"key": "ticket_tiers", "label": "Ticket tiers", "group": "Events", "table": "event_ticket_tiers", "feature": "tickets", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "(SELECT church_id FROM events WHERE id=event_id)", "uncapped": false}'::jsonb),
('forms','{"key": "forms", "label": "Forms", "group": "Forms", "table": "forms", "feature": "forms", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 10, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('form_fields','{"key": "form_fields", "label": "Fields per form", "group": "Forms", "table": "forms", "feature": "forms", "kind": "per_record", "predicate": "TRUE", "amount": "jsonb_array_length(fields)", "limits": {"essentials": 0, "community": 25, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('form_submissions','{"key": "form_submissions", "label": "Form submissions", "group": "Forms", "table": "form_submissions", "feature": "forms", "kind": "monthly", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 1000, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('intake_submissions','{"key": "intake_submissions", "label": "Public people intake submissions", "group": "People", "table": "intake_submissions", "feature": null, "kind": "monthly", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 300, "community": 1500, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('templates','{"key": "templates", "label": "Message templates", "group": "Communication", "table": "templates", "feature": "email", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 25, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('email_sends','{"key": "email_sends", "label": "Email recipient sends", "group": "Communication", "table": "messages", "feature": "email", "kind": "monthly", "predicate": "channel=''email'' AND direction=''outbound'' AND status<>''failed''", "amount": "1", "limits": {"essentials": 0, "community": 3000, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('sms_sends','{"key": "sms_sends", "label": "SMS recipient sends", "group": "Communication", "table": "messages", "feature": "sms", "kind": "monthly", "predicate": "channel=''sms'' AND direction=''outbound'' AND status<>''failed''", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('whatsapp_sends','{"key": "whatsapp_sends", "label": "WhatsApp outbound messages", "group": "Communication", "table": "messages", "feature": "whatsapp", "kind": "monthly", "predicate": "channel=''whatsapp'' AND direction=''outbound'' AND status<>''failed''", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('sermons','{"key": "sermons", "label": "Sermons", "group": "Media", "table": "sermons", "feature": "media", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 250, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('storage','{"key": "storage", "label": "Uploaded storage", "group": "Media", "table": "media_assets", "feature": null, "kind": "bytes", "predicate": "TRUE", "amount": "size_bytes", "limits": {"essentials": 100000000, "community": 2000000000, "network": 5000000000}, "scope": "church_id", "uncapped": false}'::jsonb),
('media_entries','{"key": "media_entries", "label": "Media library entries", "group": "Media", "table": "media_assets", "feature": "media", "kind": "records", "predicate": "folder NOT IN (''churches'',''branches'',''profiles'',''assets'',''form-attachments'')", "amount": "1", "limits": {"essentials": 0, "community": -1, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('webhooks','{"key": "webhooks", "label": "Webhook endpoints", "group": "Integrations", "table": "webhook_subscriptions", "feature": "webhooks", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('webhook_deliveries','{"key": "webhook_deliveries", "label": "Webhook deliveries", "group": "Integrations", "table": "webhook_deliveries", "feature": "webhooks", "kind": "monthly", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "(SELECT church_id FROM webhook_subscriptions WHERE id=subscription_id)", "uncapped": false}'::jsonb),
('pastoral_notes','{"key": "pastoral_notes", "label": "Pastoral notes", "group": "Pastoral care", "table": "pastoral_notes", "feature": "pastoral", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('life_events','{"key": "life_events", "label": "Life-event records", "group": "Pastoral care", "table": "life_events", "feature": "pastoral", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('appointments','{"key": "appointments", "label": "Appointments", "group": "Pastoral care", "table": "appointments", "feature": "pastoral", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('assets','{"key": "assets", "label": "Assets", "group": "Assets", "table": "assets", "feature": "assets", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('asset_categories','{"key": "asset_categories", "label": "Asset categories", "group": "Assets", "table": "asset_categories", "feature": "assets", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "church_id", "uncapped": false}'::jsonb),
('asset_loans','{"key": "asset_loans", "label": "Asset loans", "group": "Assets", "table": "asset_loans", "feature": "assets", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "(SELECT church_id FROM assets WHERE id=asset_id)", "uncapped": false}'::jsonb),
('asset_maintenance','{"key": "asset_maintenance", "label": "Maintenance records", "group": "Assets", "table": "asset_maintenance", "feature": "assets", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": 0, "community": 0, "network": -1}, "scope": "(SELECT church_id FROM assets WHERE id=asset_id)", "uncapped": false}'::jsonb),
('attendance','{"key": "attendance", "label": "Attendance entries", "group": "Attendance", "table": "attendance", "feature": null, "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": -1, "community": -1, "network": -1}, "scope": "church_id", "uncapped": true}'::jsonb),
('giving_transactions','{"key": "giving_transactions", "label": "Giving transactions", "group": "Giving", "table": "transactions", "feature": "giving", "kind": "records", "predicate": "TRUE", "amount": "1", "limits": {"essentials": -1, "community": -1, "network": -1}, "scope": "church_id", "uncapped": true}'::jsonb);

INSERT INTO church_usage_anchors(church_id,anchor)
 SELECT c.id,COALESCE(s.period_started_at,s.created_at,c.created_at) FROM churches c JOIN platform_subscriptions s ON s.church_id=c.id WHERE s.paid_until IS NOT NULL OR s.period_started_at IS NOT NULL;

CREATE FUNCTION belivrhq_usage_period(church TEXT, at_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP::timestamp)
 RETURNS TABLE(start_at TIMESTAMP,end_at TIMESTAMP) LANGUAGE plpgsql VOLATILE SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE a TIMESTAMP; n INTEGER; b TIMESTAMP;
BEGIN
 INSERT INTO church_usage_anchors(church_id,anchor)
 SELECT c.id,COALESCE(s.period_started_at,s.created_at,c.created_at) FROM churches c LEFT JOIN platform_subscriptions s ON s.church_id=c.id WHERE c.id=church AND (s.paid_until IS NOT NULL OR s.period_started_at IS NOT NULL)
 ON CONFLICT DO NOTHING;
 SELECT anchor INTO a FROM church_usage_anchors WHERE church_id=church;
 IF a IS NULL THEN SELECT COALESCE(s.period_started_at,s.created_at,c.created_at) INTO a FROM churches c LEFT JOIN platform_subscriptions s ON s.church_id=c.id WHERE c.id=church; END IF;
 n:=(extract(year FROM at_time)::int-extract(year FROM a)::int)*12+extract(month FROM at_time)::int-extract(month FROM a)::int;
 b:=a+make_interval(months=>n);
 IF b>at_time THEN n:=n-1; b:=a+make_interval(months=>n); END IF;
 RETURN QUERY SELECT b,a+make_interval(months=>n+1);
END $$;

CREATE FUNCTION belivrhq_usage_limit(church TEXT, resource_name TEXT) RETURNS BIGINT
 LANGUAGE plpgsql VOLATILE SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE p TEXT; agreement JSONB; d JSONB; v JSONB;
BEGIN
 SELECT COALESCE(belivrhq_effective_plan(church),s.plan::text),s.enterprise_limits INTO p,agreement FROM platform_subscriptions s WHERE s.church_id=church;
 SELECT definition INTO d FROM plan_usage_policies WHERE resource=resource_name;
 IF d IS NULL THEN RAISE EXCEPTION 'Unknown usage resource'; END IF;
 IF COALESCE((d->>'uncapped')::boolean,FALSE) THEN RETURN -1; END IF;
 IF p='enterprise' THEN
  v:=agreement->resource_name;
  IF jsonb_typeof(v)='number' AND v::text ~ '^(-1|[0-9]+)$' THEN RETURN v::text::bigint; END IF;
  RETURN 0;
 END IF;
 RETURN COALESCE((d->'limits'->>p)::bigint,0);
END $$;

-- Preserve the existing public function ABI; -1 means unlimited, zero means no capacity.
CREATE OR REPLACE FUNCTION belivrhq_plan_limit(church TEXT, resource TEXT) RETURNS INTEGER
 LANGUAGE sql VOLATILE SET search_path=public,pg_temp SET timezone='UTC' AS $$ SELECT belivrhq_usage_limit(church,resource)::integer $$;
CREATE OR REPLACE FUNCTION churchos_plan_limit(church TEXT, resource TEXT) RETURNS INTEGER
 LANGUAGE sql VOLATILE SET search_path=public,pg_temp SET timezone='UTC' AS $$ SELECT belivrhq_plan_limit(church,resource) $$;
-- Old capacity triggers remain installed but delegate enforcement to the comprehensive triggers below.
CREATE OR REPLACE FUNCTION belivrhq_check_capacity() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE OR REPLACE FUNCTION churchos_check_capacity() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;

CREATE FUNCTION belivrhq_usage_count(church TEXT, resource_name TEXT) RETURNS BIGINT
 LANGUAGE plpgsql VOLATILE SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE d JSONB; n BIGINT; a TIMESTAMP; table_name TEXT; predicate TEXT;
BEGIN
 SELECT definition INTO d FROM plan_usage_policies WHERE resource=resource_name;
 IF d IS NULL THEN RAISE EXCEPTION 'Unknown usage resource'; END IF;
 IF d->>'kind'='monthly' THEN
  SELECT start_at INTO a FROM belivrhq_usage_period(church);
  SELECT COALESCE(sum(quantity),0) INTO n FROM church_usage_ledger WHERE church_id=church AND resource=resource_name AND period_start=a;
  RETURN n;
 END IF;
 table_name:=d->>'table'; predicate:=d->>'predicate';
 IF d->>'kind'='per_record' THEN
  EXECUTE format('SELECT COALESCE(max(%s),0) FROM %I WHERE (%s)=$1',d->>'amount',table_name,d->>'scope') INTO n USING church;
 ELSE
  EXECUTE format('SELECT COALESCE(sum(%s),0) FROM %I WHERE (%s)=$1 AND (%s)',d->>'amount',table_name,d->>'scope',predicate) INTO n USING church;
 END IF;
 IF resource_name='staff' THEN
  n:=n+(SELECT count(*) FROM staff_invitation_reservations r WHERE r.church_id=church AND r.expires_at>CURRENT_TIMESTAMP AND NOT EXISTS(SELECT 1 FROM profiles p WHERE p.church_id=church AND cardinality(p.role)>0 AND lower(p.email)=lower(r.email)));
 ELSIF resource_name='storage' THEN
  n:=n+(SELECT COALESCE(sum(bytes),0) FROM church_upload_reservations WHERE church_id=church);
 END IF;
 RETURN n;
END $$;

CREATE FUNCTION belivrhq_notify_usage(church TEXT,resource_name TEXT,band INTEGER,used_count BIGINT,allowance BIGINT) RETURNS VOID
 LANGUAGE plpgsql SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE period TIMESTAMP;
BEGIN
 SELECT end_at INTO period FROM belivrhq_usage_period(church);
 WITH fresh AS (
  INSERT INTO subscription_alert_keys(id,church_id,profile_id,resource,threshold,period_end)
  SELECT md5(random()::text||clock_timestamp()::text||p.id),church,p.id,resource_name,band,period
  FROM profiles p WHERE p.church_id=church AND p.status='active' AND p.archived_at IS NULL AND p.role && ARRAY['church_admin','super_admin']::text[]
  ON CONFLICT DO NOTHING RETURNING profile_id
 ) INSERT INTO notifications(id,church_id,profile_id,type,title,body,data,created_at)
 SELECT md5(random()::text||clock_timestamp()::text||profile_id),church,profile_id,'system','Subscription usage: '||resource_name,
 used_count||' of '||allowance||' used. Upgrade your plan for more capacity.',jsonb_build_object('url','/settings/usage','resource',resource_name,'threshold',band),CURRENT_TIMESTAMP FROM fresh;
END $$;

CREATE FUNCTION belivrhq_usage_enforce() RETURNS TRIGGER LANGUAGE plpgsql SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE church TEXT; old_church TEXT; r RECORD; d JSONB; amount BIGINT; old_amount BIGINT:=0; used_count BIGINT; allowance BIGINT; a TIMESTAMP; period_end TIMESTAMP; matches BOOLEAN; old_matches BOOLEAN; row_json JSONB; old_json JSONB; band INTEGER; settled_ticket BOOLEAN:=FALSE;
BEGIN
 row_json:=to_jsonb(NEW); old_json:=CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD) ELSE NULL END;
 church:=row_json->>'church_id'; old_church:=old_json->>'church_id';
 IF TG_TABLE_NAME IN ('tickets','event_ticket_tiers') THEN SELECT church_id INTO church FROM events WHERE id=NEW.event_id; IF TG_OP='UPDATE' THEN SELECT church_id INTO old_church FROM events WHERE id=OLD.event_id; END IF; END IF;
 IF TG_TABLE_NAME IN ('asset_loans','asset_maintenance') THEN SELECT church_id INTO church FROM assets WHERE id=NEW.asset_id; IF TG_OP='UPDATE' THEN SELECT church_id INTO old_church FROM assets WHERE id=OLD.asset_id; END IF; END IF;
 IF TG_TABLE_NAME='webhook_deliveries' THEN SELECT church_id INTO church FROM webhook_subscriptions WHERE id=NEW.subscription_id; IF TG_OP='UPDATE' THEN SELECT church_id INTO old_church FROM webhook_subscriptions WHERE id=OLD.subscription_id; END IF; END IF;
 IF TG_TABLE_NAME='email_recipients' THEN SELECT church_id INTO church FROM email_messages WHERE id=NEW.message_id; IF TG_OP='UPDATE' THEN SELECT church_id INTO old_church FROM email_messages WHERE id=OLD.message_id; END IF; END IF;
 IF church IS NULL THEN
  IF TG_TABLE_NAME IN ('tickets','event_ticket_tiers','webhook_deliveries','asset_loans','asset_maintenance','email_recipients') THEN RAISE EXCEPTION 'Referenced record not found'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND old_church IS DISTINCT FROM church THEN
  RAISE EXCEPTION 'Record ownership cannot be changed';
 END IF;
 IF TG_TABLE_NAME='tickets' THEN
  SELECT EXISTS(SELECT 1 FROM event_registrations reg WHERE reg.id=NEW.registration_id AND reg.church_id=church AND reg.payment_status='paid' AND reg.payment_reference=NEW.payment_reference AND reg.transaction_id=NEW.transaction_id AND NEW.payment_reference IS NOT NULL) INTO settled_ticket;
 END IF;
 PERFORM id FROM churches WHERE id=church FOR UPDATE;
 FOR r IN SELECT resource,definition FROM plan_usage_policies WHERE definition->>'table'=TG_TABLE_NAME OR (TG_TABLE_NAME='staff_invitation_reservations' AND resource='staff') OR (TG_TABLE_NAME='church_upload_reservations' AND resource='storage') OR (TG_TABLE_NAME='email_recipients' AND resource='email_sends') LOOP
  d:=r.definition; amount:=1; old_amount:=0; matches:=TRUE; old_matches:=FALSE;
  IF TG_TABLE_NAME='email_recipients' AND TG_OP='UPDATE' THEN CONTINUE; END IF;
  IF TG_TABLE_NAME='staff_invitation_reservations' THEN
   IF NEW.expires_at<=CURRENT_TIMESTAMP THEN CONTINUE; END IF;
   IF TG_OP='UPDATE' AND OLD.expires_at>CURRENT_TIMESTAMP AND lower(OLD.email)=lower(NEW.email) THEN CONTINUE; END IF;
   IF EXISTS(SELECT 1 FROM profiles p WHERE p.church_id=church AND cardinality(p.role)>0 AND lower(p.email)=lower(NEW.email)) THEN CONTINUE; END IF;
  ELSIF TG_TABLE_NAME='church_upload_reservations' THEN
   amount:=NEW.bytes; IF TG_OP='UPDATE' THEN old_amount:=OLD.bytes; END IF;
  ELSIF TG_TABLE_NAME<>'email_recipients' THEN
   EXECUTE format('SELECT (%s),(%s)::bigint FROM jsonb_populate_record(NULL::%I,$1)',d->>'predicate',d->>'amount',TG_TABLE_NAME) INTO matches,amount USING row_json;
   IF TG_OP='UPDATE' THEN
    EXECUTE format('SELECT (%s),(%s)::bigint FROM jsonb_populate_record(NULL::%I,$1)',d->>'predicate',d->>'amount',TG_TABLE_NAME) INTO old_matches,old_amount USING old_json;
   END IF;
  END IF;
  IF NOT COALESCE(matches,FALSE) THEN
   -- Failed email reservations are released only on a definite failure transition.
   IF r.resource='email_sends' AND TG_OP='UPDATE' AND old_json->>'status' IN ('pending','unknown') AND row_json->>'status'='failed' THEN DELETE FROM church_usage_ledger WHERE church_id=church AND resource=r.resource AND entity_id=NEW.id; END IF;
   CONTINUE;
  END IF;
  IF d->>'kind'='monthly' THEN
   IF TG_OP='UPDATE' AND old_matches THEN CONTINUE; END IF;
   SELECT start_at,end_at INTO a,period_end FROM belivrhq_usage_period(church);
   INSERT INTO church_usage_ledger(church_id,resource,entity_id,period_start,quantity) VALUES(church,r.resource,NEW.id,a,amount) ON CONFLICT DO NOTHING;
  ELSIF TG_OP='UPDATE' AND old_matches AND amount<=old_amount THEN CONTINUE;

  END IF;
  allowance:=belivrhq_usage_limit(church,r.resource);
  -- First admin and branch provisioning before checkout remain possible.
  IF NOT EXISTS(SELECT 1 FROM platform_subscriptions WHERE church_id=church) AND r.resource IN ('staff','locations') THEN allowance:=CASE r.resource WHEN 'staff' THEN 2 ELSE 1 END; END IF;
  IF allowance=-1 OR (r.resource='tickets' AND settled_ticket) THEN CONTINUE; END IF;
  used_count:=CASE WHEN d->>'kind'='per_record' THEN amount ELSE belivrhq_usage_count(church,r.resource) END;
  IF used_count>allowance THEN
   RAISE EXCEPTION 'PLAN_LIMIT_REACHED:%',r.resource USING ERRCODE='P0001', DETAIL=jsonb_build_object('resource',r.resource,'used',greatest(used_count-amount,0),'limit',allowance,'requested',amount,'resetAt',period_end)::text;
  END IF;
  IF allowance>0 AND used_count::numeric/allowance>=.8 THEN
   FOREACH band IN ARRAY ARRAY[80,90,100] LOOP
    IF used_count::numeric*100>=allowance::numeric*band THEN PERFORM belivrhq_notify_usage(church,r.resource,band,used_count,allowance); END IF;
   END LOOP;
  END IF;
 END LOOP;
 RETURN NEW;
END $$;
INSERT INTO church_usage_ledger(church_id,resource,entity_id,period_start,quantity) SELECT t.church_id,'events',t.id,p.start_at,1 FROM events t CROSS JOIN LATERAL belivrhq_usage_period(t.church_id,t.created_at) p WHERE TRUE ON CONFLICT DO NOTHING;
INSERT INTO church_usage_ledger(church_id,resource,entity_id,period_start,quantity) SELECT t.church_id,'event_registrations',t.id,p.start_at,1 FROM event_registrations t CROSS JOIN LATERAL belivrhq_usage_period(t.church_id,t.created_at) p WHERE TRUE ON CONFLICT DO NOTHING;
INSERT INTO church_usage_ledger(church_id,resource,entity_id,period_start,quantity) SELECT e.church_id,'tickets',t.id,p.start_at,1 FROM tickets t JOIN events e ON e.id=t.event_id CROSS JOIN LATERAL belivrhq_usage_period(e.church_id,t.created_at) p WHERE price_paid>0 ON CONFLICT DO NOTHING;
INSERT INTO church_usage_ledger(church_id,resource,entity_id,period_start,quantity) SELECT t.church_id,'form_submissions',t.id,p.start_at,1 FROM form_submissions t CROSS JOIN LATERAL belivrhq_usage_period(t.church_id,t.created_at) p WHERE TRUE ON CONFLICT DO NOTHING;
INSERT INTO church_usage_ledger(church_id,resource,entity_id,period_start,quantity) SELECT t.church_id,'intake_submissions',t.id,p.start_at,1 FROM intake_submissions t CROSS JOIN LATERAL belivrhq_usage_period(t.church_id,t.created_at) p WHERE TRUE ON CONFLICT DO NOTHING;
INSERT INTO church_usage_ledger(church_id,resource,entity_id,period_start,quantity) SELECT t.church_id,'email_sends',t.id,p.start_at,1 FROM messages t CROSS JOIN LATERAL belivrhq_usage_period(t.church_id,t.created_at) p WHERE channel='email' AND direction='outbound' AND status<>'failed' ON CONFLICT DO NOTHING;
INSERT INTO church_usage_ledger(church_id,resource,entity_id,period_start,quantity) SELECT t.church_id,'sms_sends',t.id,p.start_at,1 FROM messages t CROSS JOIN LATERAL belivrhq_usage_period(t.church_id,t.created_at) p WHERE channel='sms' AND direction='outbound' AND status<>'failed' ON CONFLICT DO NOTHING;
INSERT INTO church_usage_ledger(church_id,resource,entity_id,period_start,quantity) SELECT t.church_id,'whatsapp_sends',t.id,p.start_at,1 FROM messages t CROSS JOIN LATERAL belivrhq_usage_period(t.church_id,t.created_at) p WHERE channel='whatsapp' AND direction='outbound' AND status<>'failed' ON CONFLICT DO NOTHING;
INSERT INTO church_usage_ledger(church_id,resource,entity_id,period_start,quantity) SELECT e.church_id,'webhook_deliveries',t.id,p.start_at,1 FROM webhook_deliveries t JOIN webhook_subscriptions e ON e.id=t.subscription_id CROSS JOIN LATERAL belivrhq_usage_period(e.church_id,t.created_at) p WHERE TRUE ON CONFLICT DO NOTHING;
INSERT INTO church_usage_ledger(church_id,resource,entity_id,period_start,quantity) SELECT m.church_id,'email_sends',r.id,p.start_at,1 FROM email_recipients r JOIN email_messages m ON m.id=r.message_id CROSS JOIN LATERAL belivrhq_usage_period(m.church_id,r.created_at) p ON CONFLICT DO NOTHING;
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON appointments FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON asset_categories FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON asset_loans FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON asset_maintenance FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON assets FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON attendance FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON branches FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON cell_groups FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON church_upload_reservations FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON custom_field_definitions FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON departments FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON email_recipients FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON event_registrations FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON event_ticket_tiers FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON events FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON families FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON form_submissions FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON forms FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON giving_categories FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON intake_submissions FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON life_events FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON media_assets FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON members FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON messages FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON pastoral_notes FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON recurring_giving FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON roles FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON sermons FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON services FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON staff_invitation_reservations FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON templates FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON tickets FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON transactions FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON visitors FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON webhook_deliveries FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
CREATE TRIGGER belivrhq_usage_guard AFTER INSERT OR UPDATE ON webhook_subscriptions FOR EACH ROW EXECUTE FUNCTION belivrhq_usage_enforce();
DO $$ DECLARE f RECORD; BEGIN
 FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('belivrhq_usage_period','belivrhq_usage_limit','belivrhq_usage_count','belivrhq_usage_enforce','belivrhq_notify_usage') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.signature);
 END LOOP;
END $$;
COMMIT;
