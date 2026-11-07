CREATE TABLE "course_generation_attempt" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "course_generation_attempt" ADD CONSTRAINT "course_generation_attempt_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "course_generation_attempt_user_created_idx" ON "course_generation_attempt" USING btree ("user_id","created_at");
--> statement-breakpoint
-- Preserve existing successful generations in the rolling quota when upgrading.
INSERT INTO "course_generation_attempt" ("id", "user_id", "created_at")
SELECT 'legacy-' || "id", "created_by", "created_at"
FROM "curriculum"
WHERE "created_by" IS NOT NULL AND "status" = 'generated'
ON CONFLICT ("id") DO NOTHING;
