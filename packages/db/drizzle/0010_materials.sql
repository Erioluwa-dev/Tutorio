CREATE TYPE "public"."material_status" AS ENUM('processing', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "material_chunk" (
	"id" text PRIMARY KEY NOT NULL,
	"upload_id" text NOT NULL,
	"user_id" text NOT NULL,
	"course_id" text NOT NULL,
	"position" integer NOT NULL,
	"text" text NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', "text")) STORED
);
--> statement-breakpoint
CREATE TABLE "material_chunk_concept" (
	"chunk_id" text NOT NULL,
	"concept_id" text NOT NULL,
	"user_id" text NOT NULL,
	CONSTRAINT "material_chunk_concept_chunk_id_concept_id_pk" PRIMARY KEY("chunk_id","concept_id")
);
--> statement-breakpoint
CREATE TABLE "material_upload" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"course_id" text NOT NULL,
	"file_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"storage_key" text NOT NULL,
	"status" "material_status" DEFAULT 'processing' NOT NULL,
	"note_code" text,
	"extraction" text,
	"chunk_count" integer DEFAULT 0 NOT NULL,
	"mapped_chunk_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "material_upload_log" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "material_chunk" ADD CONSTRAINT "material_chunk_upload_id_material_upload_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."material_upload"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_chunk" ADD CONSTRAINT "material_chunk_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_chunk" ADD CONSTRAINT "material_chunk_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_chunk_concept" ADD CONSTRAINT "material_chunk_concept_chunk_id_material_chunk_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."material_chunk"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_chunk_concept" ADD CONSTRAINT "material_chunk_concept_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_chunk_concept" ADD CONSTRAINT "material_chunk_concept_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_upload" ADD CONSTRAINT "material_upload_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_upload" ADD CONSTRAINT "material_upload_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_upload_log" ADD CONSTRAINT "material_upload_log_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "material_chunk_upload_idx" ON "material_chunk" USING btree ("upload_id","position");--> statement-breakpoint
CREATE INDEX "material_chunk_owner_idx" ON "material_chunk" USING btree ("user_id","course_id");--> statement-breakpoint
CREATE INDEX "material_chunk_search_idx" ON "material_chunk" USING gin ("search");--> statement-breakpoint
CREATE INDEX "material_chunk_concept_concept_idx" ON "material_chunk_concept" USING btree ("user_id","concept_id");--> statement-breakpoint
CREATE INDEX "material_upload_user_course_idx" ON "material_upload" USING btree ("user_id","course_id","created_at");--> statement-breakpoint
CREATE INDEX "material_upload_log_user_idx" ON "material_upload_log" USING btree ("user_id","created_at");