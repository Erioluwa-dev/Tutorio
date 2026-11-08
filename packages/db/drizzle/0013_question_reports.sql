CREATE TYPE "public"."question_report_reason" AS ENUM('wrong_answer', 'unclear', 'typo', 'other');--> statement-breakpoint
CREATE TYPE "public"."question_review_status" AS ENUM('open', 'reviewed', 'dismissed');--> statement-breakpoint
CREATE TABLE "question_flag" (
	"question_id" text NOT NULL,
	"reason" text NOT NULL,
	"status" "question_review_status" DEFAULT 'open' NOT NULL,
	"details" jsonb NOT NULL,
	"reviewer" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "question_flag_question_id_reason_pk" PRIMARY KEY("question_id","reason")
);
--> statement-breakpoint
CREATE TABLE "question_report" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"question_id" text NOT NULL,
	"session_id" text,
	"reason" "question_report_reason" NOT NULL,
	"note" text,
	"status" "question_review_status" DEFAULT 'open' NOT NULL,
	"reviewer" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "question_flag" ADD CONSTRAINT "question_flag_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_report" ADD CONSTRAINT "question_report_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_report" ADD CONSTRAINT "question_report_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_report" ADD CONSTRAINT "question_report_session_id_learning_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "question_flag_status_idx" ON "question_flag" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "question_report_user_question_uq" ON "question_report" USING btree ("user_id","question_id");--> statement-breakpoint
CREATE INDEX "question_report_status_idx" ON "question_report" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "question_report_question_idx" ON "question_report" USING btree ("question_id");--> statement-breakpoint
CREATE INDEX "question_report_user_created_idx" ON "question_report" USING btree ("user_id","created_at");