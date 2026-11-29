CREATE TYPE "public"."attempt_mode" AS ENUM('session', 'past_paper', 'mock', 'assignment_guided', 'assignment_help');--> statement-breakpoint
CREATE TYPE "public"."key_status" AS ENUM('unkeyed', 'proposed', 'verified', 'disputed');--> statement-breakpoint
CREATE TYPE "public"."key_class" AS ENUM('computable', 'code', 'closed', 'open');--> statement-breakpoint
CREATE TYPE "public"."key_evidence_source" AS ENUM('mark_scheme', 'tool', 'solve', 'ai_review', 'ai_marking_points', 'human');--> statement-breakpoint
CREATE TYPE "public"."key_evidence_verdict" AS ENUM('proposes', 'approves', 'rejects', 'unsure', 'verify', 'dispute');--> statement-breakpoint
CREATE TYPE "public"."past_item_type" AS ENUM('mcq', 'exact_value', 'calculation', 'short_answer', 'essay', 'code');--> statement-breakpoint
CREATE TYPE "public"."past_paper_status" AS ENUM('awaiting_map', 'extracting', 'review', 'confirmed', 'failed');--> statement-breakpoint
CREATE TABLE "past_paper" (
	"id" text PRIMARY KEY NOT NULL,
	"upload_id" text NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text NOT NULL,
	"year" integer,
	"session" text,
	"semester" "module_semester",
	"label" text,
	"status" "past_paper_status" DEFAULT 'extracting' NOT NULL,
	"item_count" integer DEFAULT 0 NOT NULL,
	"share_requested" boolean DEFAULT false NOT NULL,
	"note_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	CONSTRAINT "past_paper_upload_id_unique" UNIQUE("upload_id"),
	CONSTRAINT "past_paper_year_range" CHECK ("past_paper"."year" IS NULL OR ("past_paper"."year" BETWEEN 1990 AND 2100)),
	CONSTRAINT "past_paper_session_len" CHECK ("past_paper"."session" IS NULL OR char_length("past_paper"."session") <= 20),
	CONSTRAINT "past_paper_label_len" CHECK ("past_paper"."label" IS NULL OR char_length("past_paper"."label") <= 80)
);
--> statement-breakpoint
CREATE TABLE "past_question" (
	"question_id" text PRIMARY KEY NOT NULL,
	"module_id" text NOT NULL,
	"source_kind" text NOT NULL,
	"item_type" "past_item_type" NOT NULL,
	"key_class" "key_class" NOT NULL,
	"number" text NOT NULL,
	"parent_number" text,
	"stem_id" text,
	"marks" real,
	"year" integer,
	"session" text,
	"paper_label" text,
	"fingerprint" text NOT NULL,
	"simhash" text NOT NULL,
	"number_tokens" text NOT NULL,
	"needs_diagram" boolean DEFAULT false NOT NULL,
	"diagram_note" text,
	"diagram_page" integer,
	"needs_tag" boolean DEFAULT false NOT NULL,
	"alias_of" text,
	"pinned_shared" boolean DEFAULT false NOT NULL,
	"confirmed_at" timestamp with time zone,
	"scrubbed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "past_question_source_kind" CHECK ("past_question"."source_kind" IN ('past_paper', 'assignment')),
	CONSTRAINT "past_question_marks_positive" CHECK ("past_question"."marks" IS NULL OR "past_question"."marks" > 0)
);
--> statement-breakpoint
CREATE TABLE "past_question_contribution" (
	"id" text PRIMARY KEY NOT NULL,
	"question_id" text NOT NULL,
	"user_id" text NOT NULL,
	"paper_id" text,
	"upload_id" text,
	"number" text NOT NULL,
	"shared_at" timestamp with time zone,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "question_key_evidence" (
	"id" text PRIMARY KEY NOT NULL,
	"question_id" text NOT NULL,
	"key_version" integer NOT NULL,
	"source" "key_evidence_source" NOT NULL,
	"verdict" "key_evidence_verdict" NOT NULL,
	"answer" text,
	"marking" jsonb,
	"target_key" text,
	"provider" text,
	"model" text,
	"trace_id" text,
	"actor_id" text,
	"actor_role" text,
	"upload_id" text,
	"note" text,
	"confidence" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	CONSTRAINT "question_key_evidence_answer_len" CHECK ("question_key_evidence"."answer" IS NULL OR char_length("question_key_evidence"."answer") <= 2000),
	CONSTRAINT "question_key_evidence_note_len" CHECK ("question_key_evidence"."note" IS NULL OR char_length("question_key_evidence"."note") <= 1000),
	CONSTRAINT "question_key_evidence_actor_role" CHECK ("question_key_evidence"."actor_role" IS NULL OR "question_key_evidence"."actor_role" IN ('admin', 'teacher'))
);
--> statement-breakpoint
CREATE TABLE "question_stem" (
	"id" text PRIMARY KEY NOT NULL,
	"module_id" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "question_stem_text_len" CHECK (char_length("question_stem"."text") <= 8000)
);
--> statement-breakpoint
ALTER TABLE "attempt" ALTER COLUMN "session_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "attempt" ADD COLUMN "mode" "attempt_mode" DEFAULT 'session' NOT NULL;--> statement-breakpoint
ALTER TABLE "attempt" ADD COLUMN "regraded_outcome" "attempt_outcome";--> statement-breakpoint
ALTER TABLE "attempt" ADD COLUMN "regraded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "attempt" ADD COLUMN "voided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "question" ADD COLUMN "key_status" "key_status";--> statement-breakpoint
ALTER TABLE "question" ADD COLUMN "key_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "question" ADD COLUMN "key_rule" text;--> statement-breakpoint
ALTER TABLE "question" ADD COLUMN "key_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "past_paper" ADD CONSTRAINT "past_paper_upload_id_material_upload_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."material_upload"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "past_paper" ADD CONSTRAINT "past_paper_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "past_paper" ADD CONSTRAINT "past_paper_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "past_question" ADD CONSTRAINT "past_question_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "past_question" ADD CONSTRAINT "past_question_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "past_question" ADD CONSTRAINT "past_question_stem_id_question_stem_id_fk" FOREIGN KEY ("stem_id") REFERENCES "public"."question_stem"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "past_question" ADD CONSTRAINT "past_question_alias_of_question_id_fk" FOREIGN KEY ("alias_of") REFERENCES "public"."question"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "past_question_contribution" ADD CONSTRAINT "past_question_contribution_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "past_question_contribution" ADD CONSTRAINT "past_question_contribution_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "past_question_contribution" ADD CONSTRAINT "past_question_contribution_paper_id_past_paper_id_fk" FOREIGN KEY ("paper_id") REFERENCES "public"."past_paper"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "past_question_contribution" ADD CONSTRAINT "past_question_contribution_upload_id_material_upload_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."material_upload"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_key_evidence" ADD CONSTRAINT "question_key_evidence_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_key_evidence" ADD CONSTRAINT "question_key_evidence_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_key_evidence" ADD CONSTRAINT "question_key_evidence_upload_id_material_upload_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."material_upload"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_stem" ADD CONSTRAINT "question_stem_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "past_paper_user_module_idx" ON "past_paper" USING btree ("user_id","module_id","created_at");--> statement-breakpoint
CREATE INDEX "past_question_module_fingerprint_idx" ON "past_question" USING btree ("module_id","fingerprint");--> statement-breakpoint
CREATE INDEX "past_question_module_confirmed_idx" ON "past_question" USING btree ("module_id","confirmed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "past_question_contribution_question_user_uq" ON "past_question_contribution" USING btree ("question_id","user_id");--> statement-breakpoint
CREATE INDEX "past_question_contribution_user_idx" ON "past_question_contribution" USING btree ("user_id","question_id");--> statement-breakpoint
CREATE INDEX "past_question_contribution_active_idx" ON "past_question_contribution" USING btree ("question_id") WHERE "past_question_contribution"."withdrawn_at" IS NULL;--> statement-breakpoint
CREATE INDEX "question_key_evidence_question_idx" ON "question_key_evidence" USING btree ("question_id","created_at");--> statement-breakpoint
CREATE INDEX "question_key_evidence_upload_idx" ON "question_key_evidence" USING btree ("upload_id");--> statement-breakpoint
CREATE INDEX "attempt_question_idx" ON "attempt" USING btree ("question_id","created_at");--> statement-breakpoint
CREATE INDEX "question_key_status_idx" ON "question" USING btree ("key_status") WHERE "question"."key_status" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "attempt" ADD CONSTRAINT "attempt_session_mode" CHECK (("attempt"."mode" = 'session') = ("attempt"."session_id" IS NOT NULL));