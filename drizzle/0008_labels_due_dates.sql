CREATE TABLE "labels" (
	"id" uuid PRIMARY KEY NOT NULL,
	"board_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text NOT NULL,
	"position" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "labels" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "due_date" date;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "labels_board_idx" ON "labels" USING btree ("board_id");--> statement-breakpoint
-- Existing tasks: the new fields get a version, so updates can name the version they expect.
UPDATE "tasks" SET "field_versions" = "field_versions"
  || jsonb_build_object('labels', "version"::text, 'dueDate', "version"::text);
--> statement-breakpoint
-- Devices with cached boards receive every task again once, now with labels and due dates.
UPDATE "boards" SET "revision" = "revision" + 1;
--> statement-breakpoint
UPDATE "tasks" SET "revision" = "boards"."revision" FROM "boards" WHERE "tasks"."board_id" = "boards"."id";
