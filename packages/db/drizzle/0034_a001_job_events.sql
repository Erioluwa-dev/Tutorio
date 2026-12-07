CREATE TYPE "public"."job_event_kind" AS ENUM('stage', 'step', 'tool');--> statement-breakpoint
CREATE TYPE "public"."job_event_state" AS ENUM('pending', 'running', 'succeeded', 'failed');--> statement-breakpoint
CREATE TABLE "job_event" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "job_event_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"job_id" text NOT NULL,
	"user_id" text NOT NULL,
	"run_id" text NOT NULL,
	"parent_id" text,
	"kind" "job_event_kind" NOT NULL,
	"stage" text NOT NULL,
	"state" "job_event_state" NOT NULL,
	"counts" jsonb NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "job_event_stage_ck" CHECK ("job_event"."stage" ~ '^[A-Za-z0-9_.:-]{1,64}$'),
	CONSTRAINT "job_event_run_ck" CHECK ("job_event"."run_id" ~ '^[A-Za-z0-9_.:-]{1,64}$'),
	CONSTRAINT "job_event_parent_ck" CHECK ("job_event"."parent_id" IS NULL OR "job_event"."parent_id" ~ '^[A-Za-z0-9_.:-]{1,64}$'),
	CONSTRAINT "job_event_counts_ck" CHECK (jsonb_typeof("job_event"."counts") = 'object' AND ("job_event"."counts" - 'done' - 'total' - 'passed' - 'failed') = '{}'::jsonb AND NOT jsonb_path_exists("job_event"."counts", '$.* ? (@.type() != "number")'))
);
--> statement-breakpoint
ALTER TABLE "job_event" ADD CONSTRAINT "job_event_job_id_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_event" ADD CONSTRAINT "job_event_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_event_job_seq_idx" ON "job_event" USING btree ("job_id","seq");