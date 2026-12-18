<script setup>
import TeachingExplanation from '@/components/TeachingExplanation.vue'
import {methodFor} from '@/composables/teaching'
import {coachReview} from '@/utils/readingMethod'
import {nextTick,ref,computed,onUnmounted,reactive,watch} from 'vue'
import {useRoute,useRouter} from 'vue-router'
import ReadingTabs from '@/components/ReadingTabs.vue'
import TopNav from '@/components/TopNav.vue'
import { currentLevel } from '@/composables/vocabSession'
import { trackLearning } from '@/utils/learningTrail'
import { activityKey } from '@/utils/trainingTarget'
import lessons from '../utils/readingCases.json'
import {steps,checkStep,guard,grade,validate,splitStem} from '../utils/readingHarness'
const route=useRoute(),router=useRouter()
lessons.forEach(validate)
const order=[1,4,5,2,3,0], names=['熊猫','乡村','信号灯','交通安全','城市改造','铁路信号']
const caseLevel=i=>lessons[i].tag.startsWith('六级')?'CET-6':'CET-4'
const studyLevel=ref(currentLevel())
const defaultCase=level=>order.find(i=>caseLevel(i)===level)??order[0]
const selectedCase=()=>order.find(i=>String(i)===route.query.case)??defaultCase(studyLevel.value)
const id=ref(selectedCase()),q=computed(()=>lessons[id.value]),stem=computed(()=>splitStem(q.value))
// A deep link may open another level without changing the learner's global preference.
const sameLevel=computed(()=>order.filter(i=>caseLevel(i)===caseLevel(id.value)))
const position=computed(()=>sameLevel.value.indexOf(id.value))
const preview=computed(()=>caseLevel(id.value)!==studyLevel.value)
const s=reactive({stage:0,marks:[],opened:[],answer:'',pair:-1,evidence:[],exam:false})
const mode=ref(route.query.mode==='exam'?'exam':'guide'),limit=ref(120),elapsed=ref(0),running=ref(false),warn=ref(''),hint=ref(''),timedOut=ref(false),review=ref(false),started=ref(false)
const report=computed(()=>grade(q.value,s)),all=computed(()=>Object.assign({},...Object.values(q.value.paras)))
const stepTimes=ref([]),pace=computed(()=>[.15,.35,.55,.8,1][s.stage]||1)
const reveal=computed(()=>s.stage===5||(!s.exam&&(s.stage>0||review.value)))
const readingMethod=computed(()=>methodFor('阅读'))
const focusQuestion=computed(()=>{
 if(s.stage!==0||s.exam||!review.value||!readingMethod.value)return '你划出的词里，哪个最能缩小查找范围？'
 const missed=stem.value.masks.findIndex(group=>!group.every(n=>s.marks.includes(n)))
 return missed<0?`「${q.value.focus.join('」和「')}」分别限定了什么？`:`漏掉「${q.value.focus[missed]}」，会把哪些情况也算进去？`
})
const feedback=computed(()=>s.stage===5&&readingMethod.value?coachReview(readingMethod.value,q.value,all.value,s):null)
const reader=ref()
const ids=computed(()=>Object.keys(all.value))
const shown=computed(()=>Object.entries(q.value.paras).filter(([k,lines])=>s.stage===1||s.stage===5||Object.keys(lines).some(n=>s.opened.includes(n))))
let selection=null
function focusRange(from,to){
 const a=ids.value.indexOf(from),b=ids.value.indexOf(to)
 if(a<0||b<0)return
 const range=ids.value.slice(Math.min(a,b),Math.max(a,b)+1)
 s.opened=selection.remove?selection.before.filter(x=>!range.includes(x)):[...new Set([...selection.before,...range])]
 s.evidence=[];warn.value=''
}
function beginRange(e,k){
 if(s.stage!==1||e.button!==0||e.pointerType==='touch')return
 selection={from:k,remove:s.opened.includes(k),before:[...s.opened]}
 e.currentTarget.setPointerCapture(e.pointerId)
 focusRange(k,k)
}
function extendRange(e){
 if(!selection||!e.currentTarget.hasPointerCapture(e.pointerId))return
 const el=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-sentence]')
 if(el)focusRange(selection.from,el.dataset.sentence)
 const box=reader.value.getBoundingClientRect()
 if(e.clientY>box.bottom-20)reader.value.scrollTop+=14
 if(e.clientY<box.top+20)reader.value.scrollTop-=14
}
function selectSentence(e,k){
 if(s.stage===3){
  s.evidence=s.evidence.includes(k)?s.evidence.filter(n=>n!==k):[...s.evidence,k]
  warn.value=''
  return
 }
 if(s.stage!==1||e.detail&&e.pointerType&&e.pointerType!=='touch')return
 selection={from:k,remove:s.opened.includes(k),before:[...s.opened]}
 focusRange(k,k);selection=null
}
function refocus(){s.stage=1;stepTimes.value.length=1;warn.value=hint.value='';s.evidence=[];s.pair=-1;s.answer='';scrollToLine(s.opened[0])}
function scrollToLine(k){
 nextTick(()=>{
 const area=reader.value
 if(!area)return
 const el=area.querySelector('[data-sentence="'+k+'"]')
 if(el)area.scrollTop+=el.getBoundingClientRect().top-area.getBoundingClientRect().top-40
 else area.scrollTop=0
 })
}
function expand(k){
 const list=Object.keys(q.value.paras[k])
 const more=[]
 for(const [i,n] of list.entries())if(s.opened.includes(n))more.push(list[i-1],list[i+1])
 s.opened=[...new Set([...s.opened,...more.filter(Boolean)])];warn.value=''
}
// Keep the first confirmation of each step, before teaching feedback can affect a retry.
const phases=['focus','locate','pair','evidence','answer']
const skills=['keyword','information_location','paraphrase','evidence','detail']
const confirmed=new Set(), helped=new Set()
let activity='', lastStep=0
function record(action, data={}){
 trackLearning('coach',action,caseLevel(id.value),{
  activity_id:activity,material_id:id.value,source:'exam',mode:s.exam?'exam':'guide',...data
 })
}
function requestHint(){
 if(helped.has(s.stage))return
 helped.add(s.stage)
 record('hint',{step:phases[s.stage],skill:skills[s.stage],assisted:true})
}
function recordStep(){
 const k=s.stage
 if(confirmed.has(k))return
 confirmed.add(k)
 const g=report.value
 const correct=[g.focus===q.value.focus.length,s.opened.includes(q.value.proof),g.pair,g.evidence,g.answer][k]
 const timing=Math.max(0,elapsed.value-lastStep)*1000
 lastStep=elapsed.value
 record('step',{step:phases[k],skill:skills[k],correct,assisted:helped.has(k)||(!s.exam&&k>0),
  duration_ms:timing,...(k===0?{hits:g.focus,total:q.value.focus.length}:{})})
}
let start=0,timer=0,draw=null
function reset(i){
 clearInterval(timer)
 id.value=i;draw=selection=null
 Object.assign(s,{stage:0,marks:[],opened:[],answer:'',pair:-1,evidence:[],exam:mode.value==='exam'})
 elapsed.value=0;stepTimes.value=[];started.value=running.value=timedOut.value=review.value=false
 warn.value=hint.value=''
 limit.value=q.value.no===46?120:60
}
function switchCase(i){router.replace({query:{...route.query,case:String(i)},hash:route.hash})}
function nextCase(){
 const ids=sameLevel.value
 if(ids.length===1)reset(id.value)
 else switchCase(ids[(position.value+1)%ids.length])
}
function changeLevel(level){
 studyLevel.value=level
 if(caseLevel(id.value)!==level)switchCase(defaultCase(level))
}
watch(selectedCase,reset,{immediate:true})
function stamp(n){return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0')}
function tick(){
 if(!running.value)return
 elapsed.value=Math.floor((Date.now()-start)/1000)
 if(s.exam&&elapsed.value>=limit.value){elapsed.value=limit.value;timedOut.value=true;finish()}
}
function begin(){
 if(started.value)return
 started.value=running.value=true;s.exam=mode.value==='exam';start=Date.now();timer=setInterval(tick,200)
 activity=activityKey()
 confirmed.clear();helped.clear();lastStep=0
 record('start')
}
function finish(){
 record('complete',{step:timedOut.value?'timeout':'review',index:confirmed.size,total:5,
  assisted:!s.exam||helped.size>0,duration_ms:elapsed.value*1000,
  ...(s.answer?{correct:report.value.answer}:{})})
 clearInterval(timer);running.value=false;stepTimes.value[s.stage]=elapsed.value;s.stage=5;scrollToLine(q.value.context||q.value.proof);review.value=false;warn.value=hint.value=''
}
onUnmounted(()=>clearInterval(timer))
function touch(i,remove){
 if(s.stage||review.value||!started.value)return
 warn.value=''
 s.marks=remove?s.marks.filter(x=>x!==i):[...new Set([...s.marks,i])]
}
function down(e,i){
 if(s.stage||review.value||!started.value)return
 if(e.button!==0)return
 e.currentTarget.setPointerCapture(e.pointerId);draw={first:i,remove:s.marks.includes(i),initial:[...s.marks]}
 touch(i,draw.remove)
}
function move(e){
 if(!draw||!e.currentTarget.hasPointerCapture(e.pointerId))return
 const k=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-token]')?.dataset.token
 if(k==null)return
 s.marks=[...draw.initial]
 for(let j=Math.min(+k,draw.first);j<=Math.max(+k,draw.first);j++)touch(j,draw.remove)
}
function undo(){draw=null;s.marks=[];review.value=false;warn.value=hint.value=''}
function next(){
 tick()
 if(s.stage===5)return
 warn.value=checkStep(q.value,s)
 if(warn.value&&s.stage===3&&s.evidence.length){
  // The guidance about antecedents already reveals a missing sentence.
  recordStep()
  requestHint()
 }
 if(warn.value)return
 recordStep()
 if(!s.stage&&!s.exam&&!review.value){review.value=true;return}
 stepTimes.value[s.stage]=elapsed.value
 if(s.stage===4){finish();return}
 s.stage++;hint.value='';review.value=false;scrollToLine(s.stage===1?null:s.opened[0])
}
function back(){
 if(!s.stage||s.stage>=5)return
 s.stage--;warn.value=hint.value='';review.value=false;stepTimes.value.length=s.stage;scrollToLine(s.opened[0])
}
function prompt(){
 const phase=['mark','locate','pair','evidence','answer'][s.stage]
 const choice=[s.marks.length>4?'short':'anchor','context',id.value===1?'form':'direction',q.value.context?'context':'partial','scope'][s.stage]
 hint.value=guard(s.stage,{phase,hint:choice},s.exam)
 if(hint.value)requestHint()
}

