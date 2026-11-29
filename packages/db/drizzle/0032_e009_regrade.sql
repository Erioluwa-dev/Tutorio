CREATE TABLE "attempt_regrade" (
	"id" text PRIMARY KEY NOT NULL,
	"attempt_id" text NOT NULL,
	"user_id" text NOT NULL,
	"question_id" text NOT NULL,
	"key_version" integer NOT NULL,
	"from_outcome" "attempt_outcome" NOT NULL,
	"to_outcome" "attempt_outcome",
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attempt_regrade_reason_check" CHECK ("attempt_regrade"."reason" in ('key_changed', 'retired'))
);
--> statement-breakpoint
CREATE TABLE "question_regrade_state" (
	"question_id" text PRIMARY KEY NOT NULL,
	"regraded_version" integer DEFAULT 0 NOT NULL,
	"voided" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "student_notice" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"question_id" text,
	"concept_id" text,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "student_notice_kind_check" CHECK ("student_notice"."kind" in ('key_corrected', 'question_retired'))
);
--> statement-breakpoint
ALTER TABLE "attempt_regrade" ADD CONSTRAINT "attempt_regrade_attempt_id_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."attempt"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attempt_regrade" ADD CONSTRAINT "attempt_regrade_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attempt_regrade" ADD CONSTRAINT "attempt_regrade_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_regrade_state" ADD CONSTRAINT "question_regrade_state_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_notice" ADD CONSTRAINT "student_notice_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_notice" ADD CONSTRAINT "student_notice_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_notice" ADD CONSTRAINT "student_notice_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attempt_regrade_question_version_idx" ON "attempt_regrade" USING btree ("question_id","key_version");--> statement-breakpoint
CREATE UNIQUE INDEX "student_notice_user_question_uq" ON "student_notice" USING btree ("user_id","question_id");--> statement-breakpoint
CREATE INDEX "student_notice_user_read_created_idx" ON "student_notice" USING btree ("user_id","read_at","created_at");