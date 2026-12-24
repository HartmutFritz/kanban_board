CREATE TABLE "task_tombstones" (
	"board_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_tombstones_board_id_task_id_pk" PRIMARY KEY("board_id","task_id")
);
--> statement-breakpoint
DROP INDEX "tasks_board_idx";--> statement-breakpoint
ALTER TABLE "boards" ADD COLUMN "history_from" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "task_tombstones" ADD CONSTRAINT "task_tombstones_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_tombstones_board_revision_idx" ON "task_tombstones" USING btree ("board_id","revision");--> statement-breakpoint
CREATE INDEX "task_tombstones_deleted_idx" ON "task_tombstones" USING btree ("deleted_at");--> statement-breakpoint
CREATE INDEX "tasks_board_revision_idx" ON "tasks" USING btree ("board_id","revision");--> statement-breakpoint
-- Deletions before this migration left no tombstones, so change sets start at each board's
-- current revision. Clients with an older revision receive one full board first.
UPDATE "boards" SET "history_from" = "revision";
