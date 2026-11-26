CREATE TYPE "public"."assignment_mode" AS ENUM('guided', 'help');--> statement-breakpoint
CREATE TABLE "assignment" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text NOT NULL,
	"upload_id" text,
	"title" text NOT NULL,
	"due_at" timestamp with time zone,
	"mode" "assignment_mode" DEFAULT 'guided' NOT NULL,
	"mode_locked_by" text,
	"status" text DEFAULT 'review' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assignment_title_len" CHECK (char_length("assignment"."title") BETWEEN 1 AND 120),
	CONSTRAINT "assignment_status_valid" CHECK ("assignment"."status" IN ('review', 'ready'))
);
--> statement-breakpoint
CREATE TABLE "assignment_item" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"position" integer NOT NULL,
	"question_id" text NOT NULL,
	"hints_used" integer DEFAULT 0 NOT NULL,
	"help_viewed_at" timestamp with time zone,
	"last_attempt_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assignment_item_hints_range" CHECK ("assignment_item"."hints_used" BETWEEN 0 AND 4)
);
--> statement-breakpoint
ALTER TABLE "assignment" ADD CONSTRAINT "assignment_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment" ADD CONSTRAINT "assignment_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment" ADD CONSTRAINT "assignment_upload_id_material_upload_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."material_upload"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_item" ADD CONSTRAINT "assignment_item_assignment_id_assignment_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."assignment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_item" ADD CONSTRAINT "assignment_item_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_item" ADD CONSTRAINT "assignment_item_last_attempt_id_attempt_id_fk" FOREIGN KEY ("last_attempt_id") REFERENCES "public"."attempt"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assignment_user_module_idx" ON "assignment" USING btree ("user_id","module_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "assignment_item_position_uq" ON "assignment_item" USING btree ("assignment_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "assignment_item_question_uq" ON "assignment_item" USING btree ("assignment_id","question_id");