import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { confirmPaper, createPastPaper, isEnrolledInModule, listModuleConcepts, materialUpload, module, moduleEnrolment, question, storeModuleMap, storePaperExtraction, user } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import type { Curriculum } from "@tutorio/core";
import { listUserAttempts } from "@tutorio/db";
import { createMockService } from "./service";
import { createFakeGateway } from "../test-support";

const T0=new Date("2026-04-01T10:00:00Z");
const CURRICULUM:Curriculum={id:"mock-cur",slug:"mock-cur",title:"Mock module",version:"1",status:"generated",concepts:[{id:"mock-topic",curriculum_id:"mock-cur",name:"Topic",description:"Topic description",prerequisite_concept_ids:[],difficulty:1}],questions:[],misconceptions:[]};

async function fixture() {
 const db=await createTestDb();
 await db.insert(user).values({id:"mock-user",name:"Mock User",email:"mock-user@example.com"});
 await db.insert(module).values({id:"mock-module",institution:"UNILAG",programme:"CS",level:100,semester:"first",code:"MOCK101",title:"Mock module",topics:["Topic"],domain:"math"});
 await db.insert(moduleEnrolment).values({id:"mock-enrolment",userId:"mock-user",moduleId:"mock-module"});
 expect(await storeModuleMap(db,{moduleId:"mock-module",curriculum:CURRICULUM,builtBy:"mock-user",builtFrom:{outline:true,syllabusFiles:0,notesFiles:0},outlineTopics:new Map([["mock-topic",1]])})).toBe(true);
 const uploadId="mock-upload";
 await db.insert(materialUpload).values({id:uploadId,userId:"mock-user",moduleId:"mock-module",kind:"past_paper",fileName:"paper.pdf",mimeType:"application/pdf",sizeBytes:100,storageKey:"mock-paper-key",status:"ready"});
 const paper=await createPastPaper(db,{uploadId,userId:"mock-user",moduleId:"mock-module",status:"extracting"},T0);
 await storePaperExtraction(db,{paperId:paper.id,curriculumId:CURRICULUM.id,meta:{year:2025,session:"2025",semester:"first",label:"Practice paper"},stems:[],items:Array.from({length:12},(_,i)=>({number:String(i+1),stemKey:null,prompt:`Question ${i+1}`,itemType:"exact_value" as const,marks:1,options:[],language:"python" as const,diagramNote:null,needsDiagram:false,conceptIds:["mock-topic"],printedAnswer:null}))},T0);
 expect((await confirmPaper(db,"mock-user",paper.id,T0)).ok).toBe(true);
 await db.update(question).set({keyStatus:"verified",expectedAnswer:"A",keyVersion:1}).where(eq(question.curriculumId,CURRICULUM.id));
 let clock=T0.getTime(); const now=()=>new Date(clock);
 const gateway=createFakeGateway();
 const service=createMockService({db,gateway:gateway.gateway,now,jobs:{enqueue:async()=>({id:"job",created:true})},codeRunner:null,mathChecker:null});
 expect(await isEnrolledInModule(db,"mock-user","mock-module")).toBe(true);
 expect(await listModuleConcepts(db,"mock-module")).toHaveLength(1);
 return {db,service,advance:(ms:number)=>{clock+=ms;}};
}

describe("mock exams",()=>{
 test("starts with verified visible items, saves flags and answers, and records only answered transfer attempts",async()=>{
  const {db,service}=await fixture();
  const started=await service.start("mock-user","mock-module"); expect(started.ok).toBe(true); if(!started.ok||!started.value.mockId)throw new Error(`mock did not start: ${JSON.stringify(started)}`);
  expect(started.value).toMatchObject({itemCount:12,durationSec:840});
  expect((await service.saveAnswer("mock-user",started.value.mockId,1,"A")).ok).toBe(true);
  expect((await service.toggleFlag("mock-user",started.value.mockId,2,true)).ok).toBe(true);
  const submitted=await service.submit("mock-user",started.value.mockId); expect(submitted).toMatchObject({ok:true,value:{score:1,maxScore:12,percentage:8}});
  const attempts=await listUserAttempts(db,"mock-user"); expect(attempts).toHaveLength(1); expect(attempts[0]?.mode).toBe("mock");
  expect((await service.results("mock-user",started.value.mockId)).ok).toBe(true);
 });
 test("a deadline rejects a late answer and the sweep submits the saved state",async()=>{
  const {db,service,advance}=await fixture();
  const started=await service.start("mock-user","mock-module"); if(!started.ok||!started.value.mockId)throw new Error(`mock did not start: ${JSON.stringify(started)}`);
  const saved=await service.saveAnswer("mock-user",started.value.mockId,1,"A"); expect(saved.ok).toBe(true);
  advance(started.value.durationSec*1000);
  expect((await service.saveAnswer("mock-user",started.value.mockId,2,"A")).ok).toBe(false);
  await service.sweep(new Date(T0.getTime()+started.value.durationSec*1000));
  const result=await service.results("mock-user",started.value.mockId); expect(result).toMatchObject({ok:true,value:{score:1,maxScore:12,timeUsedSec:started.value.durationSec}});
 });
 test("serializes a concurrent save against submit so a successful save is included",async()=>{
  const {service}=await fixture();
  const started=await service.start("mock-user","mock-module"); if(!started.ok||!started.value.mockId)throw new Error(`mock did not start: ${JSON.stringify(started)}`);
  const [saved]=await Promise.all([service.saveAnswer("mock-user",started.value.mockId,1,"A"),service.submit("mock-user",started.value.mockId)]);
  const result=await service.results("mock-user",started.value.mockId);
  if(saved?.ok)expect(result).toMatchObject({ok:true,value:{score:1}});
  else expect(result).toMatchObject({ok:true,value:{score:0}});
 });
});
