CREATE TABLE "exam_proposal" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text NOT NULL,
	"exam_at" timestamp with time zone NOT NULL,
	"format" text,
	"venue" text,
	"upload_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "module_exam" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text NOT NULL,
	"exam_at" timestamp with time zone NOT NULL,
	"format" text,
	"source" text NOT NULL,
	"upload_id" text,
	"confirmed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "exam_proposal" ADD CONSTRAINT "exam_proposal_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exam_proposal" ADD CONSTRAINT "exam_proposal_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exam_proposal" ADD CONSTRAINT "exam_proposal_upload_id_material_upload_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."material_upload"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_exam" ADD CONSTRAINT "module_exam_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_exam" ADD CONSTRAINT "module_exam_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_exam" ADD CONSTRAINT "module_exam_upload_id_material_upload_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."material_upload"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "exam_proposal_user_module_idx" ON "exam_proposal" USING btree ("user_id","module_id");--> statement-breakpoint
CREATE UNIQUE INDEX "module_exam_user_module_uq" ON "module_exam" USING btree ("user_id","module_id");--> statement-breakpoint
CREATE INDEX "module_exam_user_idx" ON "module_exam" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "exam_proposal_source_uq" ON "exam_proposal" USING btree ("user_id","module_id","upload_id","exam_at");



--> statement-breakpoint
ALTER TABLE "module_exam" ADD CONSTRAINT "module_exam_format_length_ck" CHECK ("module_exam"."format" is null or char_length("module_exam"."format") <= 40);--> statement-breakpoint
ALTER TABLE "module_exam" ADD CONSTRAINT "module_exam_source_ck" CHECK ("module_exam"."source" in ('timetable', 'manual'));
