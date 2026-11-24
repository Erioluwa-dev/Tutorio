CREATE TABLE "key_job_state" (
	"question_id" text PRIMARY KEY NOT NULL,
	"runs" integer DEFAULT 0 NOT NULL,
	"last_run_at" timestamp with time zone,
	"next_eligible_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_outcome" text,
	CONSTRAINT "key_job_state_runs_nonnegative" CHECK ("key_job_state"."runs" >= 0)
);
--> statement-breakpoint
CREATE TABLE "key_spend" (
	"module_id" text NOT NULL,
	"day" date NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"tokens" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "key_spend_module_id_day_pk" PRIMARY KEY("module_id","day")
);
--> statement-breakpoint
CREATE TABLE "mark_scheme_link" (
	"upload_id" text PRIMARY KEY NOT NULL,
	"paper_id" text NOT NULL,
	"user_id" text NOT NULL,
	"status" text NOT NULL,
	"matched" integer DEFAULT 0 NOT NULL,
	"unmatched" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mark_scheme_link_status" CHECK ("mark_scheme_link"."status" IN ('pending', 'matched', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "key_job_state" ADD CONSTRAINT "key_job_state_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "key_spend" ADD CONSTRAINT "key_spend_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mark_scheme_link" ADD CONSTRAINT "mark_scheme_link_upload_id_material_upload_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."material_upload"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mark_scheme_link" ADD CONSTRAINT "mark_scheme_link_paper_id_past_paper_id_fk" FOREIGN KEY ("paper_id") REFERENCES "public"."past_paper"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mark_scheme_link" ADD CONSTRAINT "mark_scheme_link_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "key_job_state_eligible_idx" ON "key_job_state" USING btree ("next_eligible_at");--> statement-breakpoint
CREATE INDEX "mark_scheme_link_paper_idx" ON "mark_scheme_link" USING btree ("paper_id");