const isReference=n=>stem.value.masks.some(a=>a.includes(n))
const isProof=k=>s.stage===5&&(k===q.value.proof||k===q.value.context)
const label=i=>names[i]+'　'+lessons[i].no
</script>
<template>
<TopNav active="reading" @level-change="changeLevel"/>
<ReadingTabs current="guide" />
<main class="coach" aria-labelledby="coach-title">
 <header>
  <div class="coach-heading">
   <h1 id="coach-title">阅读指导</h1>
   <span aria-live="polite">{{caseLevel(id)}}{{preview?' · 跨级试练':''}}</span>
  </div>
  <div class="settings">
   <button v-if="preview" class="level-preview" @click="switchCase(defaultCase(studyLevel))">回到{{studyLevel==='CET-4'?'四级':'六级'}}</button>
   <button v-else-if="sameLevel.length===1 && !running" class="level-preview" @click="switchCase(defaultCase('CET-6'))">试练六级</button>
   <select :value="id" aria-label="切换真题" @change="switchCase(+$event.target.value)">
    <option v-for="i in sameLevel" :key="i" :value="i">{{lessons[i].tag.slice(0,2)}}　{{label(i)}}</option>
   </select>
   <select v-model="mode" :disabled="started" aria-label="模式"><option value="guide">分步指导</option><option value="exam">限时自测</option></select>
   <select v-if="mode==='exam'" v-model.number="limit" :disabled="started" aria-label="单题训练时间">
    <option v-for="n in [30,45,60,90,120,150,180]" :value="n" :key="n">{{n}} 秒</option>
   </select>
   <button v-if="started" @click="reset(id)">重练</button>
  </div>
 </header>
 <section class="process">
  <div v-for="(v,i) in steps" :key="v" :class="{active:i===s.stage,done: i<s.stage&&stepTimes[i]!=null}">
   <i>{{i<s.stage&&stepTimes[i]!=null?'✓':i+1}}</i><span>{{v}}</span>
  </div>
 </section>
 <section class="paper">
  <article>
   <div class="meta">{{q.tag}}　{{q.no===46?'仔细阅读':'段落匹配'}} · 全文</div>
   <div class="stem" :class="{writing:started&&!s.stage&&!review}" lang="en">
    <b>{{q.no}}.</b>
    <button v-for="(w,i) in stem.tokens" :key="i" :data-token="i" :aria-pressed="s.marks.includes(i)" :disabled="!started||s.stage>0||review" :class="{mine:s.marks.includes(i)}" @pointerdown="down($event,i)" @pointermove="move" @lostpointercapture="draw=null" @click="!$event.detail&&touch(i,s.marks.includes(i))">{{w}}<svg v-if="reveal&&isReference(i)" viewBox="0 0 100 16" preserveAspectRatio="none" :style="{'--delay':stem.masks.flat().indexOf(i)*120+'ms'}" aria-hidden="true"><path d="M2 10 Q30 3 98 8"/><path class="nib" d="M0 10 L8 0" /></svg></button>
   </div>
   <div v-if="!s.stage" class="drawbar">
    <span v-if="started" class="student">我的划线</span><span v-if="review" class="teacher">参考划线</span>
    <button v-if="s.marks.length" @click="undo">重新划词</button>
   </div>
   <template v-if="s.stage">
    <div class="rangebar">
      <strong>{{s.stage===1||s.stage===5?q.title:'聚焦区'}}　</strong>
      <span v-if="s.stage===1">{{Object.keys(q.paras).length}} 段全文　已选 {{s.opened.length}} 句</span>
      <button v-if="s.stage===1&&s.opened.length" @click="s.opened=[];s.evidence=[]">清除</button>
      <button v-if="s.stage>1&&s.stage<5" @click="refocus">回全文重选</button>
     </div>
    <div ref="reader" class="reader" :class="{picking:s.stage===1}">
    <div v-for="[k,para] in shown" :key="k" class="para">
     <span class="tag">{{k}}</span>
     <div><template v-for="(v,n) in para" :key="n">
       <button v-if="s.stage===1||s.opened.includes(n)||s.stage===5" :data-sentence="n" @pointerdown="beginRange($event,n)" @pointermove="extendRange" @lostpointercapture="selection=null" :aria-pressed="s.stage===1?s.opened.includes(n):s.evidence.includes(n)" class="sentence" lang="en" :disabled="![1,3].includes(s.stage)" :class="{focus:s.stage===1&&s.opened.includes(n),evidence:s.stage<5&&s.evidence.includes(n),proof:isProof(n),decoy:s.stage===5&&n===q.decoy}" @click="selectSentence($event,n)">{{v}}</button>
      </template>
      <button v-if="s.stage>1&&s.stage!==5&&Object.keys(para).some(n=>!s.opened.includes(n))" class="more" @click="expand(k)">＋ 补读相邻句</button>
     </div>
    </div>
    </div>
   </template>
   <div v-if="!s.stage&&review" class="keylist">
    <p v-for="(m,i) in stem.masks" :key="i"><strong>{{q.focus[i]}}</strong>{{m.every(n=>s.marks.includes(n))?'已划中':'留意这处限定'}}</p>
    <p><TeachingExplanation category="阅读" phase="before" :show-method="false" :text="q.clue" :question="focusQuestion" /></p>
   </div>
  </article>
  <aside>
   <div class="timer"><b>{{steps[s.stage]}}</b><time>{{stamp(mode==='exam'?Math.max(0,limit-elapsed):elapsed)}}</time></div>
   <progress v-if="mode==='exam'" :value="elapsed" :max="limit"/>
   <template v-if="!started">
    <h2>先读题干，哪些词值得回原文找？</h2>
    <p v-if="mode!=='exam'"><TeachingExplanation category="阅读" phase="before" text="把能区分段落的词留下，找出原文换了哪种说法。" question="把题干里到处都能见到的词划掉，还剩下哪些线索？" /></p>
    <p v-if="mode==='exam'">限时 {{limit}} 秒，到时自动交卷。</p>
    <button class="next" @click="begin">开始{{mode==='exam'?'计时':'划词'}}</button>
   </template>
   <template v-else-if="s.stage<5">
    <h2 v-if="!s.stage">{{review?'对照参考划线':'划出最有区分度的词组。'}}</h2>
    <p v-if="review">覆盖 {{report.focus}} / {{q.focus.length}} 组参考词。{{s.marks.length>stem.masks.flat().length+1?'还可以精简，留下决定题意的词。':'下一步，带着这些词扫读原文。'}}</p>
    <template v-if="s.stage===1"><h2>在全文里选出你想细读的范围。</h2></template>
    <template v-if="s.stage===2"><h2>原文怎样改写了它？</h2><h3>{{q.target}}</h3>
     <button class="pick" v-for="(w,i) in q.words" :class="{chosen:s.pair===i}" :key="w" @click="s.pair=i;warn=''">{{w}}</button>
    </template>
    <template v-if="s.stage===3"><h2>点选能够支持判断的原句。</h2>
     <p aria-live="polite">已选 {{s.evidence.length}} 句，可多选。再点一次可取消。</p>
     <p v-if="!s.exam">{{s.pair===q.right?'同义替换找对了。':'再对照原句，检查表达的意思。'}}{{q.tactic}}</p>
    </template>
    <template v-if="s.stage===4"><h2>{{q.no===46?'选出原文支持的说法。':'这条陈述出自哪一段？'}}</h2>
     <button v-for="(v,k) in q.options" :key="k" class="pick" :class="{chosen:s.answer===k,letter:!v}" @click="s.answer=k;warn=''">{{k}}　{{v}}</button>
    </template>
    <p v-if="hint" class="hint">{{hint}}</p>
    <p v-if="warn" role="alert">{{warn}}</p>
    <p v-if="elapsed>limit*pace" class="soft">已用 {{elapsed}} 秒，先核对一个关键条件。</p>
    <div class="actions"><button v-if="s.stage" @click="back">上一步</button><button v-if="!s.exam&&!review" @click="prompt">提示</button><button class="next" @click="next">{{s.stage===1?'聚焦所选':s.stage===4?'交卷':!s.stage&&!review&&!s.exam?'对照划线':'下一步'}}</button></div>
   </template>
   <template v-else>
    <h2>{{timedOut?'时间到':report.answer?'选项正确':'再看这道题'}}　{{q.key}}</h2><p v-if="q.options[q.key]">{{q.options[q.key]}}</p>
    <p>你的选择 {{s.answer||'未作答'}}　{{report.evidence?'证据完整':'证据待补'}}　用时 {{elapsed}} 秒</p>
    <p>你选的证据　{{s.evidence.join(' ＋ ')||'未选择'}}</p>
    <p v-if="!report.answer&&q.reject[s.answer]">{{q.reject[s.answer]}}</p>
    <p>参考划词 {{report.focus}} / {{q.focus.length}}　{{report.pair?'改写正确':'再看改写'}}</p>
    <h3>{{q.target}} ↔ {{q.words[q.right]}}</h3>
    <p>{{q.context?q.context+' ＋ ':''}}{{q.proof}}　{{q.why}}</p>
    <p v-if="feedback&&readingMethod?.profile?.after"><strong>{{readingMethod.title}}</strong>　{{readingMethod.profile.after}}</p>
    <p><TeachingExplanation category="阅读" phase="after" :show-method="false" :text="feedback?.text??q.explain" :question="feedback?.question??'原文中的哪种说法对应了题干的关键词？'" /></p>
    <details><summary>干扰项与用时</summary><p v-for="(v,k) in q.reject" :key="k">{{k}}　{{v}}</p><div v-for="(n,i) in stepTimes" :key="i">{{steps[i]}}　{{n-(stepTimes[i-1]||0)}} 秒</div></details>
    <div class="actions">
     <RouterLink class="art-link" :to="'/synonyms?star='+q.star">进入同义星系</RouterLink>
     <button class="next" @click="nextCase">{{sameLevel.length===1?'再练本题':'下一题'}}</button>
    </div>
   </template>
  </aside>
 </section>
 <footer><a class="art-link" v-if="!s.exam||s.stage===5" :href="'https://www.bilibili.com/video/'+q.url" target="_blank" rel="noreferrer">对照 B 站原课</a><span>　{{position+1}} / {{sameLevel.length}}</span></footer>
