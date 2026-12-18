<script setup lang="ts">
import WritingMethod from '@/components/WritingMethod.vue'
import { trackLearning } from '@/utils/learningTrail'
import TeachingExplanation from '@/components/TeachingExplanation.vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { examples, groups, slots, type Choice } from './content'
import { clean, createDraft, family, frames, groupsOfBlocks, join, detach, paragraphs, missingPiece, pieceById, restore, suggestions, tokens, warnings, type Draft } from './composition'
import { breaks, chainFor, connectionTip, labels as shortLabels, nextStep, pickPosition, plan, repairOrder, stepPosition } from './connections'
import type { Verdict } from './transition'
import BlockOutline from './BlockOutline.vue'
import { blockShape as shape } from './notch'
import { useBlockDrag } from './drag'
import RhineIcon from '@/components/RhineIcon.vue'

const props = defineProps<{ level: 'CET-4'|'CET-6'; busy: boolean; modelName: string; model: string; mode: 'local'|'model'|null }>()
const emit = defineEmits<{ review: [topic: string, essay: string, submit: boolean] }>()
const images = import.meta.glob('./art/piece-*.webp',{ eager:true, import:'default' }) as Record<string,string>
const icon = (id: number) => images['./art/piece-'+id+'.webp']
const storagePrefix = 'cet-essay-studio-v2-'
const key = storagePrefix + props.level
const otherKey = storagePrefix + (props.level === 'CET-4' ? 'CET-6' : 'CET-4')
const offerImport = ref(false)
let importedLegacy = false
const index = ref(0)
const drafts = ref<Draft[]>(examples.map((_,i) => createDraft(i,false,props.level)))
const saved = ref(true)
// V1 stored all levels together. Never claim its drafts just by viewing a level.
function legacyDrafts() {
  if (localStorage.getItem(key) || JSON.parse(localStorage.getItem(otherKey) || 'null')?.importedLegacy) return
  const data = JSON.parse(localStorage.getItem('cet-essay-blocks-v1') || 'null')
  if (Array.isArray(data?.drafts) && data.drafts.length) return data
}
try {
  const data = JSON.parse(localStorage.getItem(key) || 'null')
  importedLegacy = data?.importedLegacy === true
  if (Number.isInteger(data?.index) && examples[data.index]) index.value = data.index
  if (Array.isArray(data?.drafts)) drafts.value = examples.map((_,i)=>restore(data.drafts[i],i,props.level))
  offerImport.value = !!legacyDrafts()
} catch { saved.value = false }
watch([index,drafts],() => {
  offerImport.value = false
  try { localStorage.setItem(key,JSON.stringify({ index:index.value,drafts:drafts.value,importedLegacy })); saved.value=true }
  catch { saved.value=false }
},{deep:true})
function importLegacy() {
  try {
    const data = legacyDrafts()
    offerImport.value = false
    if (!data) return
    const restored = examples.map((_,i) => restore(data.drafts[i],i,props.level))
    importedLegacy = true
    drafts.value = restored
    if (Number.isInteger(data.index) && examples[data.index]) index.value = data.index
    history.value = []
    future.value = []
    select(used.value[0] || 1)
  } catch { saved.value = false }
}
const draft = computed(() => drafts.value[index.value])
type Panel = 'blocks' | 'fill' | 'paper'
const panel = ref<Panel>('blocks')
const expanded = ref(true)
const selected = ref(1)
const slot = ref('context')
const query = ref('')
const group = ref('')
const custom = ref('')
const notice = ref('')
const history = ref<Draft[]>([])
const future = ref<Draft[]>([])
const snapped = ref(0)
const snapKey = ref(0)
const desk = ref<HTMLElement>()
const palette = ref<HTMLElement>()
const library = ref<HTMLElement>()
const mobileTools = ref(false)
const compact = ref(false)
const category = ref(0)
const hasFrame = computed(() => used.value.includes(1))
const missing = computed(() => missingPiece(draft.value))
const frameIndex = computed(() => frames.findIndex(pair => pair.start === draft.value.variants[1] && pair.end === draft.value.variants[9]))
const label = (id:number) => id===1?'开头':id===9?'结尾':pieceById(id).title
const middle = computed(() => used.value.filter(id => id!==1 && id!==9))
const entry = (id:number) => id===9 ? shape(1).bottom : shape(id).top
const exit = (id:number) => id===1 ? shape(1).top : shape(id).bottom
const faults = computed(()=>breaks(middle.value))
const repair = computed(()=>repairOrder(middle.value))
const rejection = ref('')
function moveBlock(id:number,delta:number) {
  const at=stepPosition(middle.value,id,delta)
  if (at===undefined) {
    rejection.value='这个方向没有匹配的接口'
    return
  }
  variant(id,draft.value.variants[id],at)
  nextTick(()=>currentRow(id)?.querySelector<HTMLButtonElement>('.handle')?.focus())
}
function grab(event:PointerEvent,id:number) {
  if (family(id)) begin(event,{id,variant:draft.value.variants[id],placed:true,chain:chainFor(middle.value,id)})
}
function beginChoice(event:PointerEvent,id:number,variant:number) {
  begin(event,{id,variant,chain:chainFor(middle.value,id)})
}
const choices = computed(() => groupsOfBlocks[category.value].ids.filter(id => id!==9).map(id => ({
  id, problem:id===1?'':pickPosition(middle.value,id).reason,
  variants:id===1 ? frames.map(pair => ({label:pair.title,text:pieceById(1).variants[pair.start].text,end:pieceById(9).variants[pair.end].text})) :
    pieceById(id).variants.map(v => ({...v,end:''}))
})))
function slotShape(key:string) {
  const form = slots[key].form
  return form==='完整句' ? 'clause' : form==='动词原形短语' ? 'verb' : 'noun'
}
const paletteText = (text:string) => text.replace(/\{([a-zA-Z]+)\}/g,(_,k:string)=>'〔'+slots[k].label+'〕')
const placed = (id:number, variant:number) => used.value.includes(id) && (id===1 ? frameIndex.value : draft.value.variants[id])===variant
const currentRow = (id:number) => desk.value?.querySelector<HTMLElement>('[data-block="'+id+'"]')
const reveal = (id:number) => nextTick(()=>currentRow(id)?.scrollIntoView?.({block:'nearest',inline:'nearest'}))
const used = computed(() => draft.value.paragraphs.flat())
const ranked = computed(() => used.value.map(id => ({ id, parts:tokens(draft.value,id) })))
function canvasParts(id:number) {
  const parts = tokens(draft.value,id)
  const punctuation = /^[,.;:!?]+/
  return parts.map(({key,text},i) => ({
    key,
    text: parts[i-1]?.key ? text.replace(punctuation,'') : text,
    mark: key ? parts[i+1]?.text.match(punctuation)?.[0] : ''
  }))
}
const open = computed(() => [...new Set(ranked.value.flatMap(b => b.parts.filter(t=>t.key && !t.text).map(t=>t.key)))])
const named = computed(() => [...new Set(ranked.value.flatMap(b => b.parts.filter(t=>t.key).map(t=>t.key)))])
const tips = computed(() => warnings(draft.value))
const text = computed(() => draft.value.paragraphs.filter(a=>a.length).map(a=>a.map(id=>tokens(draft.value,id).map(t=>t.text).join('')).join(' ')).join('\n\n'))
const methodText = computed(() => !open.value.length ? text.value : named.value.includes('reason') ? draft.value.values.reason : '')
const count = computed(() => text.value.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g)?.length ?? 0)
const ready = computed(() => !missing.value && !open.value.length && !!draft.value.prompt.trim() && count.value<=1000 && text.value.length<=20000 && draft.value.prompt.length<=4000)
const mine = '我的语料'
const shelfKey = 'cet-essay-checked-v1'
const errorKey = 'cet-essay-issues-v1'
type Entry = { en:string; key:string; via:'model'|'local' }
function stored(name:string) {
  try {
    const rows=JSON.parse(localStorage.getItem(name) || '[]')
    if (Array.isArray(rows)) return rows
  } catch { saved.value=false }
  return []
}
const shelf=ref<Entry[]>(stored(shelfKey).filter(e=>e && typeof e.en==='string' && Object.prototype.hasOwnProperty.call(slots,e.key) && ['local','model'].includes(e.via)))
const mineOnly=ref(false)
const personal=computed<Choice[]>(()=>shelf.value.filter(e=>e.key===slot.value).map(e=>({en:e.en,zh:slots[e.key].label+' · '+(e.via==='model'?'AI 检测通过':'本机检测通过'),slots:[e.key],group:mine})))
const options = computed(() => {
  const own = personal.value.filter(item=>item.en.toLowerCase().includes(query.value.trim().toLowerCase()))
  if(mineOnly.value) return own
  return suggestions(slot.value,index.value,group.value,query.value)
})
const testing=ref(false)
const verdict=ref<Verdict>()
const failure=ref('')
let active:AbortController|undefined
function cancelCheck(){
  active?.abort()
  active=undefined
  testing.value=false
  verdict.value=undefined
  failure.value=''
}
watch([index,selected,slot,custom,draft,()=>props.level,()=>props.model,()=>props.mode],cancelCheck,{deep:true,flush:'sync'})
onBeforeUnmount(cancelCheck)
const valueToCheck = computed(()=>clean(custom.value.replace(/[\r\n]+/g, ' ')))
const surrounding = computed(()=>{
  const k=slot.value
  const edited={...draft.value,values:{...draft.value.values,[k]:valueToCheck.value}}
  const lines=used.value.map(id=>tokens(edited,id))
  const line=(i:number,target:boolean)=>lines[i]?.map(t=>{
    if (!t.key) return t.text
    if (target && t.key===k) return '【'+t.text+'】'
    return t.text || '〔'+slots[t.key].label+'〕'
  }).join('')
  return lines.flatMap((parts,i)=>parts.some(t=>t.key===k)?[[line(i-1,false),line(i,true),line(i+1,false)].filter(Boolean).join(' ')]:[])
})
function saveShelf(entries:Entry[]) {
  localStorage.setItem(shelfKey,JSON.stringify(entries))
  shelf.value=entries
}
function discard(phrase:string) {
  try { saveShelf(shelf.value.filter(e=>e.en!==phrase||e.key!==slot.value)) }
  catch { failure.value='浏览器存储不可用，移除失败。' }
  verdict.value=undefined
}
function rememberIssue(result:Verdict,en:string) {
  const rows=stored(errorKey)
  const entry={level:props.level,category:result.category,example:en,advice:result.advice,at:Date.now()}
  if(rows.some(r=>r?.level===entry.level&&r.example===en&&r.category===entry.category&&entry.at-r.at<86400000)) return
  localStorage.setItem(errorKey,JSON.stringify([entry,...rows].slice(0,200)))
}
async function checkTransition(){
  const phrase=valueToCheck.value, key=slot.value
  if(testing.value||!key||!phrase) return
  cancelCheck()
  const controller=new AbortController()
  active=controller
  testing.value=true
  notice.value=''
  const timer=window.setTimeout(()=>controller.abort(),40000)
  try{
    const {inspect}=await import('./transition')
    if(active!==controller) return
    let result=inspect(draft.value,key,phrase)
    const via=props.mode
    if(result.passed && via==='model'){
      const res=await fetch('/api/writing/check-transition',{
        method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,
        body:JSON.stringify({phrase,level:props.level,model:props.model,topic:draft.value.prompt,slot:form.value.label,form:form.value.form,contexts:surrounding.value})
      })
      if(!res.ok) throw Error()
      result=await res.json()
      if(typeof result?.passed!=='boolean' || typeof result.advice!=='string'||!result.advice.trim()||typeof result.suggestion!=='string'||typeof result.category!=='string'||result.passed!==(result.category==='通过')||result.passed&&result.suggestion.trim()) throw Error()
    }
    if(active!==controller || controller.signal.aborted) return
    if(result.passed){
      if(!via) throw Error()
      const rest=shelf.value.filter(e=>e.key!==key||e.en.toLowerCase()!==phrase.toLowerCase())
      saveShelf([{key,en:phrase,via},...rest])
      mineOnly.value=true
      query.value=group.value=''
    }else{
      try { rememberIssue(result,phrase) } catch { saved.value=false }
    }
    verdict.value=result
  }catch{
    if(active===controller) failure.value='检测或保存未完成，语料未入库。请稍后重试。'
  }finally{
    window.clearTimeout(timer)
    if(active===controller) {
      if(controller.signal.aborted) failure.value='检测超时，语料未入库。'
      testing.value=false
      active=undefined
    }
  }
}
const form = computed(() => slots[slot.value])
const currentSample = computed(() => examples[index.value].values[slot.value])
const controls = computed(() => {
  if (missing.value) return missing.value[1]
  if (!draft.value.prompt.trim()) return '请补上英文题干'
  if (count.value>1000) return '评分最多支持 1000 词。'
  if (text.value.length>20000 || draft.value.prompt.length>4000) return '题干最多 4000 字符，正文最多 20000 字符。'
  return open.value.length ? '还有 '+open.value.length+' 处语料待填' : '全文已拼好'
})
function run() {
  if (ready.value) return requestScore(true)
  if (!draft.value.prompt.trim()) {
    const input = desk.value?.closest('.essay-studio')?.querySelector('textarea')
    if (input) {
      input.closest('details')!.open=true
      input.focus()
    }
    return
  }
  if (missing.value) return focusBlock(missing.value[0])
  const next = ranked.value.find(b=>b.parts.some(t=>t.key&&!t.text))
  if (next) {
    const field = next.parts.find(t=>t.key&&!t.text)!.key
    pick(next.id,field)
    reveal(next.id)
    nextTick(()=>library.value?.querySelector<HTMLTextAreaElement>('textarea[aria-label="自填语料"]')?.focus())
  }
}
// Preview and review can both refer to the same finished composition.
let recordedDraft = ''
function recordComposition() {
  if (!ready.value || recordedDraft === text.value) return
  recordedDraft = text.value
  trackLearning('blocks', 'complete', props.level, { skill: 'task', assisted: true })
}
function requestScore(submit:boolean) {
  if (!ready.value || props.busy) return
  recordComposition()
  emit('review',draft.value.prompt.trim(),text.value,submit)
}
function snapshot() { return JSON.parse(JSON.stringify(draft.value)) as Draft }
function record() {
  rejection.value=''
  history.value.push(snapshot())
  if (history.value.length>60) history.value.shift()
  future.value=[]
  notice.value=''
}
function restoreAction(redo=false) {
  const from=redo?future:history, to=redo?history:future
  if (!from.value.length) return
  to.value.push(snapshot())
  drafts.value[index.value] = from.value.pop()!
  select(used.value.includes(selected.value)?selected.value:used.value[0] || 1)
  category.value=family(selected.value)
}
watch(index,()=>{
  history.value=[]
  future.value=[]
  select(used.value[0]||1)
  category.value=0
  panel.value='blocks'
  mobileTools.value=false
})
function select(id:number, field?:string) {
  rejection.value=''
  if(selected.value!==id||field!==slot.value) mineOnly.value=false
  selected.value=id
  const available = used.value.includes(id) ? tokens(draft.value,id).filter(t=>t.key) : []
  slot.value=field || available.find(t=>!t.text)?.key || available[0]?.key || ''
  group.value=query.value=''
  custom.value=draft.value.values[slot.value] || ''
  notice.value=''
}
function mobile() { return window.innerWidth<=840 }
function openPanel(type:Panel) {
  rejection.value=''
  panel.value=type
  mobileTools.value=mobile()
  notice.value=''
  nextTick(()=>(type==='blocks'?palette:library).value?.scrollTo?.(0,0))
}
function pick(id:number,field:string) {
  select(id,field)
  openPanel('fill')
}
function browse(f:number, id?:number) {
  category.value=f
  if(id && used.value.includes(id)) select(id)
  openPanel('blocks')
  if(id && id!==1) nextTick(()=>palette.value?.querySelector('[data-family-id="'+id+'"]')?.scrollIntoView?.({block:'nearest'}))
}
function focusBlock(id:number) {
  browse(family(id),id)
}
function preview() {
  recordComposition()
  openPanel('paper')
}
function flash(id:number) { snapped.value=id; snapKey.value++ }
function removeBlock(id:number) {
  const next=snapshot()
  const issue=detach(next,id)
  if (issue) {
    rejection.value=issue+'，请先移除后面的关联积木'
    return
  }
  record()
  draft.value.paragraphs=next.paragraphs
  category.value=family(id)
  select(used.value[0] || 1)
}
function fixOrder() {
  const body=repair.value
  record()
  draft.value.paragraphs=paragraphs(hasFrame.value ? [1,...body,9] : body)
}
function variant(id:number,value:number,at?:number) {
  const next=snapshot()
  const issue=join(next,id,value,at)
  if (issue) {
    rejection.value=issue
    return
  }
  if (JSON.stringify(next)!==JSON.stringify(draft.value)) {
    record()
    drafts.value[index.value]=next
  }
  select(id)
  mobileTools.value=false
  flash(id)
  reveal(id)
}
function clearDesk() {
  record()
  draft.value.paragraphs=[]
  draft.value.values={}
  compact.value=false
  panel.value='blocks'
  category.value=0
  select(1)
  mobileTools.value=false
}
function changeEnding(event:Event) {
  variant(9,Number((event.target as HTMLSelectElement).value))
}
function sample() {
  record()
  drafts.value[index.value]=createDraft(index.value,true,props.level)
  category.value=0
  select(1)
  preview()
}
function reset() {
  record()
  draft.value.values={}
  select(used.value[0] || 1)
  mobileTools.value=false
  notice.value='已清空语料，句型保持不变。'
}
function startChoice(event:PointerEvent,item:Choice) {
  if (event.pointerType !== 'touch' || (event.target as HTMLElement).closest('.grip')) begin(event,{choice:item})
}
function fill(value:string,id=selected.value,k=slot.value) {
  if(!k) return
  record()
  draft.value.values[k]=clean(value)
  select(id,k)
  flash(id)
  if (k==='topic') notice.value='开头和结尾已同步更新主题。'
  mobileTools.value=false
  reveal(id)
}
function applyChoice(item:Choice,id=selected.value,k=slot.value) {
  if (!item.slots.includes(k)) {
    notice.value='这里需要'+(slots[k]?.form || '另一种语料')+'。这条语料适合「'+item.slots.map(s=>slots[s]?.label).join('、')+'」。'
    return
  }
  fill(item.en,id,k)
}
function advance() {
  const todo=ranked.value.flatMap(b=>b.parts.filter(t=>t.key&&!t.text).map(t=>({id:b.id,key:t.key})))
  if (todo.length) {
    const i=todo.findIndex(v=>v.key===slot.value)
    const item=todo[(i+1)%todo.length]
    pick(item.id,item.key)
    reveal(item.id)
  } else if(missing.value) focusBlock(missing.value[0])
  else preview()
}
async function copy() {
  try { await navigator.clipboard.writeText(text.value); notice.value='已复制全文。' }
  catch { notice.value='浏览器未允许复制，请在预览中选中正文复制。' }
}
const {moving,point,over,begin,suppress}=useBlockDrag((item,target)=>{
  if (item.choice) applyChoice(item.choice,target.piece,target.key)
  else variant(item.id,item.variant,target.at)
})
const insertion = computed(()=>{
  const item=moving.value
  const at=over.value?.at
  if (!item?.id || at===undefined) return
  const target=plan(middle.value,item.id,at)
  if (middle.value[at]===item.id && item.placed) return
  return {...target,last:target.chain[target.chain.length-1]}
})
const landing = computed(()=>insertion.value?.reason ? undefined : insertion.value)
const lastEdge = computed(()=>landing.value?.right===9 ? landing.value.last : middle.value[middle.value.length-1] ?? 1)
const pending = computed(()=>{
  const edge=lastEdge.value
  if (edge===5 && (landing.value?.order.length ?? middle.value.length)===1) {
    return {edge,id:6,hint:'接论证、例证或反方'}
  }
  if ((edge===1 && !hasFrame.value) || !nextStep[edge]) return
  return {edge,id:nextStep[edge],hint:edge===2 ? '接让步或反驳' : '接'+shortLabels[nextStep[edge]]}
})
const canvasRows = computed(()=>{
  const ids=[1,...middle.value,9]
  return ids.map((id,pos)=>{
    const previous=ids[pos-1]
    const before=previous ? exit(previous) : shape(1).top
    const drop=landing.value?.right===id ? landing.value : undefined
    const after=drop ? exit(drop.last) : before
    const issue=previous && id!==9 ? connectionTip(previous,id) : ''
    return {id, before, after, issue, drop}
  })
})
const movingGroup = computed(()=>moving.value && 'chain' in moving.value ? moving.value.chain ?? [] : [])
const chainText = (ids:number[])=>ids.map(n=>shortLabels[n]).join(' · ')
const status = computed(()=>{
  if (insertion.value) return insertion.value.reason || '松开插入「'+chainText(insertion.value.chain)+'」'
  return rejection.value || controls.value
})
watch(moving,item=>{if (item) rejection.value=''})
select(used.value[0] || 1)
</script>

