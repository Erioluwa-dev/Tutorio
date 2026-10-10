CREATE TYPE "public"."verification_tier" AS ENUM('computed', 'grounded', 'model_agreed', 'unverified');--> statement-breakpoint
CREATE TABLE "fact_card" (
	"id" text PRIMARY KEY NOT NULL,
	"syllabus_code" text NOT NULL,
	"subject" text NOT NULL,
	"text" text NOT NULL,
	"version" text DEFAULT '1' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "formula" (
	"id" text PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"expression" text NOT NULL,
	"units" text,
	"constants" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "question_template" (
	"id" text PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"approved_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "question" ADD COLUMN "verification_tier" "verification_tier" DEFAULT 'unverified' NOT NULL;--> statement-breakpoint
ALTER TABLE "question" ADD COLUMN "template_id" text;--> statement-breakpoint
ALTER TABLE "question" ADD COLUMN "params" jsonb;--> statement-breakpoint
ALTER TABLE "question" ADD COLUMN "grading" jsonb;--> statement-breakpoint
UPDATE "question" SET "verification_tier" = 'grounded' WHERE "source" = 'authored';--> statement-breakpoint
UPDATE "question" SET "verification_tier" = 'model_agreed' WHERE "source" = 'generated' AND "answer_type" != 'free_text';--> statement-breakpoint
ALTER TABLE "question_template" ADD CONSTRAINT "question_template_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fact_card_syllabus_idx" ON "fact_card" USING btree ("syllabus_code");--> statement-breakpoint
CREATE INDEX "formula_subject_idx" ON "formula" USING btree ("subject");