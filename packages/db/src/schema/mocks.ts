import { sql } from "drizzle-orm";
import type { MockResult } from "@tutorio/core";
import { boolean, check, index, integer, jsonb, pgEnum, pgTable, primaryKey, real, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { attempt, concept, module, question, user } from "../schema";
const ts = (name:string) => timestamp(name,{withTimezone:true,mode:"date"});
export const mockStatusEnum = pgEnum("mock_status",["in_progress","submitted"]);
export const mockExam = pgTable("mock_exam",{
 id:text("id").primaryKey(), userId:text("user_id").notNull().references(()=>user.id,{onDelete:"cascade"}), moduleId:text("module_id").notNull().references(()=>module.id,{onDelete:"cascade"}),
 status:mockStatusEnum("status").notNull().default("in_progress"), itemCount:integer("item_count").notNull(), durationSec:integer("duration_sec").notNull(), startedAt:ts("started_at").notNull(), deadlineAt:ts("deadline_at").notNull(), submittedAt:ts("submitted_at"), score:real("score"), maxScore:real("max_score"), blueprint:jsonb("blueprint").$type<Record<string,unknown>>().notNull(), result:jsonb("result").$type<MockResult|null>(),
},t=>[uniqueIndex("mock_exam_active_uq").on(t.userId,t.moduleId).where(sql`${t.status} = 'in_progress'`), index("mock_exam_deadline_idx").on(t.status,t.deadlineAt), check("mock_exam_count_ck",sql`${t.itemCount} between 10 and 40`), check("mock_exam_duration_ck",sql`${t.durationSec} > 0`)]);
export const mockExamItem = pgTable("mock_exam_item",{
 mockId:text("mock_id").notNull().references(()=>mockExam.id,{onDelete:"cascade"}), position:integer("position").notNull(), questionId:text("question_id").notNull().references(()=>question.id,{onDelete:"restrict"}), conceptId:text("concept_id").notNull().references(()=>concept.id,{onDelete:"restrict"}), marks:real("marks").notNull(), response:text("response"), flagged:boolean("flagged").notNull().default(false), answeredAt:ts("answered_at"), attemptId:text("attempt_id").references(()=>attempt.id,{onDelete:"set null"}), keyVersion:integer("key_version").notNull(),
},t=>[primaryKey({columns:[t.mockId,t.position]}),uniqueIndex("mock_exam_item_question_uq").on(t.mockId,t.questionId),check("mock_exam_item_response_len_ck",sql`${t.response} is null or char_length(${t.response}) <= 4000`),index("mock_exam_item_question_idx").on(t.questionId)]);
