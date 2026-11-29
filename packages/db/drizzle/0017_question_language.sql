CREATE TYPE "public"."code_language" AS ENUM('python', 'c');--> statement-breakpoint
ALTER TABLE "question" ADD COLUMN "language" "code_language" DEFAULT 'python' NOT NULL;--> statement-breakpoint
ALTER TABLE "question" ADD COLUMN "code_input" text;--> statement-breakpoint
ALTER TABLE "question" ADD COLUMN "code_files" jsonb;