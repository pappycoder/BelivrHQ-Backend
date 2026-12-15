BEGIN;
-- Quota writers must serialize with one another, without upgrading against the
-- KEY SHARE lock acquired by deletion checks and foreign-key lookups.
-- These functions never change the church key. Deletion start keeps FOR UPDATE.
DO $locks$
DECLARE fn record; definition text; revised text;
BEGIN
 FOR fn IN SELECT oid FROM pg_proc WHERE pronamespace='public'::regnamespace
  AND proname IN ('belivrhq_usage_enforce','belivrhq_check_role_plan','churchos_check_role_plan') LOOP
  definition:=pg_get_functiondef(fn.oid);
  revised:=regexp_replace(definition,
   '(PERFORM id FROM (public[.])?churches WHERE id=[[:alnum:]_.]+) FOR UPDATE',
   '\1 FOR NO KEY UPDATE','g');
  IF revised=definition THEN RAISE EXCEPTION 'Expected quota lock not found in %',fn.oid::regprocedure; END IF;
  EXECUTE revised;
 END LOOP;
END $locks$;
COMMIT;
