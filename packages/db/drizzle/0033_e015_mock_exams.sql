CREATE TYPE "public"."mock_status" AS ENUM('in_progress', 'submitted');--> statement-breakpoint
CREATE TABLE "mock_exam" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text NOT NULL,
	"status" "mock_status" DEFAULT 'in_progress' NOT NULL,
	"item_count" integer NOT NULL,
	"duration_sec" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"deadline_at" timestamp with time zone NOT NULL,
	"submitted_at" timestamp with time zone,
	"score" real,
	"max_score" real,
	"blueprint" jsonb NOT NULL,
	"result" jsonb,
	CONSTRAINT "mock_exam_count_ck" CHECK ("mock_exam"."item_count" between 10 and 40),
	CONSTRAINT "mock_exam_duration_ck" CHECK ("mock_exam"."duration_sec" > 0)
);
--> statement-breakpoint
CREATE TABLE "mock_exam_item" (
	"mock_id" text NOT NULL,
	"position" integer NOT NULL,
	"question_id" text NOT NULL,
	"concept_id" text NOT NULL,
	"marks" real NOT NULL,
	"response" text,
	"flagged" boolean DEFAULT false NOT NULL,
	"answered_at" timestamp with time zone,
	"attempt_id" text,
	"key_version" integer NOT NULL,
	CONSTRAINT "mock_exam_item_mock_id_position_pk" PRIMARY KEY("mock_id","position"),
	CONSTRAINT "mock_exam_item_response_len_ck" CHECK ("mock_exam_item"."response" is null or char_length("mock_exam_item"."response") <= 4000)
);
--> statement-breakpoint
ALTER TABLE "mock_exam" ADD CONSTRAINT "mock_exam_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_exam" ADD CONSTRAINT "mock_exam_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_exam_item" ADD CONSTRAINT "mock_exam_item_mock_id_mock_exam_id_fk" FOREIGN KEY ("mock_id") REFERENCES "public"."mock_exam"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_exam_item" ADD CONSTRAINT "mock_exam_item_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_exam_item" ADD CONSTRAINT "mock_exam_item_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_exam_item" ADD CONSTRAINT "mock_exam_item_attempt_id_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."attempt"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mock_exam_active_uq" ON "mock_exam" USING btree ("user_id","module_id") WHERE "mock_exam"."status" = 'in_progress';--> statement-breakpoint
CREATE INDEX "mock_exam_deadline_idx" ON "mock_exam" USING btree ("status","deadline_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mock_exam_item_question_uq" ON "mock_exam_item" USING btree ("mock_id","question_id");--> statement-breakpoint
CREATE INDEX "mock_exam_item_question_idx" ON "mock_exam_item" USING btree ("question_id");