<template>
  <section class="essay-studio" :class="{ dragging: moving }" @click.capture="suppress">
    <aside v-if="offerImport" class="legacy-import">
      <span>发现旧版作文草稿，导入后保留原稿。</span>
      <button type="button" class="primary" @click="importLegacy">导入到{{ level === 'CET-4' ? '四级' : '六级' }}</button>
      <button type="button" @click="offerImport=false">暂不导入</button>
    </aside>
    <header class="studio-head">
      <label class="topic-pick"><RhineIcon name="blocks" /><select v-model.number="index" aria-label="练习题目">
        <option v-for="(eg,i) in examples" :key="eg.name" :value="i">{{ eg.name }}</option>
      </select></label>
      <details class="prompt"><summary>英文题干</summary><textarea aria-label="英文题干" rows="3" maxlength="4000" v-model="draft.prompt" @focus="record" /></details>
      <div class="studio-actions">
        <button :disabled="!history.length" @click="restoreAction()" title="撤销" aria-label="撤销"><svg viewBox="0 0 24 24"><path d="m9 5-6 6 6 6M3 11h11a6 6 0 0 1 6 6v2"/></svg></button>
        <button :disabled="!future.length" @click="restoreAction(true)" title="重做" aria-label="重做"><svg viewBox="0 0 24 24"><path d="m15 5 6 6-6 6m6-6H10a6 6 0 0 0-6 6v2"/></svg></button>
        <button :disabled="!used.length" @click="clearDesk">清空画布</button>
        <button class="sample" @click="sample">拼出范文</button>
        <button class="run" :disabled="busy" :aria-description="controls" :title="ready?'带入实战评审':controls" @click="run">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4c5-5 9 4 15-1v11c-6 5-10-4-15 1" fill="currentColor"/></svg>运行
        </button>
      </div>
    </header>
    <div class="studio-grid" @keydown.esc="!moving && (mobileTools=false)">
      <section ref="desk" class="desk" :class="{compact}" aria-label="作文画布">
        <div class="desk-actions">
          <h2>作文画布</h2>
          <span>{{ used.length }} 块</span>
          <button class="mobile-palette" @click="openPanel('blocks')">选积木</button>
          <button v-if="used.length" @click="compact=!compact">{{ compact?'展开':'纵览' }}</button>
          <button @click="preview">看全文</button>
        </div>
        <div class="stack" data-canvas :class="{accepting:moving?.id,arriving:over?.piece&&moving?.id&&!insertion?.reason,refused:insertion?.reason}">
          <div class="assembly ink-0" :class="{enclosed:hasFrame,receiving:over?.piece===1}">
            <BlockOutline :key="String(hasFrame)" frame v-bind="shape(1)" />
            <template v-for="{ id, before, after, drop, issue } in canvasRows" :key="id">
              <div v-if="insertion?.reason && insertion.right===id" class="mismatch" :data-align="before" aria-hidden="true">
                <span>{{ insertion.reason }}</span>
              </div>
              <div v-if="drop" class="landing-zone" :data-at="drop.index" aria-hidden="true">
                <BlockOutline :top="entry(drop.chain[0])" :bottom="exit(drop.last)" />
                <span>{{ chainText([drop.left,...drop.chain]) }}</span>
              </div>
              <div v-if="id===9 && pending" class="build-next">
                <BlockOutline :top="after" :bottom="entry(9)" />
                <button @click="focusBlock(pending.id)">＋ {{ pending.hint }}</button>
              </div>
              <div v-if="issue" class="broken-link">
                <BlockOutline :top="after" :bottom="entry(id)" />
                {{ issue }}
              </div>
              <div v-if="!hasFrame && (id===1||id===9)" class="socket" :class="{cap:id===1,tail:id===9,armed:moving?.id===1}">
                <button @click="browse(0)">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12M12 6v12"/></svg>
                  {{id===1?'开头 · 提出主题':'结尾 · 回扣主题'}}
                </button>
              </div>
              <div v-else :data-block="id" class="brick"
                :class="['ink-'+family(id),{selected:selected===id,cap:id===1,tail:id===9,lifted:movingGroup.includes(id)&&id!==1,match:over?.piece===1&&family(id)===0,questionable:issue}]"
                @pointerdown="grab($event,id)">
                <BlockOutline v-if="family(id)" v-bind="shape(id)" />
                <div :key="snapped===id||snapped===1&&id===9?snapKey:0" class="brick-face" :class="{snap:snapped===id||snapped===1&&id===9}" @click.self="focusBlock(id)">
                  <div class="brick-menu">
                    <button type="button" class="handle" :aria-label="'选择'+label(id)+'积木'" :title="family(id)?(chainFor(middle,id).length>1?'拖动整组换位':'拖动换位')+'，或按 Alt + ↑ / ↓ 移动':'选择首尾组合'"
                      :aria-keyshortcuts="family(id)?'Alt+ArrowUp Alt+ArrowDown':undefined" @keydown.alt.up.prevent="moveBlock(id,-1)" @keydown.alt.down.prevent="moveBlock(id,1)"
                      @click="focusBlock(id)"><i v-if="family(id)" class="grip-dots" aria-hidden="true"></i>{{ shortLabels[id] }}</button>
                    <button class="remove" :aria-label="family(id)===0?'移除首尾组合':'移除'+label(id)" :title="family(id)===0?'移除首尾组合':'移除'+label(id)" @click="removeBlock(id)">×</button>
                  </div>
                  <div class="phrase" lang="en" @click.self="focusBlock(id)">
                    <template v-for="(part,j) in canvasParts(id)" :key="j">
                      <span v-if="part.key" class="slot-group" @click.self="focusBlock(id)">
                        <button class="slot" :data-shape="slotShape(part.key)" :title="slots[part.key].form" :data-slot="part.key" :data-owner="id"
                          :class="{issue:verdict&&!verdict.passed&&valueToCheck===draft.values[part.key]&&slot===part.key,filled:part.text,here:panel==='fill'&&slot===part.key&&selected===id,landing:over?.key===part.key&&over.piece===id,valid:moving?.choice?.slots.includes(part.key)}"
                          :aria-label="slots[part.key].label+' '+part.text" @click="pick(id,part.key)">{{ part.text || slots[part.key].label }}</button>{{ part.mark }}
                      </span>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </div>
                </div>
              </div>
              <div v-if="id===1&&!hasFrame&&!middle.length&&!landing" class="assembly-guide">
                <RhineIcon name="blocks" />
                <h3>先亮出你的论点</h3>
                <button class="choose-frame" @click="browse(1)">选论点</button>
              </div>
            </template>
          </div>
          <p v-for="tip in tips" class="advice" :key="tip">{{ tip }}</p>
        </div>
        <div class="paper-end">
          <span role="status" :class="{rejected:rejection||insertion?.reason}">{{ status }}</span>
          <button v-if="faults.length && repair.join()!==middle.join()" @click="fixOrder">整理顺序</button>
          <span>{{ count }} 词</span>
          <button v-if="used.length" @click="reset" :disabled="!named.some(k=>!!draft.values[k])">清空语料</button>
        </div>
      </section>
      <button v-if="mobileTools" class="scrim" aria-label="返回全文" @click="mobileTools=false"></button>
      <aside class="library" :class="{sheet:mobileTools}" aria-label="作文工具">
        <div class="tool-head">
          <nav class="switcher" aria-label="切换作文工具">
            <button data-panel="blocks" :aria-pressed="panel==='blocks'" @click="openPanel('blocks')"><RhineIcon name="blocks" />积木库</button>
            <button data-panel="fill" :aria-pressed="panel==='fill'" @click="openPanel('fill')"><RhineIcon name="library" />语料库</button>
            <button data-panel="paper" :aria-pressed="panel==='paper'" @click="preview"><RhineIcon :name="ready?'checked':'page'" />成文预览</button>
          </nav>
          <button class="close-tools" @click="mobileTools=false">收起</button>
        </div>
        <p class="notice" v-if="notice || !saved || (mobileTools && rejection)" role="status">{{ saved ? rejection || notice : '浏览器存储不可用，请及时复制正文。' }}</p>
        <div ref="palette" v-show="panel==='blocks'" class="palette" :class="{sheet:mobileTools && panel==='blocks', expanded}">
          <nav class="categories" aria-label="积木分类">
            <button v-for="(group,i) in groupsOfBlocks" :key="i" :class="'ink-'+i" :aria-pressed="category===i" @click="browse(i)"><i/>{{group.title}}</button>
          </nav>
          <header>
            <button class="preview-toggle" :aria-expanded="expanded" @click="expanded=!expanded">{{ expanded ? '收起句型' : '展开句型' }}</button>
          </header>
          <WritingMethod v-if="panel==='blocks'" :topic="draft.prompt" :text="methodText" />
          <label v-if="category===0 && hasFrame" class="ending-picker">
            单独调整结尾
            <select aria-label="选择结尾句型" :value="draft.variants[9]" @change="changeEnding">
              <option v-for="(v,j) in pieceById(9).variants" :value="j" :key="j">{{v.label}}</option>
            </select>
          </label>
          <div v-for="section in choices" :key="section.id" :data-family-id="section.id" class="pieces">
            <h3 v-if="category">{{ label(section.id) }}<small v-if="section.problem">{{ section.problem }}</small></h3>
            <button v-for="(v,j) in section.variants" :key="j" class="source-piece" :class="['ink-'+category,{paired:!!v.end,unavailable:!!section.problem}]"
              :data-piece="section.id" :data-variant="j" :aria-pressed="placed(section.id,j)"
              :title="section.problem || paletteText(v.text)+(v.end?'\n'+paletteText(v.end):'')"
              @pointerdown="beginChoice($event,section.id,j)" @click="variant(section.id,j)">
              <BlockOutline :frame="!!v.end" v-bind="shape(section.id)" />
              <span class="source-title"><b>{{ v.label }}</b><em v-if="placed(section.id,j)">已选</em><em v-else-if="section.problem">待衔接</em><svg v-else viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg></span>
              <span class="line-preview" lang="en">{{ paletteText(v.text) }}</span>
              <span v-if="v.end" class="c-gap" aria-hidden="true"></span>
              <span v-if="v.end" class="line-preview" lang="en">{{ paletteText(v.end) }}</span>
            </button>
          </div>
        </div>
        <div ref="library" v-if="panel!=='blocks'" class="library-content">
          <template v-if="panel==='fill' && form">
            <div class="slot-head">
              <div>
                <h2>{{ form.label }}</h2>
                <span>{{ form.form }}</span>
                <label v-if="slot==='topic'">
                  <input type="checkbox" :checked="draft.plural" @change="record();draft.plural=!draft.plural">
                  主题为复数
                </label>
              </div>
              <p><TeachingExplanation category="写作" phase="before" :show-method="false" :material="draft.prompt" :text="form.hint" :question="'想一想，「'+form.label+'」在这里要接什么成分？'" /></p>
            </div>
            <form class="manual" aria-label="填写当前语料" @submit.prevent="fill(valueToCheck)">
              <div class="manual-field">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 16 12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1 1-5ZM14 6l4 4M4 16l4 4" /></svg>
                <textarea aria-label="自填语料" v-model="custom" maxlength="500" placeholder="输入你的英文表达" autocomplete="off" lang="en"
                  rows="1" enterkeyhint="done" @keydown.enter="if (!$event.isComposing) { $event.preventDefault(); if (valueToCheck) fill(valueToCheck) }" />
                <button v-if="draft.values[slot]" type="button" class="clear-slot" @click="fill('')" aria-label="清除该空" title="清除该空">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
                </button>
              </div>
              <button class="fill-button" :disabled="!valueToCheck" type="submit">填入</button>
            </form>
            <div class="verify-bar">
              <button type="button" class="verify" :disabled="testing || !valueToCheck || !mode" @click="checkTransition">
                <RhineIcon name="checked" />{{ testing?'检测中…':'检测衔接' }}
              </button>
              <span>{{ mode==='model'?'AI 复核 · 通过后入库':mode==='local'?'本机语法检测 · 通过后入库':'检测服务未连接' }}</span>
            </div>
            <div v-if="failure || verdict" class="feedback" role="status" :class="{passed:verdict?.passed}">
              <strong>{{ failure || (verdict?.passed?'已通过 · 已收入我的语料':verdict?.category+' · 未入库') }}</strong>
              <p v-if="verdict">{{ verdict.advice }}</p>
              <button v-if="verdict?.suggestion" class="suggest-fix" @click="custom=verdict?.suggestion || custom">试用建议 · {{ verdict.suggestion }}</button>
            </div>
            <WritingMethod :topic="draft.prompt" :slot="slot" :role="form.label" :values="draft.values"
              :text="valueToCheck || draft.values[slot]" :checked="!!verdict" />
            <div class="bank-tools">
              <div class="bank-switch" role="group" aria-label="语料来源">
                <button :aria-pressed="!mineOnly" @click="mineOnly=false;query=''">推荐语料</button>
                <button :aria-pressed="mineOnly" @click="mineOnly=true;query=''">我的语料 <span>{{ personal.length }}</span></button>
                <small role="status">{{ options.length }} 条</small>
              </div>
              <div class="filter">
                <select v-if="!mineOnly" aria-label="语料分组" v-model="group">
                  <option value="">适合此空</option>
                  <option v-for="g in groups" :key="g">{{ g }}</option>
                </select>
                <label class="search-field">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6.6"/><path d="m15 15 6 6"/></svg>
                  <input type="search" v-model="query" aria-label="搜索语料" :placeholder="mineOnly?'搜索我的英文表达':'搜索中英文'">
                </label>
              </div>
            </div>
            <div class="choices" :key="slot+group+mineOnly">
              <div class="choice-row" v-for="item in options" :key="item.en">
                <button class="choice" :aria-pressed="item.en===draft.values[slot]"
                  @pointerdown="startChoice($event,item)" @click="applyChoice(item)">
                  <span class="grip" aria-hidden="true"><i class="grip-dots"></i></span>
                  <span class="choice-text">
                    <strong lang="en">{{ item.en }}</strong>
                    <small>
                      <span>{{ item.zh }}</span>
                      <em v-if="item.en===currentSample">本题示例</em>
                      <em v-else-if="!item.slots.includes(slot)">{{ slots[item.slots[0]].label }}</em>
                    </small>
                  </span>
                  <svg class="choice-action" viewBox="0 0 24 24" aria-hidden="true">
                    <path v-if="item.en===draft.values[slot]" d="m4 12 5 5 11-11" />
                    <path v-else d="M5 12h14M12 5v14" />
                  </svg>
                </button>
                <button v-if="mineOnly" class="discard" :aria-label="'从我的语料移除 '+item.en" title="从我的语料移除" @click="discard(item.en)">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M9 6V3h6v3m-9 0 1 15h10l1-15m-8 4v7m4-7v7"/></svg>
                </button>
              </div>
              <div v-if="!options.length" class="bank-empty">
                <p>{{ mineOnly&&!query?'暂无个人语料。':'没有找到匹配的语料。' }}</p>
                <button v-if="query || (!mineOnly && group)" @click="query=''; group=''">清除筛选</button>
              </div>
            </div>
          </template>
          <template v-else-if="panel==='paper'">
            <div class="paper-title"><strong>{{ count }} 词</strong><span>{{ level }} · {{ draft.paragraphs.filter(a=>a.length).length }} 段</span></div>
            <WritingMethod :topic="draft.prompt" :text="methodText" :checked="ready" />
            <article class="manuscript" lang="en">
              <p v-if="!used.length">暂无正文。</p>
              <p v-for="(row,i) in draft.paragraphs.filter(row=>row.length)" :key="i">
                <template v-for="id in row" :key="id">
                  <template v-for="(token,k) in tokens(draft,id)" :key="k">
                    <button v-if="token.key&&!token.text" @click="pick(id,token.key);reveal(id)">{{ slots[token.key].label }}</button>
                    <template v-else>{{ token.text }}</template>
                  </template>{{ ' ' }}
                </template>
              </p>
            </article>
            <p class="check-text">{{ controls }}</p>
            <div class="export">
              <button :disabled="!ready" @click="copy">复制</button>
              <button :disabled="!ready||busy" @click="requestScore(false)">带入评审</button>
              <button class="run" :disabled="!ready||busy" @click="run">运行</button>
            </div>
            <p class="piece-tip">{{ level }} · {{ mode==='model' ? modelName : mode==='local' ? '本机语法检测' : '正在读取模型' }}</p>
          </template>
          <div v-else class="blank"><RhineIcon name="blocks" /><p>尚未选择空位。</p></div>
        </div>
        <div v-if="panel==='fill' && form" class="fill-next">
          <span>已填 {{ named.length - open.length }} / {{ named.length }} 项</span>
          <button class="next primary" @click="advance">
            {{ open.length?'下一空':missing?'继续拼搭':'查看全文' }}
          </button>
        </div>
      </aside>
    </div>

    <Teleport to="body">
      <div v-if="moving" class="moving-brick" :class="[moving.id?'ink-'+family(moving.id):'flying-word',{docked:over&&moving.id,blocked:insertion?.reason}]" :data-shape="moving.choice && slotShape(over?.key || moving.choice.slots[0])"
        :style="{left:point.x+'px',top:point.y+'px'}">
        <template v-if="moving.id===1">
          <BlockOutline frame v-bind="shape(1)" />
          <span>{{ frames[moving.variant].title }}</span>
          <span class="c-gap"></span>
          <span>结尾</span>
        </template>
        <template v-else-if="moving.id">
          <BlockOutline :top="entry(moving.id)" :bottom="exit(movingGroup[movingGroup.length-1] ?? moving.id)" />
          <img :src="icon(moving.id)" alt="">{{ movingGroup.length>1 ? chainText(movingGroup) : pieceById(moving.id).variants[moving.variant].label }}
        </template>
        <template v-else>{{ moving.choice?.en }}</template>
      </div>
    </Teleport>
  </section>
</template>

<style scoped src="./studio.css"></style>
<style scoped>
.legacy-import {
  display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
  padding: 12px 16px; margin-bottom: 14px; border-radius: 10px; background: var(--wash);
}
.legacy-import span { flex: 1 1 280px; }
</style>
