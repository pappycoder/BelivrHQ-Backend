'use strict';
const { PROJECTS, check } = require('./staging-copy.cjs');
function fileBytes(info) {
  return info.objects.reduce((total, object) => {
    const size = Number(object.metadata?.size);
    check(
      object.metadata?.size != null && Number.isSafeInteger(size) && size >= 0,
      'Every object must have a known size before a cost estimate can be approved.',
    );
    return total + size;
  }, 0);
}
function checkCost(policy, source, sourceInfo, stagingInfo, now = Date.now()) {
  check(
    policy?.version === 1 && policy.runner === 'local' && policy.backups === 'encrypted-local',
    'Copying requires a local-only cost policy; paid runners and remote backup services are not enabled.',
  );
  const age = now - Date.parse(policy.checkedAt);
  check(
    Number.isFinite(age) && age >= 0 && age <= 7 * 86400000,
    'Confirm current Supabase Free plans in the private cost policy (valid for seven days).',
  );
  for (const role of [source, 'staging'])
    check(
      policy.projects?.[role]?.ref === PROJECTS[role] && policy.projects[role].plan === 'Free',
      'Free-plan confirmation is missing or mismatched; copying is blocked to prevent unapproved billing.',
    );
  for (const info of [sourceInfo, stagingInfo])
    check(
      Number.isSafeInteger(info.databaseBytes) &&
        info.databaseBytes > 0 &&
        Array.isArray(info.objects),
      'A complete size inventory is required before copying.',
    );
  const estimatedTransferBytes =
    4 *
    (sourceInfo.databaseBytes +
      stagingInfo.databaseBytes +
      fileBytes(sourceInfo) +
      fileBytes(stagingInfo));
  check(
    Number.isSafeInteger(policy.maxEstimatedTransferBytes) &&
      policy.maxEstimatedTransferBytes > 0 &&
      estimatedTransferBytes <= policy.maxEstimatedTransferBytes,
    'Estimated transfer exceeds the approved local cost/usage budget; no snapshot or copy was started.',
  );
  return {
    estimatedTransferBytes,
    budgetBytes: policy.maxEstimatedTransferBytes,
    billingEvidence: 'operator-confirmed Free plans',
    checkedAt: policy.checkedAt,
    quotaAvailability:
      'not verified by provider API; a free-tier quota exhaustion can stop the operation',
  };
}
module.exports = { checkCost, fileBytes };
