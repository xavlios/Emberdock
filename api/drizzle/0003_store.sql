ALTER TABLE "apps" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "apps" ADD COLUMN "tags" text[] DEFAULT '{}'::text[] NOT NULL;