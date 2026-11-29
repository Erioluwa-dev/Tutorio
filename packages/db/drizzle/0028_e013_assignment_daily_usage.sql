CREATE TABLE "assignment_daily_usage" (
	"user_id" text NOT NULL,
	"day" text NOT NULL,
	"mode" "assignment_mode" NOT NULL,
	"used" integer NOT NULL,
	CONSTRAINT "assignment_daily_usage_user_id_day_mode_pk" PRIMARY KEY("user_id","day","mode")
);
--> statement-breakpoint
ALTER TABLE "assignment_daily_usage" ADD CONSTRAINT "assignment_daily_usage_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;