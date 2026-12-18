<script setup>
import TeachingExplanation from '@/components/TeachingExplanation.vue'
import {ref,computed,onMounted,onUnmounted,watch} from 'vue'
import {useRoute,useRouter} from 'vue-router'
import TopNav from '@/components/TopNav.vue'
import VocabTabs from '@/components/VocabTabs.vue'
import {constellations} from '../utils/paraphrases'
import {senses} from '../utils/senses'
import originals from '../utils/readingSources.json'
import related from '../utils/contextExamples.json'
import {mountSky} from '../utils/sky'
import { trackLearning } from '@/utils/learningTrail'
import { activityKey } from '@/utils/trainingTarget'

const articles={...originals,...related.texts}
const route=useRoute(),router=useRouter()
const initial=()=>senses[Number(route.query.star)]?.id??19
const index=ref(initial()),active=ref(0),filter=ref(-1)
const dialog=ref(),dust=ref(),canvas=ref(),space=ref(),cloud=ref()
const paused=ref(window.matchMedia('(prefers-reduced-motion: reduce)').matches)
const query=ref(''),ask=ref(false),result=ref(''),recent=ref([])
const visible=computed(()=>senses.filter(p=>(filter.value<0||p.g===filter.value)&&p.search.includes(query.value.trim().toLowerCase())))
const chosen=computed(()=>senses[index.value])
const term=computed(()=>chosen.value.terms[active.value]||chosen.value.terms[0])
const source=computed(()=>term.value.source||chosen.value)
const terms=computed(()=>ask.value?chosen.value.terms.slice(0,1):chosen.value.terms)
const article=computed(()=>articles[source.value.article])
const excerpt=computed(()=>term.value.kind==='question'||term.value.kind==='related'&&source.value.right.includes(term.value.text)?source.value.right:source.value.left)
const zoomPercent=ref(100)
const exampleCount=computed(()=>terms.value.filter(t=>t.kind!=='practice').length)
let sky
function context(value,word){
 const i=value.indexOf(word)
 return i<0?[value,'','']:[value.slice(0,i),word,value.slice(i+word.length)]
}
const quote=computed(()=>context(excerpt.value,term.value.text))
const line=computed(()=>context(article.value.paras[source.value.para],source.value.left))
const match=computed(()=>context(line.value[1],term.value.source?term.value.text:chosen.value.a))
function openSource(){
 dialog.value.showModal()
 dialog.value.querySelector('mark')?.scrollIntoView({block:'center'})
}
function select(id){
 sky?.hold(false);index.value=id;active.value=0;ask.value=false;result.value=''
 const needle=query.value.trim().toLowerCase()
 if(needle)active.value=Math.max(0,chosen.value.terms.findIndex(t=>t.text.toLowerCase().includes(needle)))
 if(String(id)!==route.query.star)router.replace({query:{...route.query,star:String(id)}})
}
function openGroup(id){
 select(id)
 space.value.scrollIntoView({block:'center',behavior:paused.value?'instant':'smooth'})
}
function group(g){
 filter.value=filter.value===g?-1:g;query.value=''
 if(filter.value>=0)select(senses.find(p=>p.g===g).id)
}
let round='',first=true,assisted=true
function toggleQuiz(fresh=false){
 sky?.hold(false);active.value=0;ask.value=!ask.value;result.value=''
 if(ask.value){
  round=activityKey()
  first=true
  // A normal quiz opens after displaying both terms. A direct quiz has not shown the pair yet.
  assisted=fresh!==true
 }
}
if(route.query.quiz==='1')toggleQuiz(true)
const choices=computed(()=>[chosen.value,...senses.filter(p=>p.g===chosen.value.g&&p.id!==index.value&&p.no!==chosen.value.no).slice(0,2)].sort((x,y)=>x.b.localeCompare(y.b)))
function grade(p){
 const data={activity_id:round,material_id:index.value,source:'exam',skill:'paraphrase',
             assisted:assisted||!first,correct:p.id===index.value}
 const level=chosen.value.article.startsWith('cet6-')?'cet6':'cet4'
 if(first&&!data.correct)trackLearning('synonyms','step',level,{...data,step:'pair'})
 if(data.correct)trackLearning('synonyms','complete',level,{...data,step:first?'pair':'retry'})
 first=false
 if(p.id!==index.value){result.value='再想想，留意词性和语境。';return}
 if(!recent.value.includes(p.id))recent.value.push(p.id)
 try{localStorage.setItem('cet-paraphrases-source-v2',JSON.stringify(recent.value))}catch{}
 result.value='答对了';ask.value=false;active.value=1
}
onMounted(()=>{
 try{const v=JSON.parse(localStorage.getItem('cet-paraphrases-source-v2')||'[]');if(Array.isArray(v))recent.value=[...new Set(v.filter(x=>Number.isInteger(x)&&senses[x]))]}catch{}
 sky=mountSky(space.value,canvas.value,dust.value,cloud.value,()=>({
  paused:paused.value,group:visible.value.length?chosen.value:null,active:active.value,testing:ask.value,color:chosen.value.color
 }),value=>{zoomPercent.value=Math.round(value*100)})
})
onUnmounted(()=>sky?.destroy())
watch(()=>route.query.star,()=>{if(initial()!==index.value){query.value='';filter.value=-1;select(initial())}})
watch(query,()=>{
 if(!visible.value.length)return
 const needle=query.value.trim().toLowerCase()
 const exact=visible.value.find(p=>p.terms.some(t=>t.text.toLowerCase()===needle))
 select(exact?.id??(visible.value.includes(chosen.value)?index.value:visible.value[0].id))
})
</script>
<template>
 <TopNav active="vocab"/><VocabTabs active="synonyms"/>
 <main class="cosmos" :style="{'--hue':chosen.color}">
  <div class="nebula" aria-hidden="true"><canvas ref="cloud"/></div>
  <header>
   <h1>同义星系</h1>
   <div class="tools"><input v-model="query" placeholder="搜索词义或短语" type="search" aria-label="搜索星系"/><button @click="paused=!paused">{{paused?'继续转动':'暂停转动'}}</button></div>
  </header>
  <div class="types"><button v-for="([g,c],i) in constellations" :key="g" @click="group(i)" :style="{color:c}" :aria-pressed="filter===i">{{g}}</button></div>
  <div class="layout">
   <section ref="space" class="space" aria-label="同一含义下的表达">
    <canvas aria-hidden="true" ref="dust" class="dust"/><canvas ref="canvas" aria-label="拖动旋转，滚轮缩放"/>
    <template v-if="visible.length">
     <div v-if="!ask" class="sky-key">
      <span>真题用例 <b>{{exampleCount}}</b></span>
      <span v-if="terms.length>exampleCount">拓展写法 <b>{{terms.length-exampleCount}}</b></span>
     </div>
     <div v-if="!ask" class="core">{{chosen.title}}</div>
     <button v-for="(v,i) in terms" :key="chosen.id+'-'+v.text" data-ray :data-color="v.color" :data-kind="v.kind" :aria-pressed="active===i" @click="active=i" :style="{'--ray':v.color}" class="term" @pointerenter="$event.pointerType==='mouse'&&sky?.hold(true)" @pointerleave="sky?.hold(false)"><span lang="en">{{v.text}}</span></button>
    </template>
    <span class="sky-zoom" aria-label="缩放比例">ZOOM　{{zoomPercent}}%</span>
    <div class="control"><button @click="sky.zoom(.83)" aria-label="缩小">−</button><button @click="sky.reset()">归位</button><button @click="sky.zoom(1.2)" aria-label="放大">＋</button></div>
   </section>
   <aside v-if="visible.length">
    <div class="line"><b>{{chosen.group}}</b><span>已答对 {{recent.length}} / {{senses.length}}</span></div>
    <div :key="chosen.id+'-'+active" class="detail">
     <div class="eyebrow" :style="{color:term.color}">{{term.role}}{{term.source?' · '+source.where:''}}</div>
     <h2 lang="en">{{term.text}}</h2>
     <p v-if="term.source" class="quote" lang="en">{{quote[0]}}<strong :style="{color:term.color}">{{quote[1]}}</strong>{{quote[2]}}</p>
     <template v-if="!ask">
      <p v-if="term.kind==='practice'" class="reference">原文写法　<span lang="en">{{chosen.a}}</span></p>
      <p class="note"><TeachingExplanation :text="term.note||chosen.note" question="回到原句，哪两个词或短语表达了相同的意思？" /></p>
     </template>
     <div v-else class="answers"><p>真题中用了哪种改写？</p><button v-for="p in choices" :key="p.id" @click="grade(p)">{{p.b}}</button></div>
     <p aria-live="polite" v-if="result">{{result}}</p>
    </div>
    <div class="origin">
     <span>{{term.source?'':'参考题 · '}}{{source.source}}</span>
     <template v-if="!ask">
      <button class="art-link" @click="openSource">查看原文</button>
      <RouterLink class="art-link" v-if="source.lesson!=null" :to="'/reading/coach?case='+source.lesson">阅读指导</RouterLink>
     </template>
    </div>
    <div class="line foot"><button class="action" @click="toggleQuiz">{{ask?'返回星群':'测一测'}}</button><button @click="select(visible[(visible.indexOf(chosen)+1)%visible.length].id)">下一组</button></div>
   </aside>
   <aside v-else>没有找到相应的表达。<button @click="query='';filter=-1">清空筛选</button></aside>
  </div>
  <div class="list"><button v-for="p in visible" :key="p.id" @click="openGroup(p.id)" :aria-pressed="p.id===index" :style="{color:p.color}">{{recent.includes(p.id)?'✓ ':''}}{{p.a}}<small>{{p.title}}</small><small>{{p.source}}</small></button></div>
  <dialog ref="dialog">
    <header><b>{{source.source}}　{{source.kind}}</b><button @click="dialog.close()">返回星系</button></header>
    <div class="sourcebody">
     <div class="question"><b>{{source.no}}.</b> {{source.stem}}<p v-if="source.right!==source.stem">{{source.answer}}. {{source.right}}</p>
     <p v-if="term.kind==='related'"><strong>{{term.text}}</strong>　{{chosen.title}}</p>
     <p v-else><strong>{{chosen.a}} ↔ {{chosen.b}}</strong>　{{chosen.meaning}}</p></div>
     <h2>{{article.title}}</h2>
     <p v-for="(v,k) in article.paras" :key="k" class="sourcepara"><b>{{k}}</b>
      <span v-if="k===source.para">{{line[0]}}<mark>{{match[0]}}<strong>{{match[1]}}</strong>{{match[2]}}</mark>{{line[2]}}</span>
      <span v-else>{{v}}</span></p>
    </div>
  </dialog>
 </main>
