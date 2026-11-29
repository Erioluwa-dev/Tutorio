CREATE TYPE "public"."content_report_kind" AS ENUM('teaching', 'feedback', 'tutor', 'notes');--> statement-breakpoint
CREATE TYPE "public"."content_report_reason" AS ENUM('incorrect', 'unclear', 'other');--> statement-breakpoint
CREATE TABLE "content_report" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" "content_report_kind" NOT NULL,
	"target_key" text NOT NULL,
	"session_id" text,
	"concept_id" text,
	"note_id" text,
	"excerpt" text,
	"reason" "content_report_reason" NOT NULL,
	"note" text,
	"status" "question_review_status" DEFAULT 'open' NOT NULL,
	"reviewer" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "content_report" ADD CONSTRAINT "content_report_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_report" ADD CONSTRAINT "content_report_session_id_learning_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_report" ADD CONSTRAINT "content_report_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_report" ADD CONSTRAINT "content_report_note_id_study_note_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."study_note"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "content_report_user_target_open_uq" ON "content_report" USING btree ("user_id","target_key") WHERE "content_report"."status" = 'open';--> statement-breakpoint
CREATE INDEX "content_report_status_idx" ON "content_report" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "content_report_user_created_idx" ON "content_report" USING btree ("user_id","created_at");