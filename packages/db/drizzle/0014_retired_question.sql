CREATE TABLE "retired_question" (
	"question_id" text PRIMARY KEY NOT NULL,
	"retired_by" text NOT NULL,
	"retired_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "question_report_user_question_uq";--> statement-breakpoint
ALTER TABLE "retired_question" ADD CONSTRAINT "retired_question_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "question_report_user_question_open_uq" ON "question_report" USING btree ("user_id","question_id") WHERE "question_report"."status" = 'open';