</main>
</template>
<style scoped>
.coach {
  --coach-mark: #ffe093;
  --coach-focus: #fae29e;
  --coach-proof: #baf1df;
  --coach-decoy: #fff2cf;
  --coach-alert: #9e411a;
}
[data-theme="dark"] .coach {
  --coach-mark: #765523;
  --coach-focus: #624b21;
  --coach-proof: #164c43;
  --coach-decoy: #514125;
  --coach-alert: #ffb092;
}
.coach-heading { display:flex; align-items:center; flex-wrap:wrap; gap:12px }
.level-preview { color:var(--cet-brand-deep); border-color:var(--cet-brand-tint-2); font-size:14px }
#app .coach-heading h1 { margin:0; font:700 clamp(24px,3vw,36px)/1.3 var(--cet-serif); color:var(--cet-ink) }
.coach-heading span { padding:3px 10px; border-radius:7px; color:var(--cet-brand-deep); background:var(--cet-brand-tint); font-size:14px; font-weight:600 }
.coach header { margin-bottom:24px }
.coach{width:min(1340px,94vw);margin:24px auto;color:var(--cet-ink,#162b4c);line-height:1.55;font-size:15px}
header,.settings,.actions,.drawbar,.timer,.process{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header,.timer,.process{justify-content:space-between}h2,h3,p{margin:8px 0 14px}h2{font-size:21px}h3{font:23px Georgia,serif;color:var(--cet-brand-deep)}
a,.more,.teacher{color:var(--cet-brand-deep);text-decoration:none}button,select,.actions .art-link{font:inherit;border:1px solid var(--cet-input-border);border-radius:10px;color:inherit;background:transparent;padding:8px 12px;cursor:pointer}select{background:var(--cet-card-bg);min-width:0}button:disabled{opacity:1;cursor:default}button:focus-visible{outline:2px solid #ea9316;outline-offset:3px}button:not(:disabled):hover{border-color:var(--cet-brand)}
.process{margin:10px 0 23px;gap:0;display:grid;grid-template-columns:repeat(6,minmax(0,1fr))}.process div{display:flex;gap:10px;align-items:center;position:relative;color:var(--cet-muted)}
.process div:not(:last-child):after{content:'';height:2px;background:var(--cet-input-border);flex:1;margin-right:12px}.process .done:after{background:var(--cet-brand)!important}.process i{display:grid;place-items:center;border-radius:50%;width:30px;height:30px;border:1px solid var(--cet-input-border);font:17px Georgia}
.process .active,.process .done{color:var(--cet-brand-deep);font-weight:600}.active i,.done i{background:var(--cet-brand);color:var(--cet-brand-fg);box-shadow:0 0 0 5px #498cfe1f}
.paper{display:grid;grid-template-columns:59% 41%;box-shadow:0 14px 35px #1533600b;border:1px solid var(--cet-line);border-radius:20px;overflow:hidden;color:var(--cet-ink);background:var(--cet-surface);min-height:430px}
article,aside{padding:clamp(22px,3vw,48px);min-width:0}aside{background:var(--cet-brand-tint);border-left:1px solid var(--cet-line)}.meta,footer,.soft{font-size:14px;color:var(--cet-muted)}footer{margin:14px 0}
.stem{font:clamp(24px,2.35vw,40px)/1.55 Georgia,serif;margin:22px 0}.writing{touch-action:none;user-select:none}.stem b{font-weight:400;color:var(--cet-brand);margin-right:.2em}.stem button{display:inline-block;position:relative;border:none;padding:0 .095em;border-radius:4px}.writing button{cursor:crosshair}.mine,.student{background:linear-gradient(transparent 55%,var(--coach-mark) 55%,var(--coach-mark) 90%,transparent 90%)}
.stem svg{width:100%;height:14px;position:absolute;left:0;bottom:-3px;overflow:visible;pointer-events:none}path{vector-effect:non-scaling-stroke}.stem path{fill:none;stroke:var(--cet-brand);stroke-width:3;stroke-linecap:round;stroke-dasharray:320;animation:ink .42s var(--delay) ease-out both}.stem path.nib{animation:write .22s var(--delay) linear both;stroke:var(--cet-brand-deep);stroke-width:5}
@keyframes ink{from{stroke-dashoffset:320}to{stroke-dashoffset:0}}@keyframes write{0%{opacity:0}10%,85%{opacity:1}100%{transform:translateX(100%);opacity:0}}
.drawbar{font-size:14px}.drawbar button,.more{border:0;padding:5px}.keylist{margin-top:24px}.keylist strong{font:20px Georgia;color:var(--cet-brand-deep);margin-right:16px}
.para{display:grid;grid-template-columns:38px auto;gap:10px;align-items:start;padding:13px 5px;border-top:1px solid var(--cet-line)}.tag{padding:6px}.selected .tag,.next{background:var(--cet-brand);color:var(--cet-brand-fg);border-color:var(--cet-brand)}.sentence{font:19px/1.57 Georgia,serif;text-align:left;padding:2px 4px;border:none;border-radius:5px}
.sentence:not(:disabled):hover,.selected,.evidence{background:var(--cet-brand-tint-2)}.proof{background:var(--coach-proof)}.decoy{background:var(--coach-decoy)}
.timer{color:var(--cet-brand-deep);margin-bottom:20px}time{font:22px Georgia;font-variant-numeric:tabular-nums}progress{width:100%;accent-color:var(--cet-brand)}
.pick{font:19px/1.3 Georgia,serif;display:block;width:100%;text-align:left;margin:9px 0;background:var(--cet-surface)}.pick.chosen{border-color:var(--cet-brand);box-shadow:inset 4px 0 var(--cet-brand)}.actions{margin-top:24px;gap:9px}.next{margin-left:auto;padding:10px 18px}.hint{color:var(--cet-brand-deep)}p[role=alert]{color:var(--coach-alert)}summary{cursor:pointer}
@media(max-width:850px){.paper{grid-template-columns:1fr}.process div{flex-direction:column;gap:5px;font-size:clamp(11px,3vw,12px);white-space:nowrap}.process div:after{display:none}.settings{gap:5px}select{max-width:100%;font-size:13px;padding:7px}.stem{margin:12px 0}article,aside{padding:18px}.sentence{font-size:17px}h2{font-size:18px}.para{grid-template-columns:28px auto}.coach{margin-top:12px}}
@media(prefers-reduced-motion:reduce){.stem path{animation:none}.stem .nib{display:none}}
.rangebar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:14px;margin-bottom:10px;color:var(--cet-brand-deep)}.rangebar button{font-size:13px;padding:4px 9px}.reader{max-height:52vh;min-height:140px;overflow:auto;padding:4px 10px 12px 0;scrollbar-width:thin;scrollbar-color:#a3b8da transparent;overscroll-behavior:contain}.picking{user-select:none}.para .sentence{display:inline;white-space:normal;color:var(--cet-ink);padding:2px 3px;vertical-align:baseline;cursor:default}.picking .sentence{cursor:crosshair}.sentence.focus,.sentence.focus:hover{background:var(--coach-focus);box-shadow:inset 0 -2px #bd8623}.tag{color:var(--cet-brand);font:italic 20px Georgia}.pick.letter{display:inline-block;width:15%;margin:4px 1% 4px 0;text-align:center;padding:7px}.paper{overflow:visible}.paper aside{border-radius:0 20px 20px 0}.paper aside .actions{position:sticky;bottom:0;padding-block:12px;background:var(--cet-brand-tint)}.paper article{padding:clamp(16px,2.1vw,34px)}.paper .stem{font-size:clamp(20px,1.96vw,30px);line-height:1.5;margin:12px 0 20px}.reader .para{display:block;text-align:left;margin:0;padding:12px 0}.reader .para .tag{float:left;margin:1px 9px 0 0}.reader .para .sentence{display:inline;padding:3px 6px;margin:2px 0}
@media(max-width:850px){.reader{max-height:43vh}.paper aside{border-radius:0 0 20px 20px;border-left:0;border-top:1px solid var(--cet-line)}}
</style>
