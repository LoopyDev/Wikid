-- The view a database opens on (none: the table of all its rows)
ALTER TABLE "Database" ADD COLUMN "defaultViewId" UUID;

CREATE UNIQUE INDEX "Database_defaultViewId_key" ON "Database"("defaultViewId");

ALTER TABLE "Database" ADD CONSTRAINT "Database_defaultViewId_fkey" FOREIGN KEY ("defaultViewId") REFERENCES "DatabaseView"("id") ON DELETE SET NULL ON UPDATE CASCADE;
