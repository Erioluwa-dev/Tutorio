CREATE TABLE "module_overlay" (
	"user_id" text NOT NULL,
	"module_id" text NOT NULL,
	"curriculum_id" text NOT NULL,
	"course_id" text NOT NULL,
	CONSTRAINT "module_overlay_user_id_module_id_pk" PRIMARY KEY("user_id","module_id"),
	CONSTRAINT "module_overlay_curriculum_id_unique" UNIQUE("curriculum_id"),
	CONSTRAINT "module_overlay_course_id_unique" UNIQUE("course_id")
);
--> statement-breakpoint
CREATE TABLE "overlay_concept_prerequisite" (
	"concept_id" text NOT NULL,
	"prerequisite_concept_id" text NOT NULL,
	CONSTRAINT "overlay_concept_prerequisite_concept_id_prerequisite_concept_id_pk" PRIMARY KEY("concept_id","prerequisite_concept_id")
);
--> statement-breakpoint
ALTER TABLE "class_drop_topic" ADD COLUMN "concept_id" text;--> statement-breakpoint
ALTER TABLE "class_drop_topic" ADD COLUMN "accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "curriculum" ADD COLUMN "owner_user_id" text;--> statement-breakpoint
ALTER TABLE "module_overlay" ADD CONSTRAINT "module_overlay_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_overlay" ADD CONSTRAINT "module_overlay_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_overlay" ADD CONSTRAINT "module_overlay_curriculum_id_curriculum_id_fk" FOREIGN KEY ("curriculum_id") REFERENCES "public"."curriculum"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_overlay" ADD CONSTRAINT "module_overlay_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overlay_concept_prerequisite" ADD CONSTRAINT "overlay_concept_prerequisite_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overlay_concept_prerequisite" ADD CONSTRAINT "overlay_concept_prerequisite_prerequisite_concept_id_concept_id_fk" FOREIGN KEY ("prerequisite_concept_id") REFERENCES "public"."concept"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_drop_topic" ADD CONSTRAINT "class_drop_topic_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "curriculum" ADD CONSTRAINT "curriculum_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "curriculum_owner_idx" ON "curriculum" USING btree ("owner_user_id");