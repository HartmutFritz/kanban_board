ALTER TABLE "users" ADD COLUMN "vim_mode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "vim_config" text DEFAULT '' NOT NULL;