import { allocateMock, daysUntilExam, keyCountsForMastery, mockPlan, mockReadiness, type MockCandidate, type MockConceptResult, type MockResult } from "@tutorio/core";
import { dueMocks, finishMock, getActiveMock, getMasteryRecord, getMock, getMockAttempt, getPracticeItem, listModuleConcepts, listRetiredQuestionIds, listVisibleBlueprintItems, saveMockResponse, flagMockItem, createMock, claimMockSubmission, listUserAttempts, mockExam, isEnrolledInModule, pendingMockResults } from "@tutorio/db";
import { eq } from "drizzle-orm";
import { fail, ok, type Env } from "../env";
import type { Result, AttemptOutcome } from "../types";
import { gradeFreeText } from "../content";
import { gradeAnswer } from "@tutorio/core";
import { recordEvidenceAttempt } from "../evidence-attempts";
import { listExams } from "@tutorio/db";
import type { PastPaperOptions } from "../past-papers/env";
import { paperEnv } from "../past-papers/env";
import { moduleBlueprint } from "../blueprint";

const SEC_PER_ITEM=67.5;
const MINIMUM=10;
const MAX_ITEMS=40;
const MARK_BUDGET={maxCalls:3,maxTokens:30_000} as const;
export interface MockService {
 start(userId:string,moduleId:string):Promise<Result<{mockId:string;itemCount:number;durationSec:number;deadlineAt:Date;resumed:boolean;shortage?:{total:number;byStatus:Record<string,number>}}>>;
 view(userId:string,mockId:string):Promise<Result<MockLiveView>>;
 saveAnswer(userId:string,mockId:string,position:number,response:string):Promise<Result<{saved:true}>>;
 toggleFlag(userId:string,mockId:string,position:number,flagged:boolean):Promise<Result<{saved:true}>>;
 submit(userId:string,mockId:string):Promise<Result<MockResults>>;
 results(userId:string,mockId:string):Promise<Result<MockResults>>;
 sweep(now:Date):Promise<number>;
}
export interface MockLiveView {
 exam:{id:string;moduleId:string;status:"in_progress"|"submitted";itemCount:number;durationSec:number;startedAt:Date;deadlineAt:Date};
 items:{position:number;conceptId:string;marks:number;response:string|null;flagged:boolean;stem:string|null;prompt:string;answerType:string;options:{id:string;text:string}[]|null;unavailable:boolean}[];
}
export type MockResults = MockResult;

