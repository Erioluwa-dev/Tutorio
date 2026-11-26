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
ALTER TABLE "question" ADD COLUMN "key_marking" jsonb;--> statement-breakpoint
ALTER TABLE "question_key_evidence" ADD COLUMN "legacy_baseline" jsonb;--> statement-breakpoint
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_role_active_user_uq" ON "user_role" USING btree ("user_id") WHERE "user_role"."revoked_at" IS NULL;
--> statement-breakpoint
-- Preserve the winning weighted scheme for open keys already resolved by E-006/E-007.
UPDATE "question" AS q
SET "key_marking" = (
  SELECT e."marking"
  FROM "question_key_evidence" AS e
  WHERE e."question_id" = COALESCE(
    (SELECT p."alias_of" FROM "past_question" AS p WHERE p."question_id" = q."id"),
    q."id"
  )
    AND e."withdrawn_at" IS NULL
    AND e."marking" IS NOT NULL
    AND e."verdict" = 'proposes'
    AND ((q."key_rule" = 'open.mark_scheme' AND e."source" = 'mark_scheme')
      OR (q."key_rule" = 'open.ai_only' AND e."source" = 'ai_marking_points'))
  ORDER BY
    CASE WHEN q."key_rule" = 'open.mark_scheme' THEN e."created_at" END ASC,
    CASE WHEN q."key_rule" = 'open.mark_scheme' THEN e."id" END ASC,
    CASE WHEN q."key_rule" = 'open.ai_only' THEN e."created_at" END DESC,
    CASE WHEN q."key_rule" = 'open.ai_only' THEN e."id" END DESC
  LIMIT 1
)
WHERE q."key_rule" IN ('open.mark_scheme', 'open.ai_only');
