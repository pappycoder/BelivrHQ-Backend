-- Keep submission/audit history while distinguishing deletion from closing/archiving.
ALTER TABLE "forms" ADD COLUMN "deleted_at" TIMESTAMP(3);
