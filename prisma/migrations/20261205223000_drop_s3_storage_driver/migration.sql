-- relayfiles: contract drop the reserved S3 storage driver; no release implemented it or registered a volume with it
-- A volume registered with S3 by hand would have been refused by every release (driverFor), so
-- this stops instead of guessing what to do with it.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "StorageVolume" WHERE "driver" = 'S3') THEN
    RAISE EXCEPTION 'A storage volume uses the S3 driver, which was never implemented. Remove or change it, then deploy again.';
  END IF;
END $$;

-- AlterEnum
BEGIN;
CREATE TYPE "StorageDriver_new" AS ENUM ('LOCAL');
ALTER TABLE "StorageVolume" ALTER COLUMN "driver" DROP DEFAULT;
ALTER TABLE "StorageVolume" ALTER COLUMN "driver" TYPE "StorageDriver_new" USING ("driver"::text::"StorageDriver_new");
ALTER TYPE "StorageDriver" RENAME TO "StorageDriver_old";
ALTER TYPE "StorageDriver_new" RENAME TO "StorageDriver";
DROP TYPE "StorageDriver_old";
ALTER TABLE "StorageVolume" ALTER COLUMN "driver" SET DEFAULT 'LOCAL';
COMMIT;
