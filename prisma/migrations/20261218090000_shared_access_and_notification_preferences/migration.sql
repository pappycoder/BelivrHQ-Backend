ALTER TABLE "profiles" ADD COLUMN "notification_preferences" JSONB NOT NULL DEFAULT '{}';
INSERT INTO "permissions" ("id", "name", "resource", "action") VALUES
('shared-branches-read', 'branches:read', 'branches', 'read'),
('shared-workspace-read', 'workspace:read', 'workspace', 'read'),
('shared-account-read', 'account:read', 'account', 'read'),
('shared-account-update', 'account:update', 'account', 'update'),
('shared-notifications-read', 'notifications:read', 'notifications', 'read'),
('shared-notifications-update', 'notifications:update', 'notifications', 'update')
ON CONFLICT ("name") DO NOTHING;
