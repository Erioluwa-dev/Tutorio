CREATE TYPE "public"."class_drop_concept_role" AS ENUM('covered', 'assumed');--> statement-breakpoint
CREATE TYPE "public"."class_drop_topic_status" AS ENUM('proposed', 'accepted', 'dismissed');--> statement-breakpoint
CREATE TABLE "class_drop_concept" (
	"drop_id" text NOT NULL,
	"concept_id" text NOT NULL,
	"role" "class_drop_concept_role" NOT NULL,
	"chunk_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "class_drop_concept_drop_id_concept_id_pk" PRIMARY KEY("drop_id","concept_id")
);
--> statement-breakpoint
CREATE TABLE "class_drop_topic" (
	"id" text PRIMARY KEY NOT NULL,
	"drop_id" text NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"status" "class_drop_topic_status" DEFAULT 'proposed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "class_drop_topic_chunk" (
	"topic_id" text NOT NULL,
	"chunk_id" text NOT NULL,
	CONSTRAINT "class_drop_topic_chunk_topic_id_chunk_id_pk" PRIMARY KEY("topic_id","chunk_id")
);
--> statement-breakpoint
ALTER TABLE "class_drop" ADD COLUMN "analysed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "class_drop_concept" ADD CONSTRAINT "class_drop_concept_drop_id_class_drop_id_fk" FOREIGN KEY ("drop_id") REFERENCES "public"."class_drop"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_drop_concept" ADD CONSTRAINT "class_drop_concept_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_drop_topic" ADD CONSTRAINT "class_drop_topic_drop_id_class_drop_id_fk" FOREIGN KEY ("drop_id") REFERENCES "public"."class_drop"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_drop_topic" ADD CONSTRAINT "class_drop_topic_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_drop_topic_chunk" ADD CONSTRAINT "class_drop_topic_chunk_topic_id_class_drop_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."class_drop_topic"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_drop_topic_chunk" ADD CONSTRAINT "class_drop_topic_chunk_chunk_id_material_chunk_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."material_chunk"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "class_drop_topic_drop_idx" ON "class_drop_topic" USING btree ("drop_id","user_id");