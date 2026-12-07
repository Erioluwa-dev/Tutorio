CREATE TYPE "public"."credit_event_kind" AS ENUM('hold', 'charge', 'release');--> statement-breakpoint
CREATE TABLE "credit_event" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "credit_event_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" text NOT NULL,
	"job_id" text,
	"hold_id" bigint,
	"kind" "credit_event_kind" NOT NULL,
	"credits" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_event_credits_ck" CHECK ("credit_event"."credits" >= 0),
	CONSTRAINT "credit_event_hold_ck" CHECK (("credit_event"."kind" = 'hold') = ("credit_event"."hold_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "credit_event" ADD CONSTRAINT "credit_event_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_event" ADD CONSTRAINT "credit_event_job_id_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_event" ADD CONSTRAINT "credit_event_hold_id_credit_event_id_fk" FOREIGN KEY ("hold_id") REFERENCES "public"."credit_event"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_event_user_created_idx" ON "credit_event" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "credit_event_job_idx" ON "credit_event" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "credit_event_hold_idx" ON "credit_event" USING btree ("hold_id");