CREATE TABLE "user_role" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"institution" text NOT NULL,
	"module_codes" jsonb,
	"granted_by" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	CONSTRAINT "user_role_teacher" CHECK ("user_role"."role" = 'teacher')
);
--> statement-breakpoint
ALTER TABLE "question_key_evidence" ADD COLUMN "legacy_baseline" jsonb;--> statement-breakpoint
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_role_active_user_uq" ON "user_role" USING btree ("user_id") WHERE "user_role"."revoked_at" IS NULL;