-- Sprints: time-boxes that tasks and sub-tasks are planned into.
CREATE TYPE "SprintStatus" AS ENUM ('PLANNED', 'ACTIVE', 'COMPLETED');

CREATE TABLE "Sprint" (
  "id" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "number" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "goal" TEXT,
  "startDate" DATE NOT NULL,
  "endDate" DATE NOT NULL,
  "status" "SprintStatus" NOT NULL DEFAULT 'PLANNED',
  "startedAt" TIMESTAMPTZ(3),
  "completedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "Sprint_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Sprint_dates_check" CHECK ("endDate" >= "startDate")
);
CREATE UNIQUE INDEX "Sprint_projectId_number_key" ON "Sprint"("projectId", "number");
CREATE INDEX "Sprint_projectId_startDate_idx" ON "Sprint"("projectId", "startDate");
-- at most one running sprint per project
CREATE UNIQUE INDEX "Sprint_one_active_per_project" ON "Sprint"("projectId") WHERE "status" = 'ACTIVE';
ALTER TABLE "Sprint" ADD CONSTRAINT "Sprint_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "WorkItem" ADD COLUMN "sprintId" UUID;
CREATE INDEX "WorkItem_sprintId_idx" ON "WorkItem"("sprintId");
ALTER TABLE "WorkItem" ADD CONSTRAINT "WorkItem_sprintId_fkey" FOREIGN KEY ("sprintId") REFERENCES "Sprint"("id") ON DELETE SET NULL ON UPDATE CASCADE;
