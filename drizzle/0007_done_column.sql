ALTER TABLE "columns" ADD COLUMN "role" text;--> statement-breakpoint
CREATE UNIQUE INDEX "columns_board_done_idx" ON "columns" USING btree ("board_id") WHERE "columns"."role" = 'done';--> statement-breakpoint
-- Existing boards: the column named "Done" (the right-most one, if several) counts as done.
UPDATE "columns" SET "role" = 'done'
FROM (
  SELECT DISTINCT ON ("board_id") "id"
  FROM "columns"
  WHERE lower(trim("name")) = 'done'
  ORDER BY "board_id", "position" DESC
) AS "done_column"
WHERE "columns"."id" = "done_column"."id";
--> statement-breakpoint
-- Devices with a cached board learn about the done column on their next synchronization: the
-- new revision makes them fetch a change set, which always includes the columns.
UPDATE "boards" SET "revision" = "revision" + 1;
