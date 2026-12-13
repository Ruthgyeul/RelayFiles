-- Value rules the application already keeps, now kept by the database too, so a bug or a hand
-- edit cannot store a negative size or count, a folder with content fields, an invite used more
-- often than allowed or a second server configuration row. Prisma does not describe CHECK
-- constraints in schema.prisma and ignores them when comparing (CI's migrate diff).
-- Rows that break a rule stop the migration with a message instead of failing half-way.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Node" WHERE "size" < 0 OR "downloads" < 0 OR "downloadLimit" < 0 OR ("type" = 'FOLDER' AND ("size" <> 0 OR "sha256" IS NOT NULL))) THEN
    RAISE EXCEPTION 'Some items have a negative size, download count or limit, or a folder has a size or checksum. Fix them, then deploy again.';
  END IF;
  IF EXISTS (SELECT 1 FROM "TrashedBytes" WHERE "bytes" < 0) OR EXISTS (SELECT 1 FROM "TrafficDaily" WHERE "bytes" < 0) THEN
    RAISE EXCEPTION 'Trash or traffic records hold negative byte counts. Fix them, then deploy again.';
  END IF;
  IF EXISTS (SELECT 1 FROM "FileRequest" WHERE "filesReceived" < 0 OR "bytesReceived" < 0) OR EXISTS (SELECT 1 FROM "ShareCollection" WHERE "downloads" < 0 OR "downloadLimit" < 0) THEN
    RAISE EXCEPTION 'Upload links or collections hold negative counts. Fix them, then deploy again.';
  END IF;
  IF EXISTS (SELECT 1 FROM "StorageVolume" WHERE "reservePct" < 0 OR "reservePct" > 100) THEN
    RAISE EXCEPTION 'A storage volume has a reserve outside 0-100 %%. Fix it with npm run volume:init, then deploy again.';
  END IF;
  IF EXISTS (SELECT 1 FROM "Invite" WHERE "uses" < 0 OR "maxUses" < 1 OR "uses" > "maxUses") THEN
    RAISE EXCEPTION 'An invite was used more often than it allows. Delete it, then deploy again.';
  END IF;
  IF EXISTS (SELECT 1 FROM "ServerConfig" WHERE "id" <> 1) THEN
    RAISE EXCEPTION 'The server configuration has more than one row. Keep the row with id 1, then deploy again.';
  END IF;
END $$;

-- NOT VALID, then VALIDATE: new writes are checked at once, and the existing rows are checked
-- without holding writes back for the whole table scan.
ALTER TABLE "Node" ADD CONSTRAINT "Node_size_nonnegative" CHECK ("size" >= 0) NOT VALID;
ALTER TABLE "Node" ADD CONSTRAINT "Node_downloads_nonnegative" CHECK ("downloads" >= 0 AND ("downloadLimit" IS NULL OR "downloadLimit" >= 0)) NOT VALID;
ALTER TABLE "Node" ADD CONSTRAINT "Node_folder_has_no_content" CHECK ("type" <> 'FOLDER' OR ("size" = 0 AND "sha256" IS NULL)) NOT VALID;
ALTER TABLE "TrashedBytes" ADD CONSTRAINT "TrashedBytes_bytes_nonnegative" CHECK ("bytes" >= 0) NOT VALID;
ALTER TABLE "TrafficDaily" ADD CONSTRAINT "TrafficDaily_bytes_nonnegative" CHECK ("bytes" >= 0) NOT VALID;
ALTER TABLE "FileRequest" ADD CONSTRAINT "FileRequest_received_nonnegative" CHECK ("filesReceived" >= 0 AND "bytesReceived" >= 0) NOT VALID;
ALTER TABLE "ShareCollection" ADD CONSTRAINT "ShareCollection_downloads_nonnegative" CHECK ("downloads" >= 0 AND ("downloadLimit" IS NULL OR "downloadLimit" >= 0)) NOT VALID;
ALTER TABLE "StorageVolume" ADD CONSTRAINT "StorageVolume_reserve_percent" CHECK ("reservePct" BETWEEN 0 AND 100) NOT VALID;
ALTER TABLE "Invite" ADD CONSTRAINT "Invite_uses_within_limit" CHECK ("uses" >= 0 AND "maxUses" >= 1 AND "uses" <= "maxUses") NOT VALID;
ALTER TABLE "ServerConfig" ADD CONSTRAINT "ServerConfig_single_row" CHECK ("id" = 1) NOT VALID;

ALTER TABLE "Node" VALIDATE CONSTRAINT "Node_size_nonnegative";
ALTER TABLE "Node" VALIDATE CONSTRAINT "Node_downloads_nonnegative";
ALTER TABLE "Node" VALIDATE CONSTRAINT "Node_folder_has_no_content";
ALTER TABLE "TrashedBytes" VALIDATE CONSTRAINT "TrashedBytes_bytes_nonnegative";
ALTER TABLE "TrafficDaily" VALIDATE CONSTRAINT "TrafficDaily_bytes_nonnegative";
ALTER TABLE "FileRequest" VALIDATE CONSTRAINT "FileRequest_received_nonnegative";
ALTER TABLE "ShareCollection" VALIDATE CONSTRAINT "ShareCollection_downloads_nonnegative";
ALTER TABLE "StorageVolume" VALIDATE CONSTRAINT "StorageVolume_reserve_percent";
ALTER TABLE "Invite" VALIDATE CONSTRAINT "Invite_uses_within_limit";
ALTER TABLE "ServerConfig" VALIDATE CONSTRAINT "ServerConfig_single_row";
