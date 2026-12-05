-- CreateEnum
CREATE TYPE "CoverMode" AS ENUM ('FILE', 'ICON');

-- AlterTable
ALTER TABLE "Node" ADD COLUMN     "coverId" TEXT,
ADD COLUMN     "coverMode" "CoverMode";
