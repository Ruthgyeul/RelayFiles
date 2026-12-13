-- CreateEnum
CREATE TYPE "FileActivityAction" AS ENUM ('UPLOAD', 'REPLACE', 'RENAME', 'MOVE', 'COPY', 'DELETE', 'RESTORE', 'VERSION_RESTORE', 'VISIBILITY', 'LINK_RESET');

-- CreateEnum
CREATE TYPE "FileActivityActor" AS ENUM ('OWNER', 'TOKEN', 'DAV', 'LINK', 'SYSTEM');

-- CreateTable
CREATE TABLE "FileActivity" (
    "id" BIGSERIAL NOT NULL,
    "accountId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "folderId" TEXT,
    "name" TEXT NOT NULL,
    "action" "FileActivityAction" NOT NULL,
    "actor" "FileActivityActor" NOT NULL,
    "detail" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FileActivity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FileActivity_nodeId_id_idx" ON "FileActivity"("nodeId", "id");

-- CreateIndex
CREATE INDEX "FileActivity_folderId_id_idx" ON "FileActivity"("folderId", "id");

-- CreateIndex
CREATE INDEX "FileActivity_accountId_id_idx" ON "FileActivity"("accountId", "id");

-- CreateIndex
CREATE INDEX "FileActivity_at_idx" ON "FileActivity"("at");

-- AddForeignKey
ALTER TABLE "FileActivity" ADD CONSTRAINT "FileActivity_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
