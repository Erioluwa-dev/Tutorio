CREATE TABLE "material_chunk_page" (
	"chunk_id" text PRIMARY KEY NOT NULL,
	"page_from" integer NOT NULL,
	"page_to" integer NOT NULL,
	CONSTRAINT "material_chunk_page_range" CHECK ("material_chunk_page"."page_from" > 0 and "material_chunk_page"."page_to" >= "material_chunk_page"."page_from")
);
--> statement-breakpoint
CREATE TABLE "module_sheet" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text NOT NULL,
	"kind" text NOT NULL,
	"outline_topic" integer,
	"content" jsonb NOT NULL,
	"grounded_hash" text NOT NULL,
	"trace_id" text,
	"build_order" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_sheet_kind_topic" CHECK (("module_sheet"."kind" = 'summary' and "module_sheet"."outline_topic" is null)
      or ("module_sheet"."kind" = 'revision' and "module_sheet"."outline_topic" is not null and "module_sheet"."outline_topic" > 0))
);
--> statement-breakpoint
CREATE TABLE "note_generation_attempt" (
	"trace_id" text PRIMARY KEY NOT NULL,
	"build_order" bigint GENERATED ALWAYS AS IDENTITY (sequence name "note_generation_attempt_build_order_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
DROP INDEX "study_note_user_concept_uq";--> statement-breakpoint
ALTER TABLE "study_note" ADD COLUMN "course_id" text;--> statement-breakpoint
ALTER TABLE "study_note" ADD COLUMN "build_order" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "material_chunk_page" ADD CONSTRAINT "material_chunk_page_chunk_id_material_chunk_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."material_chunk"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_sheet" ADD CONSTRAINT "module_sheet_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_sheet" ADD CONSTRAINT "module_sheet_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_generation_attempt" ADD CONSTRAINT "note_generation_attempt_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "module_sheet_user_module_topic_uq" ON "module_sheet" USING btree ("user_id","module_id","kind",coalesce("outline_topic", 0));--> statement-breakpoint
CREATE INDEX "note_generation_attempt_user_created_idx" ON "note_generation_attempt" USING btree ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "study_note" ADD CONSTRAINT "study_note_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "study_note_user_course_concept_uq" ON "study_note" USING btree ("user_id","course_id","concept_id");--> statement-breakpoint
CREATE UNIQUE INDEX "study_note_user_concept_uq" ON "study_note" USING btree ("user_id","concept_id") WHERE "study_note"."course_id" is null;