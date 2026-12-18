<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { globalStyle, methodFor, setTeaching, teaching } from '@/composables/teaching'

const props = withDefaults(defineProps<{
  text?: string | null
  question: string
  preview?: boolean
  category?: string
  phase?: 'before' | 'after'
  material?: string
  showMethod?: boolean
}>(), { phase: 'after', showMethod: true })
const expanded = ref(false)
const showChecks = ref(false)
const parts = computed(() => (props.text || '').split(/(?<=[。！？；])|(?<=[.!?])\s+/).map(s=>s.trim()).filter(Boolean))
const method = computed(() => methodFor(props.category || '综合'))
const mode = computed(() => globalStyle.value?.id)
const styles = computed(() => teaching.methods.filter(s => !teaching.activeByCategory || s.category === '综合'))
const guidance = computed(() => {
  const m = method.value
  if (!m || !props.showMethod || props.preview) return ''
  if (!m.profile) return m.id.startsWith('style-') ? '' : m.steps[0]
  if (m.category === '综合' && m.id.startsWith('style-')) return ''
  const prompt = m.profile[props.phase]
  if (!prompt || props.text?.includes(prompt)) return ''
  const material = props.material?.trim()
  return material && material.length <= 72 && !prompt.includes(material) ? '「' + material + '」' + prompt : prompt
})
const further = computed(() => {
  const m = method.value
  return !m?.profile && !m?.id.startsWith('style-') ? m?.steps.slice(1) : undefined
})
function switchMode(event: Event) {
  const select = event.target as HTMLSelectElement
  const next = select.value || null
  select.value = mode.value || ''
  if (next !== mode.value) void setTeaching(next,teaching.activeByCategory ? '综合' : undefined)
}
watch([mode,()=>method.value?.id,()=>props.text,()=>props.question,()=>props.material],()=>{
  expanded.value = showChecks.value = false
})
</script>

<template>
  <template v-if="!method || (!guidance && (!mode || !text))">{{text}}</template>
  <span v-else class="method-inline" @click.stop>
    <label v-if="!preview && styles.length && globalStyle && showMethod" class="method-picker">
      <strong>{{globalStyle.title}}</strong>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
      <select aria-label="切换全局讲解方式" :value="mode" :disabled="teaching.busy" @change="switchMode">
        <option value="">默认讲解</option>
        <option v-for="item in styles" :key="item.id" :value="item.id">{{item.title}}</option>
      </select>
    </label>
    <span v-if="teaching.failed" role="alert">切换失败，请重试。</span>
    <span v-if="guidance" class="method-cue">{{guidance}}</span>
    <template v-if="further?.length && guidance">
      <button type="button" :aria-expanded="showChecks" @click="showChecks=!showChecks">{{showChecks?'收起要点':'判断要点'}}</button>
      <template v-if="showChecks"><span v-for="check in further" :key="check">{{check}}</span></template>
      <button v-if="text" type="button" :aria-expanded="expanded" @click="expanded=!expanded">{{expanded?'收起讲解':'查看讲解'}}</button>
      <span v-if="expanded">{{text}}</span>
    </template>
    <template v-else-if="mode==='style-socratic' && question && text">
      <span>{{question}}</span>
      <button type="button" :aria-expanded="expanded" @click="expanded=!expanded">{{expanded?'收起':'看讲解'}}</button>
      <span v-if="expanded">{{text}}</span>
    </template>
    <template v-else-if="(mode==='style-exam'||mode==='style-guided') && text">
      <span v-if="mode==='style-guided' && question">{{question}}</span>
      <span>{{expanded?text:parts[0]}}</span>
      <button v-if="parts.length>1" type="button" :aria-expanded="expanded" @click="expanded=!expanded">{{expanded?'收起':mode==='style-guided'?'展开依据':'完整讲解'}}</button>
    </template>
    <span v-else-if="text">{{text}}</span>
  </span>
</template>

<style scoped>
.method-inline { display:block; margin-block:8px; padding:12px 14px; background:var(--cet-surface); color:var(--cet-text); border-left:3px solid var(--cet-brand); text-align:left; font:500 15px/1.65 var(--rl-sans,var(--cet-font)); overflow-wrap:anywhere; }
.method-picker { display:inline-flex; align-items:center; gap:5px; position:relative; max-width:100%; color:var(--cet-brand-deep); cursor:pointer; }
.method-picker select { position:absolute; inset:0; width:100%; height:100%; padding:0; opacity:0; cursor:pointer; }
.method-picker:focus-within { outline:2px solid var(--cet-brand); outline-offset:3px; }
.method-inline strong { color:var(--cet-brand-deep); font-weight:600; font-size:13px; text-overflow:ellipsis; overflow:hidden; white-space:nowrap; }
.method-inline span { display:block; margin-top:3px; }
.method-inline button { color:var(--rl-ink,var(--cet-brand-deep)); background:var(--rl-panel,var(--cet-surface)); padding:7px 12px; border:1px solid var(--rl-strong-line,var(--cet-line)); border-radius:2px; font:600 14px var(--rl-sans,var(--cet-font)); cursor:pointer; margin:8px 6px 0 0; }
.method-inline button:hover { border-color:var(--rl-link,var(--cet-brand)); }
.method-inline .method-cue { font-weight:600; }
</style>
