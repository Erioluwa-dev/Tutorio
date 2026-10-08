CREATE TYPE "public"."agent_run_status" AS ENUM('succeeded', 'failed', 'invalid_output', 'timed_out');--> statement-breakpoint
CREATE TYPE "public"."answer_type" AS ENUM('multiple_choice', 'exact_value', 'free_text');--> statement-breakpoint
CREATE TYPE "public"."confidence_level" AS ENUM('low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "public"."error_type" AS ENUM('conceptual', 'procedural', 'interpretation', 'careless', 'syntax_format', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."graded_by" AS ENUM('deterministic', 'llm');--> statement-breakpoint
CREATE TYPE "public"."mastery_state" AS ENUM('UNKNOWN', 'INTRODUCED', 'DEVELOPING', 'PROFICIENT', 'MASTERED', 'REGRESSED');--> statement-breakpoint
CREATE TYPE "public"."misconception_status" AS ENUM('active', 'resolved');--> statement-breakpoint
CREATE TYPE "public"."attempt_outcome" AS ENUM('correct', 'partially_correct', 'incorrect', 'insufficient_evidence');--> statement-breakpoint
CREATE TYPE "public"."session_status" AS ENUM('CREATED', 'DIAGNOSTIC', 'TEACHING', 'PRACTICE', 'FEEDBACK', 'RETEACH', 'PREREQUISITE_CHECK', 'TRANSFER', 'MASTERY_UPDATE', 'NEXT_ACTION', 'COMPLETED', 'PAUSED');--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_run" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text,
	"user_id" text,
	"trace_id" text NOT NULL,
	"role" text NOT NULL,
	"tier" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"status" "agent_run_status" NOT NULL,
	"input_reference" text,
	"output" jsonb,
	"confidence" real,
	"latency_ms" integer,
	"tokens_in" integer,
	"tokens_out" integer,
	"cost_estimate" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attempt" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"question_id" text NOT NULL,
	"user_id" text NOT NULL,
	"concept_id" text NOT NULL,
	"response" text NOT NULL,
	"self_reported_confidence" "confidence_level",
	"max_hint_level" integer DEFAULT 0 NOT NULL,
	"outcome" "attempt_outcome" NOT NULL,
	"reasoning_quality" text,
	"graded_by" "graded_by" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "concept" (
	"id" text PRIMARY KEY NOT NULL,
	"curriculum_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"difficulty" integer NOT NULL,
	"position" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "concept_prerequisite" (
	"concept_id" text NOT NULL,
	"prerequisite_id" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "concept_prerequisite_concept_id_prerequisite_id_pk" PRIMARY KEY("concept_id","prerequisite_id")
);
--> statement-breakpoint
CREATE TABLE "course" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"curriculum_id" text NOT NULL,
	"self_reported_confidence" "confidence_level",
	"level" text,
	"target_date" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "curriculum" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"version" text NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "curriculum_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "error_diagnosis" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"attempt_id" text NOT NULL,
	"error_type" "error_type" NOT NULL,
	"misconception_type_id" text,
	"explanation" text NOT NULL,
	"confidence" real NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hint_event" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"session_id" text NOT NULL,
	"question_id" text NOT NULL,
	"attempt_id" text,
	"level" integer NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_recommendation" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"session_id" text,
	"concept_id" text NOT NULL,
	"action" text NOT NULL,
	"reason" text NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "learning_session" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"course_id" text NOT NULL,
	"target_concept_id" text NOT NULL,
	"state" "session_status" NOT NULL,
	"session_data" jsonb NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "mastery_event" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"concept_id" text NOT NULL,
	"from_state" "mastery_state" NOT NULL,
	"to_state" "mastery_state" NOT NULL,
	"rule" text NOT NULL,
	"evidence_attempt_ids" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mastery_record" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"concept_id" text NOT NULL,
	"state" "mastery_state" DEFAULT 'UNKNOWN' NOT NULL,
	"evidence_count" integer DEFAULT 0 NOT NULL,
	"last_evaluated_at" timestamp with time zone,
	"next_review_at" timestamp with time zone,
	"regressed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "misconception_type" (
	"id" text PRIMARY KEY NOT NULL,
	"concept_id" text NOT NULL,
	"description" text NOT NULL,
	"indicators" jsonb NOT NULL,
	"position" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "question" (
	"id" text PRIMARY KEY NOT NULL,
	"curriculum_id" text NOT NULL,
	"concept_ids" jsonb NOT NULL,
	"variant_group" text NOT NULL,
	"difficulty" integer NOT NULL,
	"answer_type" "answer_type" NOT NULL,
	"prompt" text NOT NULL,
	"options" jsonb,
	"expected_answer" text,
	"rubric" text,
	"authored_hints" jsonb,
	"is_transfer" boolean NOT NULL,
	"source" text DEFAULT 'authored' NOT NULL,
	"position" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "student_misconception" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"misconception_type_id" text NOT NULL,
	"status" "misconception_status" DEFAULT 'active' NOT NULL,
	"evidence_count" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "user_profile" (
	"user_id" text PRIMARY KEY NOT NULL,
	"preferences" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run" ADD CONSTRAINT "agent_run_session_id_learning_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run" ADD CONSTRAINT "agent_run_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attempt" ADD CONSTRAINT "attempt_session_id_learning_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attempt" ADD CONSTRAINT "attempt_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attempt" ADD CONSTRAINT "attempt_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attempt" ADD CONSTRAINT "attempt_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "concept" ADD CONSTRAINT "concept_curriculum_id_curriculum_id_fk" FOREIGN KEY ("curriculum_id") REFERENCES "public"."curriculum"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "concept_prerequisite" ADD CONSTRAINT "concept_prerequisite_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "concept_prerequisite" ADD CONSTRAINT "concept_prerequisite_prerequisite_id_concept_id_fk" FOREIGN KEY ("prerequisite_id") REFERENCES "public"."concept"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course" ADD CONSTRAINT "course_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course" ADD CONSTRAINT "course_curriculum_id_curriculum_id_fk" FOREIGN KEY ("curriculum_id") REFERENCES "public"."curriculum"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "error_diagnosis" ADD CONSTRAINT "error_diagnosis_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "error_diagnosis" ADD CONSTRAINT "error_diagnosis_attempt_id_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."attempt"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "error_diagnosis" ADD CONSTRAINT "error_diagnosis_misconception_type_id_misconception_type_id_fk" FOREIGN KEY ("misconception_type_id") REFERENCES "public"."misconception_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hint_event" ADD CONSTRAINT "hint_event_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hint_event" ADD CONSTRAINT "hint_event_session_id_learning_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hint_event" ADD CONSTRAINT "hint_event_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hint_event" ADD CONSTRAINT "hint_event_attempt_id_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."attempt"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_recommendation" ADD CONSTRAINT "learning_recommendation_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_recommendation" ADD CONSTRAINT "learning_recommendation_session_id_learning_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_recommendation" ADD CONSTRAINT "learning_recommendation_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_session" ADD CONSTRAINT "learning_session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_session" ADD CONSTRAINT "learning_session_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_session" ADD CONSTRAINT "learning_session_target_concept_id_concept_id_fk" FOREIGN KEY ("target_concept_id") REFERENCES "public"."concept"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mastery_event" ADD CONSTRAINT "mastery_event_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mastery_event" ADD CONSTRAINT "mastery_event_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mastery_record" ADD CONSTRAINT "mastery_record_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mastery_record" ADD CONSTRAINT "mastery_record_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "misconception_type" ADD CONSTRAINT "misconception_type_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question" ADD CONSTRAINT "question_curriculum_id_curriculum_id_fk" FOREIGN KEY ("curriculum_id") REFERENCES "public"."curriculum"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_misconception" ADD CONSTRAINT "student_misconception_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_misconception" ADD CONSTRAINT "student_misconception_misconception_type_id_misconception_type_id_fk" FOREIGN KEY ("misconception_type_id") REFERENCES "public"."misconception_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_profile" ADD CONSTRAINT "user_profile_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_run_session_idx" ON "agent_run" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "agent_run_trace_idx" ON "agent_run" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "attempt_user_concept_idx" ON "attempt" USING btree ("user_id","concept_id","created_at");--> statement-breakpoint
CREATE INDEX "attempt_session_idx" ON "attempt" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "concept_curriculum_idx" ON "concept" USING btree ("curriculum_id");--> statement-breakpoint
CREATE INDEX "course_user_idx" ON "course" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "hint_session_question_idx" ON "hint_event" USING btree ("session_id","question_id");--> statement-breakpoint
CREATE INDEX "recommendation_user_idx" ON "learning_recommendation" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "session_user_idx" ON "learning_session" USING btree ("user_id","course_id");--> statement-breakpoint
CREATE INDEX "mastery_event_user_concept_idx" ON "mastery_event" USING btree ("user_id","concept_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mastery_record_user_concept_uq" ON "mastery_record" USING btree ("user_id","concept_id");--> statement-breakpoint
CREATE INDEX "misconception_concept_idx" ON "misconception_type" USING btree ("concept_id");--> statement-breakpoint
CREATE INDEX "question_curriculum_idx" ON "question" USING btree ("curriculum_id");--> statement-breakpoint
CREATE INDEX "question_variant_idx" ON "question" USING btree ("variant_group");--> statement-breakpoint
CREATE UNIQUE INDEX "student_misconception_uq" ON "student_misconception" USING btree ("user_id","misconception_type_id");