</template>
<style scoped>
.cosmos{position:relative;isolation:isolate;background:#03091c;color:#f2f6ff;min-height:calc(100dvh - 120px);padding:clamp(16px,2.6vw,42px) 4vw 30px;overflow:hidden;line-height:1.5}
header,header>div,.line,.layout,.list,.types,.control{display:flex;align-items:center;gap:16px}header,.line{justify-content:space-between}header{flex-wrap:wrap;position:relative;z-index:2}header span,.line span,.tips{color:#adbfdf;font-size:13px}h1{font-size:clamp(24px,2vw,36px);margin:0;letter-spacing:.06em}.layout{gap:0;position:relative}.space{height:clamp(485px,61vh,770px);position:relative;flex:1;min-width:0}canvas{position:absolute;inset:0;width:100%;height:100%;cursor:grab;touch-action:none}canvas:active{cursor:grabbing}
aside{position:relative;width:clamp(295px,31%,460px);padding:clamp(18px,2vw,34px);background:linear-gradient(130deg,#172957b0,#0a122ccc);box-shadow:inset 0 1px #d6edff42,0 20px 70px #0003;border:1px solid #9cadff29;border-radius:24px;overflow:hidden}aside:before{content:'';position:absolute;top:-90px;right:-100px;width:220px;height:160px;background:var(--hue);filter:blur(70px);opacity:.23;pointer-events:none}.line b{color:var(--hue)}.detail{animation:ignite .38s ease-out;margin:24px 0;min-height:225px}h2{font:normal clamp(26px,2.2vw,42px)/1.08 Georgia,serif;margin:6px 0;overflow-wrap:anywhere}.quote{font:17px/1.42 Georgia,serif;color:#cbdaee;margin:7px 0}.foot{flex-wrap:wrap;gap:10px;margin-top:22px;border-top:1px solid #ffffff29;padding-top:16px}
input,button{border:1px solid #b7d5ff2e;background:#15264a99;color:inherit;font:inherit;font-size:14px;padding:8px 14px;border-radius:12px;cursor:pointer}input{cursor:text;width:min(210px,46vw);color:white}input::placeholder{color:#c1cde5}button:hover,button[aria-pressed=true]{border-color:currentColor;background:#2d467e85}button:focus-visible,input:focus-visible,a:focus-visible{outline:2px solid white}.action{color:#092046;background:var(--hue);font-weight:bold;padding-inline:24px}.action:hover{background:white}
.control{position:absolute;z-index:1;left:0;bottom:0;gap:6px}.types{position:relative;gap:7px;flex-wrap:wrap;margin:16px 0}.types button{font-size:13px;padding:5px 10px;border-radius:20px;background:#071537a6}.list{position:relative;margin-top:26px;padding-top:16px;border-top:1px solid #859fff35;gap:8px;flex-wrap:wrap}.list button,.answers button{font:17px Georgia,serif}.answers{display:grid;gap:8px}
@keyframes ignite{from{opacity:.4;transform:translateY(6px)}}
@media(max-width:820px){.layout{display:block}.space{height:500px;margin-bottom:18px}.types{margin:12px 0 0}.types button{font-size:12px;padding:4px 7px}aside{width:100%;margin-bottom:20px}.detail{min-height:0;margin:16px 0}.control{bottom:8px}.tools{gap:8px}header{gap:10px}}
@media(prefers-reduced-motion:reduce){.detail{animation:none}}
.cosmos .dust{pointer-events:none;mix-blend-mode:screen}.origin{display:flex;gap:10px;flex-wrap:wrap;align-items:center;color:#e1eaff;font-size:13px;margin:10px 0 14px}.cosmos .detail{margin:14px 0;min-height:195px}.cosmos aside{background:#071329da;backdrop-filter:blur(14px)}.types button{background:#061329d9!important}.cosmos .list{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr))}.list button{display:flex;flex-direction:column;align-items:start;justify-content:center;text-align:left;min-height:70px;gap:6px}.list small{font:12px "Microsoft YaHei",sans-serif;color:#c0cde3}.cosmos dialog{border:0;padding:0;border-radius:18px;width:min(890px,90vw);height:min(85vh,940px);background:white;color:#142d55;overflow:hidden}.cosmos dialog[open]{display:flex;flex-direction:column}.cosmos dialog::backdrop{background:#040b1ecf;backdrop-filter:blur(6px)}dialog header{background:#eff5ff;border-bottom:1px solid #cedaea;padding:12px 24px}dialog button{color:white;background:#19355a}.sourcebody{overflow:auto;padding:22px 5%;scroll-padding:130px 0 20px}.question{position:sticky;top:-22px;padding:15px 0;background:white;border-bottom:1px solid #ccd6ee;z-index:1;font:18px/1.45 Georgia,serif}.question p{margin:6px 0}.sourcepara{display:grid;grid-template-columns:2em 1fr;font:20px/1.66 Georgia,serif;margin:20px auto}.sourcepara b{color:#4273ba}mark{background:#ffeaab;color:#14294f}mark strong{color:#863710;text-decoration:underline;text-underline-offset:4px}.sourcebody h2{font-size:26px;margin-top:20px}
@media(max-width:840px){.question{position:static}.sourcepara{font-size:17px}}
.nebula{position:absolute;inset:0 0 auto;height:clamp(860px,112vh,1450px);overflow:hidden;pointer-events:none;z-index:-1;mask-image:linear-gradient(#000 62%,transparent)}
.nebula:before,.nebula:after{content:'';position:absolute;inset:0;pointer-events:none}
.nebula:before{background:url('../assets/reading-nebula.png') center/cover;transform:translate3d(var(--cloud-x,0%),var(--cloud-y,0%),0) rotate(var(--cloud-turn,0deg)) scale(var(--cloud-scale,1.2));will-change:transform}
.nebula:after{background:linear-gradient(#030919a1,transparent 27%,#03091c24 75%,#03091c)}
.nebula canvas{mix-blend-mode:screen;pointer-events:none;filter:blur(1.4px)}
.space{margin-right:18px;isolation:isolate}
.space .term{position:absolute;top:0;left:0;display:flex;justify-content:center;padding:14px 0 0;font:500 clamp(16px,1.35vw,23px)/1.16 Georgia,serif;border:none;background:transparent;color:var(--ray);transform-origin:50% 0;will-change:transform;pointer-events:none}
.term:not([style*="transform"]){visibility:hidden}
.space .term span{display:block;text-align:center;pointer-events:auto;background:rgba(2,10,33,.74);border:1px solid transparent;border-radius:11px;padding:4px 8px;overflow-wrap:anywhere;text-wrap:balance;text-shadow:0 1px 4px #01061f;transition:box-shadow .25s,background .25s}
.space .term[aria-pressed=true] span,.space .term:hover span,.space .term:focus-visible span{border-color:var(--ray);box-shadow:0 0 24px color-mix(in srgb,var(--ray) 26%,transparent);background:#081531f2;color:white}
.space .term:focus-visible{outline:none}
.core{position:absolute;left:50%;top:calc(50% + 26px);transform:translateX(-50%);max-width:30%;pointer-events:none;text-align:center;font-size:clamp(14px,1.25vw,20px);font-weight:600;color:#fff;text-shadow:0 0 6px #020919,0 1px 3px black;text-wrap:balance}
.eyebrow{font-size:13px;margin-top:18px}.note{font-size:14px;line-height:1.75;color:#d1dcf0;border-top:1px solid #b4d7ff21;padding-top:14px;margin:14px 0 0}.reference{color:#a7c0de;font-size:14px}.reference span{font:18px Georgia,serif;color:#9ce5ff}
.quote{max-height:145px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:#708dbb transparent}.quote strong{font-weight:600}
@media(max-width:1050px){.space .term{font-size:15px}.space .term span{padding:3px 5px}.space{margin-right:8px}.cosmos{padding-inline:3vw}}
@media(max-width:820px){.space{margin-right:0}.nebula{height:1040px}.nebula:before{background-position:24% center}.core{font-size:14px}.cosmos .detail{min-height:0}.space .term{font-size:clamp(14px,3.8vw,18px)}.cosmos input{width:min(58vw,390px)}}
.space .term:before{content:'';position:absolute;left:50%;top:0;transform:translate(-50%,-50%);width:36px;height:36px;pointer-events:auto;border-radius:50%;cursor:pointer}
.space .term:hover:before{box-shadow:inset 0 0 12px color-mix(in srgb,var(--ray) 40%,transparent)}
.space .term span{cursor:pointer}
.origin>span{flex-basis:100%;overflow-wrap:anywhere}
.origin .art-link,.foot button{flex:1 1 auto;min-height:40px}
.space .term:focus-visible span{outline:2px solid white;outline-offset:2px}
.cosmos .detail,.cosmos .quote{overflow-wrap:anywhere}
@media(max-width:540px){.space{height:535px}.cosmos .control{bottom:0}.cosmos .term span{line-height:1.23}.cosmos .term[data-kind=practice] span{font-size:13px}}
</style>
