-- Dashboard pages: a page kind of tiles showing live data, and where its layout is kept
ALTER TYPE "PageKind" ADD VALUE 'DASHBOARD';

ALTER TABLE "Page" ADD COLUMN "dashboard" JSONB;
