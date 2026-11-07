CREATE TABLE "working_photo_attempt" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "working_photo_attempt" ADD CONSTRAINT "working_photo_attempt_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "working_photo_attempt_user_created_idx" ON "working_photo_attempt" USING btree ("user_id","created_at");
--> statement-breakpoint
-- Preserve earlier photo attempts, counting one reservation per trace rather than per failover target.
INSERT INTO "working_photo_attempt" ("id", "user_id", "created_at")
SELECT 'legacy-' || "trace_id", "user_id", min("created_at")
FROM "agent_run"
WHERE "role" = 'working.transcribe' AND "user_id" IS NOT NULL
GROUP BY "user_id", "trace_id"
ON CONFLICT ("id") DO NOTHING;
