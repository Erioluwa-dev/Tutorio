CREATE TABLE "module_language" (
	"module_id" text NOT NULL,
	"language" "code_language" NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "module_language_module_id_language_pk" PRIMARY KEY("module_id","language")
);
--> statement-breakpoint
CREATE TABLE "module_language_choice" (
	"user_id" text NOT NULL,
	"module_id" text NOT NULL,
	"language" "code_language" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_language_choice_user_id_module_id_pk" PRIMARY KEY("user_id","module_id")
);
--> statement-breakpoint
CREATE TABLE "question_language_tag" (
	"question_id" text PRIMARY KEY NOT NULL,
	"tag" text NOT NULL,
	CONSTRAINT "question_language_tag_tag_check" CHECK ("question_language_tag"."tag" in ('python', 'c', 'neutral'))
);
--> statement-breakpoint
ALTER TABLE "module_language" ADD CONSTRAINT "module_language_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_language_choice" ADD CONSTRAINT "module_language_choice_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_language_choice" ADD CONSTRAINT "module_language_choice_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_language_tag" ADD CONSTRAINT "question_language_tag_question_id_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."question"("id") ON DELETE cascade ON UPDATE no action;