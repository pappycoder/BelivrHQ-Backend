/** Shared workspace and own-account features. Branch reads retain existing branch/HQ scope; no record administration. */
export const SHARED_ACCESS = [
  'workspace:read',
  'branches:read',
  'account:read',
  'account:update',
  'notifications:read',
  'notifications:update',
] as const;
export const isSharedAccess = (name: string) => (SHARED_ACCESS as readonly string[]).includes(name);
