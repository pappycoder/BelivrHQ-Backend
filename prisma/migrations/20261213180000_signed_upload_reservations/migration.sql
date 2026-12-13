-- Keep signed upload capacity reserved without double counting published bytes.
CREATE OR REPLACE FUNCTION belivrhq_usage_count(church TEXT, resource_name TEXT) RETURNS BIGINT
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
  n:=n+(SELECT COALESCE(sum(greatest(r.bytes-COALESCE(asset.size_bytes,0),0)),0) FROM church_upload_reservations r LEFT JOIN media_assets asset ON asset.id=r.id WHERE r.church_id=church);
 END IF;
 RETURN n;
END $$;
