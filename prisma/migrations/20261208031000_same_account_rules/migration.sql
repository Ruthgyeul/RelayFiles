-- Ownership rules the application keeps (another account's items answer 404 and are never
-- linked), now kept by the database too: an item's parent is a folder of the same account, and
-- an upload link, a folder rule or a collection item only points at items of its own account.
-- Composite foreign keys would need Prisma relations on (id, accountId); triggers keep
-- schema.prisma as it is, and CI's migrate diff ignores them. They run AFTER each statement's
-- rows (a copy inserts a tree in one statement, children possibly before their parents).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Node" c JOIN "Node" p ON p."id" = c."parentId" WHERE p."accountId" <> c."accountId" OR p."type" <> 'FOLDER') THEN
    RAISE EXCEPTION 'Some items are inside a file or a folder of another account. Run npm run storage:fsck and fix them, then deploy again.';
  END IF;
  IF EXISTS (SELECT 1 FROM "Node" WHERE "parentId" IS NULL GROUP BY "accountId" HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'An account has more than one root folder. Fix it, then deploy again.';
  END IF;
  IF EXISTS (SELECT 1 FROM "FileRequest" r JOIN "Node" n ON n."id" = r."folderId" WHERE n."accountId" <> r."accountId" OR n."type" <> 'FOLDER')
    OR EXISTS (SELECT 1 FROM "FolderRule" r JOIN "Node" n ON n."id" = r."folderId" WHERE n."accountId" <> r."accountId" OR n."type" <> 'FOLDER')
    OR EXISTS (SELECT 1 FROM "ShareCollectionItem" i JOIN "ShareCollection" c ON c."id" = i."collectionId" JOIN "Node" n ON n."id" = i."nodeId" WHERE n."accountId" <> c."accountId") THEN
    RAISE EXCEPTION 'An upload link, folder rule or collection points at another account''s items. Delete it, then deploy again.';
  END IF;
END $$;

CREATE FUNCTION "relayfiles_node_in_parent_account"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."parentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Node" WHERE "id" = NEW."parentId" AND "accountId" = NEW."accountId" AND "type" = 'FOLDER') THEN
    RAISE EXCEPTION 'Node % must be inside a folder of its own account', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."accountId" <> OLD."accountId" AND EXISTS (SELECT 1 FROM "Node" WHERE "parentId" = NEW."id" AND "accountId" <> NEW."accountId") THEN
    RAISE EXCEPTION 'Node % has items of another account inside', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "Node_in_parent_account" AFTER INSERT OR UPDATE OF "parentId", "accountId", "type" ON "Node"
  FOR EACH ROW EXECUTE FUNCTION "relayfiles_node_in_parent_account"();

-- Same rule for the rows that point at a folder of the account: upload links and folder rules.
CREATE FUNCTION "relayfiles_folder_of_account"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Node" WHERE "id" = NEW."folderId" AND "accountId" = NEW."accountId" AND "type" = 'FOLDER') THEN
    RAISE EXCEPTION '% % must point at a folder of its own account', TG_TABLE_NAME, NEW."folderId" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "FileRequest_folder_of_account" AFTER INSERT OR UPDATE OF "folderId", "accountId" ON "FileRequest"
  FOR EACH ROW EXECUTE FUNCTION "relayfiles_folder_of_account"();
CREATE TRIGGER "FolderRule_folder_of_account" AFTER INSERT OR UPDATE OF "folderId", "accountId" ON "FolderRule"
  FOR EACH ROW EXECUTE FUNCTION "relayfiles_folder_of_account"();

CREATE FUNCTION "relayfiles_collection_item_of_account"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "ShareCollection" c JOIN "Node" n ON n."accountId" = c."accountId" WHERE c."id" = NEW."collectionId" AND n."id" = NEW."nodeId") THEN
    RAISE EXCEPTION 'Collection item % must be an item of the collection''s account', NEW."nodeId" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "ShareCollectionItem_of_account" AFTER INSERT OR UPDATE OF "collectionId", "nodeId" ON "ShareCollectionItem"
  FOR EACH ROW EXECUTE FUNCTION "relayfiles_collection_item_of_account"();

-- One root folder per account. The expression column makes Prisma leave this index out of its
-- comparison with schema.prisma (it cannot describe it), like Node_timeline_idx.
CREATE UNIQUE INDEX "Node_one_root_per_account" ON "Node" ("accountId", ("parentId" IS NULL)) WHERE "parentId" IS NULL;
