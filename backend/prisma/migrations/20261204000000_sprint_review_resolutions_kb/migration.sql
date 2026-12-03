-- Sprint review: tasks carried over to another sprint before completion
ALTER TABLE "Sprint" ADD COLUMN "carriedOver" JSONB NOT NULL DEFAULT '[]';

-- Ticket resolution: how it was solved and the resolution document
ALTER TABLE "Ticket" ADD COLUMN "resolutionNote" TEXT;
ALTER TABLE "Ticket" ADD COLUMN "resolutionFileId" UUID;

-- Knowledge base: project, source ticket and attached document
ALTER TABLE "KnowledgeArticle" ADD COLUMN "projectId" UUID;
ALTER TABLE "KnowledgeArticle" ADD COLUMN "ticketId" UUID;
ALTER TABLE "KnowledgeArticle" ADD COLUMN "fileId" UUID;
ALTER TABLE "KnowledgeArticle" ADD CONSTRAINT "KnowledgeArticle_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "KnowledgeArticle_projectId_idx" ON "KnowledgeArticle"("projectId");
