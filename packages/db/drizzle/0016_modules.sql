CREATE TYPE "public"."module_kind" AS ENUM('compulsory', 'elective');--> statement-breakpoint
CREATE TYPE "public"."module_semester" AS ENUM('first', 'second');--> statement-breakpoint
CREATE TABLE "module" (
	"id" text PRIMARY KEY NOT NULL,
	"institution" text NOT NULL,
	"programme" text NOT NULL,
	"level" integer NOT NULL,
	"semester" "module_semester" NOT NULL,
	"code" text NOT NULL,
	"title" text NOT NULL,
	"units" integer,
	"kind" "module_kind",
	"topics" jsonb NOT NULL,
	"domain" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "module_enrolment" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "module_enrolment" ADD CONSTRAINT "module_enrolment_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_enrolment" ADD CONSTRAINT "module_enrolment_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "module_institution_code_uq" ON "module" USING btree ("institution","code");--> statement-breakpoint
CREATE INDEX "module_listing_idx" ON "module" USING btree ("institution","level","semester");--> statement-breakpoint
CREATE UNIQUE INDEX "module_enrolment_user_module_uq" ON "module_enrolment" USING btree ("user_id","module_id");