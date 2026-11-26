CREATE TABLE "cross_concept_prerequisite" (
	"concept_id" text NOT NULL,
	"prerequisite_concept_id" text NOT NULL,
	"source" text NOT NULL,
	"confidence" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cross_concept_prerequisite_concept_id_prerequisite_concept_id_pk" PRIMARY KEY("concept_id","prerequisite_concept_id"),
	CONSTRAINT "cross_concept_prerequisite_source" CHECK ("cross_concept_prerequisite"."source" in ('linker', 'human'))
);
--> statement-breakpoint
CREATE TABLE "module_prerequisite" (
	"module_id" text NOT NULL,
	"prerequisite_module_id" text NOT NULL,
	CONSTRAINT "module_prerequisite_module_id_prerequisite_module_id_pk" PRIMARY KEY("module_id","prerequisite_module_id"),
	CONSTRAINT "module_prerequisite_distinct" CHECK ("module_prerequisite"."module_id" <> "module_prerequisite"."prerequisite_module_id")
);
--> statement-breakpoint
ALTER TABLE "cross_concept_prerequisite" ADD CONSTRAINT "cross_concept_prerequisite_concept_id_concept_id_fk" FOREIGN KEY ("concept_id") REFERENCES "public"."concept"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cross_concept_prerequisite" ADD CONSTRAINT "cross_concept_prerequisite_prerequisite_concept_id_concept_id_fk" FOREIGN KEY ("prerequisite_concept_id") REFERENCES "public"."concept"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_prerequisite" ADD CONSTRAINT "module_prerequisite_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_prerequisite" ADD CONSTRAINT "module_prerequisite_prerequisite_module_id_module_id_fk" FOREIGN KEY ("prerequisite_module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cross_concept_prerequisite_reverse_idx" ON "cross_concept_prerequisite" USING btree ("prerequisite_concept_id");
--> statement-breakpoint
-- First-semester databases already have this pair in their catalog. Later pairs are applied by the catalog seed.
INSERT INTO "module_prerequisite" ("module_id", "prerequisite_module_id")
SELECT destination."id", prerequisite."id"
FROM "module" destination
JOIN "module" prerequisite ON prerequisite."institution" = destination."institution"
WHERE destination."institution" = 'UNILAG' AND destination."code" = 'LAG-CYB105' AND prerequisite."code" = 'STA111'
ON CONFLICT DO NOTHING;
