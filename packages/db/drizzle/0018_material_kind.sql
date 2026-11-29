-- Backfill: every existing upload came from T-005 and was a study material, so ADD COLUMN ... DEFAULT 'notes' NOT NULL
-- gives each existing row kind = 'notes'. Existing rows all have course_id set and module_id null, so they already
-- satisfy the one-owner checks added at the end.
CREATE TYPE "public"."material_kind" AS ENUM('syllabus', 'notes', 'past_paper', 'mark_scheme', 'assignment', 'timetable', 'other');--> statement-breakpoint
ALTER TABLE "material_chunk" ALTER COLUMN "course_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "material_upload" ALTER COLUMN "course_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "material_chunk" ADD COLUMN "module_id" text;--> statement-breakpoint
ALTER TABLE "material_upload" ADD COLUMN "module_id" text;--> statement-breakpoint
ALTER TABLE "material_upload" ADD COLUMN "kind" "material_kind" DEFAULT 'notes' NOT NULL;--> statement-breakpoint
ALTER TABLE "material_chunk" ADD CONSTRAINT "material_chunk_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_upload" ADD CONSTRAINT "material_upload_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "material_chunk_module_idx" ON "material_chunk" USING btree ("user_id","module_id");--> statement-breakpoint
CREATE INDEX "material_upload_user_module_idx" ON "material_upload" USING btree ("user_id","module_id","created_at");--> statement-breakpoint
ALTER TABLE "material_chunk" ADD CONSTRAINT "material_chunk_one_owner" CHECK (num_nonnulls("material_chunk"."course_id", "material_chunk"."module_id") = 1);--> statement-breakpoint
ALTER TABLE "material_upload" ADD CONSTRAINT "material_upload_one_owner" CHECK (num_nonnulls("material_upload"."course_id", "material_upload"."module_id") = 1);