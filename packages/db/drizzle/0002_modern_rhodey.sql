CREATE TABLE "curriculum_alias" (
	"key" text PRIMARY KEY NOT NULL,
	"curriculum_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "curriculum" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "curriculum" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "curriculum_alias" ADD CONSTRAINT "curriculum_alias_curriculum_id_curriculum_id_fk" FOREIGN KEY ("curriculum_id") REFERENCES "public"."curriculum"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "curriculum" ADD CONSTRAINT "curriculum_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "curriculum_created_by_idx" ON "curriculum" USING btree ("created_by","created_at");