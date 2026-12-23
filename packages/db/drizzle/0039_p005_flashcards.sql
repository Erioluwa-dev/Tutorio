CREATE TABLE "flashcard" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"course_id" text,
	"module_id" text,
	"upload_id" text NOT NULL,
	"chunk_id" text NOT NULL,
	"page" integer,
	"front" text NOT NULL,
	"back" text NOT NULL,
	"source_quote" text NOT NULL,
	"ease" real NOT NULL,
	"interval_days" integer DEFAULT 0 NOT NULL,
	"reps" integer DEFAULT 0 NOT NULL,
	"lapses" integer DEFAULT 0 NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flashcard_one_owner" CHECK (num_nonnulls("flashcard"."course_id", "flashcard"."module_id") = 1),
	CONSTRAINT "flashcard_page_ck" CHECK ("flashcard"."page" is null or "flashcard"."page" > 0)
);
--> statement-breakpoint
CREATE TABLE "flashcard_review" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"flashcard_id" text NOT NULL,
	"rating" text NOT NULL,
	"reviewed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "flashcard_review_rating_ck" CHECK ("flashcard_review"."rating" in ('again', 'hard', 'good', 'easy'))
);
--> statement-breakpoint
ALTER TABLE "flashcard" ADD CONSTRAINT "flashcard_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flashcard" ADD CONSTRAINT "flashcard_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flashcard" ADD CONSTRAINT "flashcard_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flashcard" ADD CONSTRAINT "flashcard_upload_id_material_upload_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."material_upload"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flashcard" ADD CONSTRAINT "flashcard_chunk_id_material_chunk_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."material_chunk"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flashcard_review" ADD CONSTRAINT "flashcard_review_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flashcard_review" ADD CONSTRAINT "flashcard_review_flashcard_id_flashcard_id_fk" FOREIGN KEY ("flashcard_id") REFERENCES "public"."flashcard"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "flashcard_upload_front_uq" ON "flashcard" USING btree ("upload_id","front");--> statement-breakpoint
CREATE INDEX "flashcard_user_due_idx" ON "flashcard" USING btree ("user_id","due_at");--> statement-breakpoint
CREATE INDEX "flashcard_user_course_idx" ON "flashcard" USING btree ("user_id","course_id");--> statement-breakpoint
CREATE INDEX "flashcard_user_module_idx" ON "flashcard" USING btree ("user_id","module_id");--> statement-breakpoint
CREATE INDEX "flashcard_review_card_idx" ON "flashcard_review" USING btree ("flashcard_id","reviewed_at");