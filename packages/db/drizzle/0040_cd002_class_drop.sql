CREATE TYPE "public"."class_drop_status" AS ENUM('processing', 'ready');--> statement-breakpoint
CREATE TABLE "class_drop" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text NOT NULL,
	"title" text NOT NULL,
	"taught_on" date NOT NULL,
	"status" "class_drop_status" DEFAULT 'processing' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "material_upload" ADD COLUMN "drop_id" text;--> statement-breakpoint
ALTER TABLE "material_upload" ADD COLUMN "drop_position" integer;--> statement-breakpoint
ALTER TABLE "material_upload" ADD COLUMN "content_hash" text;--> statement-breakpoint
ALTER TABLE "class_drop" ADD CONSTRAINT "class_drop_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_drop" ADD CONSTRAINT "class_drop_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "class_drop_user_module_idx" ON "class_drop" USING btree ("user_id","module_id","taught_on");--> statement-breakpoint
ALTER TABLE "material_upload" ADD CONSTRAINT "material_upload_drop_id_class_drop_id_fk" FOREIGN KEY ("drop_id") REFERENCES "public"."class_drop"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "material_upload_drop_idx" ON "material_upload" USING btree ("drop_id","drop_position");--> statement-breakpoint
CREATE INDEX "material_upload_user_hash_idx" ON "material_upload" USING btree ("user_id","module_id","content_hash");