export function createMockService(options:PastPaperOptions):MockService {
 const {db,now}=options, env=paperEnv(options);
 async function liveItem(userId:string,mockId:string,position:number) {
  const exam=await getMock(db,userId,mockId); if(!exam)return null;
  const saved=exam.items.find(i=>i.position===position); if(!saved)return null;
  const item=await getPracticeItem(db,userId,saved.questionId);
  if(!item||item.source!=="past_paper"||item.keyStatus!=="verified"||item.needsDiagram||item.needsTag||!keyCountsForMastery(item.keyStatus,item.keyClass)||item.keyVersion!==saved.keyVersion||(await listRetiredQuestionIds(db)).includes(item.questionId))return null;
  return {exam,item,saved};
 }
 async function submitInner(userId:string,mockId:string,forced=false,claimed=false):Promise<Result<MockResults>> {
  let snapshot=await getMock(db,userId,mockId); if(!snapshot)return fail("not_found","Mock not found");
  if(snapshot.exam.status==="submitted"&&!claimed) return snapshot.exam.result===null?fail("conflict","Your results are being prepared."):ok(snapshot.exam.result);
  if(now().getTime()<snapshot.exam.deadlineAt.getTime()&&!forced)return fail("invalid_action","Submit the mock when you are ready, or wait until the timer ends.");
  if(!claimed) { const won=await claimMockSubmission(db,mockId,now(),forced); if(!won)return fail("conflict","Your mock has already been submitted."); }
  snapshot=await getMock(db,userId,mockId); if(!snapshot)return fail("not_found","Mock not found");
  let total=0;
  const max=snapshot.items.reduce((sum,item)=>sum+item.marks,0);
  const perConcept=new Map<string,{score:number;max:number}>();
  for(const item of snapshot.items){const c=perConcept.get(item.conceptId)??{score:0,max:0};c.max+=item.marks;perConcept.set(item.conceptId,c);}
  for(const stored of snapshot.items) {
   const response=stored.response;
   if(response===null||response.trim()==="")continue;
   const valid=await liveItem(userId,mockId,stored.position);
   if(!valid)continue;
   const {item}=valid; const q=item.question;
   let outcome:AttemptOutcome="insufficient_evidence", gradedBy:"deterministic"|"llm"="deterministic", reasoningQuality:string|undefined;
   if(q.expected_answer!==undefined||q.rubric!==undefined) {
    if(q.answer_type!=="free_text") { const g=await gradeAnswer(q,response,{mathChecker:env.mathChecker??null,codeExecutor:env.codeRunner}); if(g.kind==="graded")outcome=g.outcome; }
    if(q.answer_type==="free_text"||outcome==="insufficient_evidence") { const g=await gradeFreeText(env,{userId,sessionId:null,budgetExceeded:false,spend:{tokens:0,calls:0,...MARK_BUDGET}},q,response,"exam",{recordOutput:false}); outcome=g.outcome; reasoningQuality=g.reasoningQuality??undefined; gradedBy="llm"; }
   }
   let attemptId:string|undefined;
   const prior=await getMockAttempt(db,mockId,stored.position);
   if(prior) {attemptId=prior.id; outcome=prior.outcome; gradedBy=prior.gradedBy;}
   else {
    const recorded=await recordEvidenceAttempt(env,userId,{questionId:item.questionId,conceptId:stored.conceptId,response,outcome,gradedBy,mode:"mock",maxHintLevel:0,expectedKeyVersion:stored.keyVersion,mockItem:{mockId,position:stored.position},...(reasoningQuality?{reasoningQuality}:{})});
    if(!recorded.ok) { const raced=await getMockAttempt(db,mockId,stored.position); if(!raced)continue; attemptId=raced.id;outcome=raced.outcome;gradedBy=raced.gradedBy; }
    else attemptId=recorded.value.attemptId;
   }
   const earned=outcome==="correct"?stored.marks:outcome==="partially_correct"?stored.marks/2:0;
   total+=earned;
   const c=perConcept.get(stored.conceptId)??{score:0,max:0}; c.score+=earned;perConcept.set(stored.conceptId,c);
  }
  const topics=await listModuleConcepts(db,snapshot.exam.moduleId);
  const blueprint=snapshot.exam.blueprint as {concepts?:{conceptId:string;weight:number}[]};
  const masteryRows:MockConceptResult[]=[];
  for(const topic of topics) {
   const s=perConcept.get(topic.conceptId)??{score:0,max:0}; const mastery=(await getMasteryRecord(db,userId,topic.conceptId))?.state??"UNKNOWN";
   masteryRows.push({conceptId:topic.conceptId,label:topic.name,markShare:blueprint.concepts?.find(x=>x.conceptId===topic.conceptId)?.weight??0,score:s.score,maxScore:s.max,mastery});
  }
  const readiness=mockReadiness(masteryRows);
  const exam=(await listExams(db,userId)).find(x=>x.exam.moduleId===snapshot.exam.moduleId)?.exam;
  const days=exam?daysUntilExam(exam.examAt,now()):null;
  const plan=mockPlan(readiness.concepts.map(c=>({conceptId:c.conceptId,label:c.label,weight:c.weight,readiness:c.readiness,mastery:masteryRows.find(m=>m.conceptId===c.conceptId)?.mastery??"UNKNOWN"})),days);
  const result={score:total,maxScore:max,percentage:max?Math.round(total/max*100):0,timeUsedSec:Math.max(0,Math.min(snapshot.exam.durationSec,Math.floor(((snapshot.exam.submittedAt??now()).getTime()-snapshot.exam.startedAt.getTime())/1000))),readiness,plan};
  await finishMock(db,mockId,{score:total,maxScore:max,result}); return ok(result);
 }
 return {
  async start(userId,moduleId) {
   if(!(await isEnrolledInModule(db,userId,moduleId)))return fail("not_found","Module not found.");
   const active=await getActiveMock(db,userId,moduleId);
   if(active)return ok({mockId:active.exam.id,itemCount:active.exam.itemCount,durationSec:active.exam.durationSec,deadlineAt:active.exam.deadlineAt,resumed:true});
   const concepts=await listModuleConcepts(db,moduleId);
   if(!concepts.length)return fail("not_found","Module not found.");
   const blueprint=await moduleBlueprint(db,userId,moduleId);
   const appearances=await listVisibleBlueprintItems(db,userId,moduleId);
   const latest=await listUserAttempts(db,userId);
   const seen=new Map<string,number>(); for(const a of latest)if(!seen.has(a.questionId))seen.set(a.questionId,a.createdAt.getTime());
   const ids=[...new Set(appearances.map(i=>i.questionId))];
   const candidates:MockCandidate[]=[]; const byStatus:Record<string,number>={unverified:0,proposed:0,disputed:0,diagram:0,needs_tag:0,eligible:0};
   const eligibleItems=new Map<string,Awaited<ReturnType<typeof getPracticeItem>>>();
   for(const id of ids) { const item=await getPracticeItem(db,userId,id); if(!item||item.source!=="past_paper")continue; if(item.keyStatus!=="verified"){const key=item.keyStatus??"unverified";byStatus[key]=(byStatus[key]??0)+1;continue;} if(item.needsDiagram){byStatus.diagram=(byStatus.diagram??0)+1;continue;} if(item.needsTag){byStatus.needs_tag=(byStatus.needs_tag??0)+1;continue;} if(!keyCountsForMastery(item.keyStatus,item.keyClass)){byStatus.unverified=(byStatus.unverified??0)+1;continue;} eligibleItems.set(id,item); byStatus.eligible=(byStatus.eligible??0)+1; }
   const weight=new Map(blueprint.concepts.map(c=>[c.conceptId,c.weight]));
   for(const item of eligibleItems.values()) { const conceptId=[...item!.question.concept_ids].filter(id=>weight.has(id)).sort((a,b)=>(weight.get(b)??0)-(weight.get(a)??0)||a.localeCompare(b))[0]; if(conceptId)candidates.push({questionId:item!.questionId,conceptId,marks:item!.marks??1,lastSeenAt:seen.get(item!.questionId)??null}); }
   const picked=allocateMock(blueprint.concepts.map(c=>({conceptId:c.conceptId,weight:c.weight})),candidates,MAX_ITEMS);
   if(picked.length<MINIMUM)return ok({mockId:"",itemCount:0,durationSec:0,deadlineAt:now(),resumed:false,shortage:{total:picked.length,byStatus}});
   const selected=[...new Map(picked.map(p=>[p.questionId,p])).values()];
   const start=now(), durationSec=Math.ceil(selected.length*SEC_PER_ITEM/60)*60;
   const id=await createMock(db,{userId,moduleId,startedAt:start,deadlineAt:new Date(start.getTime()+durationSec*1000),durationSec,blueprint:{...blueprint,selectedCount:selected.length},items:selected.map(p=>({questionId:p.questionId,conceptId:p.conceptId,marks:p.marks,keyVersion:eligibleItems.get(p.questionId)?.keyVersion??0}))});
   if(!id)return fail("conflict","Could not start the mock. Try again.");
   const saved=await getMock(db,userId,id); if(!saved)return fail("conflict","Could not start the mock. Try again.");
   return ok({mockId:id,itemCount:saved.exam.itemCount,durationSec:saved.exam.durationSec,deadlineAt:saved.exam.deadlineAt,resumed:false});
  },
  async view(userId,mockId){const row=await getMock(db,userId,mockId); if(!row)return fail("not_found","Mock not found"); if(row.exam.status==="in_progress"&&now()>=row.exam.deadlineAt){await submitInner(userId,mockId,true);return fail("invalid_action","The mock has been submitted. Results are being prepared.");} const items:MockLiveView["items"]=[]; for(const saved of row.items){const item=await getPracticeItem(db,userId,saved.questionId); const available=Boolean(item&&item.source==="past_paper"&&item.keyStatus==="verified"&&item.keyVersion===saved.keyVersion&&!item.needsDiagram&&!item.needsTag&&keyCountsForMastery(item.keyStatus,item.keyClass)&&!(await listRetiredQuestionIds(db)).includes(saved.questionId)); items.push({position:saved.position,conceptId:saved.conceptId,marks:saved.marks,response:saved.response,flagged:saved.flagged,stem:available?item!.stem:null,prompt:available?item!.ownPrompt:"This question is no longer available. Its saved answer will not be marked.",answerType:available?item!.question.answer_type:"free_text",options:available?(item!.question.options?.map(({id,text})=>({id,text}))??null):null,unavailable:!available});} return ok({exam:{id:row.exam.id,moduleId:row.exam.moduleId,status:row.exam.status,itemCount:row.exam.itemCount,durationSec:row.exam.durationSec,startedAt:row.exam.startedAt,deadlineAt:row.exam.deadlineAt},items});},
  async saveAnswer(userId,mockId,position,response){if(response.length>4000)return fail("invalid_input","The answer is too long."); const valid=await liveItem(userId,mockId,position); if(!valid)return fail("not_found","Question not found"); if(valid.exam.exam.status!=="in_progress"||now()>=valid.exam.exam.deadlineAt){await submitInner(userId,mockId,true);return fail("invalid_action","Time is up. Your saved answers have been submitted.");} const row=await saveMockResponse(db,{userId,mockId,position,response:response.trim(),now}); return row?ok({saved:true}):fail("invalid_action","Time is up. Your saved answers have been submitted.");},
  async toggleFlag(userId,mockId,position,flagged){const valid=await liveItem(userId,mockId,position); if(!valid)return fail("not_found","Question not found"); if(now()>=valid.exam.exam.deadlineAt){await submitInner(userId,mockId,true);return fail("invalid_action","Time is up. Your saved answers have been submitted.");} const row=await flagMockItem(db,{userId,mockId,position,flagged,now});return row?ok({saved:true}):fail("invalid_action","Time is up. Your saved answers have been submitted.");},
  submit(userId,mockId){return submitInner(userId,mockId,true);},
  async results(userId,mockId){const row=await getMock(db,userId,mockId); if(!row)return fail("not_found","Mock not found"); if(row.exam.status!=="submitted")return fail("invalid_action","Submit the mock before viewing results."); if(row.exam.result===null)return fail("invalid_action","Your answers are being marked. Results will appear here when marking is complete."); return ok(row.exam.result);},
  async sweep(at){let count=0;for(const row of await dueMocks(db,at)){const [exam]=await db.select().from(mockExam).where(eq(mockExam.id,row.id));if(!exam)continue;const won=await claimMockSubmission(db,row.id,at);if(won&&(await submitInner(exam.userId,row.id,true,true)).ok)count++;}for(const row of await pendingMockResults(db)){if((await submitInner(row.userId,row.id,true,true)).ok)count++;}return count;},
 };
}
