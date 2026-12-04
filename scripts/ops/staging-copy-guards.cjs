'use strict';
const { check } = require('./staging-copy.cjs');
const PRESERVE_SCHEMA = 'belivrhq_copy_preserve';
const AUTH_PERSISTENT = new Set([
  'users',
  'identities',
  'audit_log_entries',
  'mfa_factors',
  'mfa_recovery_code_sets',
  'mfa_recovery_codes',
  'webauthn_credentials',
]);
const AUTH_EPHEMERAL = new Set([
  'sessions',
  'refresh_tokens',
  'flow_state',
  'one_time_tokens',
  'mfa_challenges',
  'mfa_amr_claims',
  'saml_relay_states',
  'oauth_authorizations',
  'oauth_client_states',
  'oauth_consents',
  'scim_tokens',
  'webauthn_challenges',
]);
const AUTH_PROVIDER_REVIEW = new Set([
  'instances',
  'custom_oauth_providers',
  'oauth_clients',
  'saml_providers',
  'scim_users',
  'sso_domains',
  'sso_providers',
]);
function reviewAuthTables(counts) {
  for (const table of counts.filter((t) => t.schema === 'auth')) {
    check(
      table.name === 'schema_migrations' ||
        AUTH_PERSISTENT.has(table.name) ||
        AUTH_EPHEMERAL.has(table.name) ||
        AUTH_PROVIDER_REVIEW.has(table.name),
      'Unreviewed managed Auth table; review token and provider semantics before copying.',
    );
    if (AUTH_PROVIDER_REVIEW.has(table.name))
      check(
        table.count === '0',
        'Nonempty Auth provider/provisioning configuration needs separate migration review.',
      );
  }
}
// Definitions remain private: only fingerprints and permission metadata enter manifests.
const EVENTS_SQL = `SELECT e.oid::text AS oid,e.evtname AS name,e.evtevent AS event,
e.evtenabled AS enabled,pg_get_userbyid(e.evtowner) AS owner,e.evttags AS tags,
p.oid::text AS function_oid,n.nspname AS function_schema,p.proname AS function_name,
pg_get_userbyid(p.proowner) AS function_owner,pg_get_function_identity_arguments(p.oid) AS arguments,
pg_get_function_result(p.oid) AS result,p.prosecdef AS security_definer,
p.proconfig AS config,p.proacl::text AS acl,
encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') AS definition_hash
FROM pg_event_trigger e JOIN pg_proc p ON p.oid=e.evtfoid
JOIN pg_namespace n ON n.oid=p.pronamespace ORDER BY e.evtname`;
const publicEvents = (events) => events.filter((e) => e.function_schema === 'public');
function validateEvents(events, user) {
  check(Array.isArray(events), 'Missing event-trigger inventory.');
  check(
    events.every((e) => ['D', 'O'].includes(e.enabled)),
    'Replica/always event triggers require manual review.',
  );
  for (const e of publicEvents(events)) {
    check(
      e.name === 'ensure_rls' &&
        e.event === 'ddl_command_end' &&
        e.enabled === 'O' &&
        e.function_name === 'rls_auto_enable' &&
        e.arguments === '' &&
        e.result === 'event_trigger' &&
        e.security_definer === true &&
        e.owner === user &&
        e.function_owner === user &&
        JSON.stringify(e.config) === JSON.stringify(['search_path=pg_catalog']) &&
        JSON.stringify([...(e.tags || [])].sort()) ===
          JSON.stringify(['CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO']) &&
        events.filter((other) => other.function_oid === e.function_oid).length === 1,
      'Unreviewed public event trigger or ownership; only the existing ensure_rls guard can be preserved.',
    );
  }
}
const sqlLiteral = (value) => "'" + value.replaceAll("'", "''") + "'";
function protectionAssertion(events) {
  check(Array.isArray(events), 'Missing staging event-trigger baseline.');
  return `DO $copy_guard$ BEGIN IF (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY name),'[]'::jsonb) FROM (${EVENTS_SQL}) t) IS DISTINCT FROM ${sqlLiteral(JSON.stringify(events))}::jsonb THEN RAISE EXCEPTION 'Staging event-trigger protection changed'; END IF; END $copy_guard$;\n`;
}
function preserveBefore(events) {
  return (
    protectionAssertion(events) +
    (publicEvents(events).length
      ? `CREATE SCHEMA ${PRESERVE_SCHEMA};\nALTER FUNCTION public.rls_auto_enable() SET SCHEMA ${PRESERVE_SCHEMA};\n`
      : '')
  );
}
function preserveAfter(events) {
  return (
    (publicEvents(events).length
      ? `ALTER FUNCTION ${PRESERVE_SCHEMA}.rls_auto_enable() SET SCHEMA public;\nDROP SCHEMA ${PRESERVE_SCHEMA} RESTRICT;\n`
      : '') + protectionAssertion(events)
  );
}
function skipProtectedFunction(line, events) {
  return (
    publicEvents(events).length > 0 &&
    /\b(?:FUNCTION public rls_auto_enable\(\)|(?:ACL|COMMENT|SECURITY LABEL) public FUNCTION rls_auto_enable\(\)) /.test(
      line,
    )
  );
}
module.exports = {
  AUTH_PERSISTENT,
  AUTH_EPHEMERAL,
  reviewAuthTables,
  EVENTS_SQL,
  PRESERVE_SCHEMA,
  publicEvents,
  validateEvents,
  preserveBefore,
  preserveAfter,
  skipProtectedFunction,
};
