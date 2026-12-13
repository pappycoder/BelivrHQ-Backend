import catalog from './usage-catalog.json';
/** Normalize wrapped PostgreSQL trigger failures without exposing SQL or private row data. */
export function subscriptionError(exception: unknown) {
  const seen = new WeakSet<object>();
  const candidates: Record<string, unknown>[] = [];
  const serialized = JSON.stringify(exception, (_key, value: unknown) => {
    if (typeof value === 'string' && value.startsWith('{')) {
      try {
        candidates.push(JSON.parse(value) as Record<string, unknown>);
      } catch {
        /* Not structured error detail. */
      }
    }
    if (typeof value === 'bigint') return value.toString();
    if (value && typeof value === 'object') {
      if (seen.has(value)) return undefined;
      seen.add(value);
    }
    return value instanceof Error
      ? { ...value, message: value.message, cause: (value as Error & { cause?: unknown }).cause }
      : value;
  });
  const match = /PLAN_(LIMIT_REACHED|FEATURE_REQUIRED):([a-z_]+)/.exec(serialized ?? '');
  if (!match) return undefined;
  const label =
    catalog.find((item) => item.key === match[2])?.label.toLowerCase() ??
    match[2].replace(/_/g, ' ');
  const detail = candidates.find((item) => item.resource === match[2]);
  const details: Record<string, unknown> = { resource: match[2] };
  for (const key of ['used', 'limit', 'requested']) {
    if (
      typeof detail?.[key] === 'number' &&
      Number.isSafeInteger(detail[key]) &&
      Number(detail[key]) >= 0
    )
      details[key] = detail[key];
  }
  if (typeof detail?.resetAt === 'string' && Number.isFinite(Date.parse(detail.resetAt)))
    details.resetAt = detail.resetAt;
  return {
    status: 403,
    code:
      match[1] === 'LIMIT_REACHED' && match[2] === 'storage'
        ? 'PLAN_STORAGE_LIMIT_REACHED'
        : `PLAN_${match[1]}`,
    message:
      match[1] === 'LIMIT_REACHED'
        ? `Your church has reached its ${label} allowance${catalog.find((item) => item.key === match[2])?.kind === 'records' ? ', including archived records' : ''}. Upgrade your plan to continue.`
        : 'This feature is not included in your church subscription. Upgrade your plan to access it.',
    details,
  };
}
