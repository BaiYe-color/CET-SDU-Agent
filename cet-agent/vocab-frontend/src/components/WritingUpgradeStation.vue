<script setup lang="ts">
import WritingMethod from '@/components/WritingMethod.vue'
import { trackLearning } from '@/utils/learningTrail'
import TeachingExplanation from '@/components/TeachingExplanation.vue'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import type { WritingLevel } from '@/content/writingRewrites'
import { goals, localUpgrade, parseUpgrade, type Goal, type Upgrade } from '@/utils/writingUpgrade'

const props = defineProps<{
  level: WritingLevel
  model: string
  mode: 'local' | 'model' | null
  modelName: string
}>()

const storageKey = (level: WritingLevel) => 'cet-writing-upgrade-draft-' + level
const saveFailed = ref(false)
function restore(level: WritingLevel): { text: string; goal: Goal } {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey(level)) || 'null')
    if (typeof data?.text === 'string' && Object.prototype.hasOwnProperty.call(goals, data.goal)) {
      return { text: data.text, goal: data.goal }
    }
  } catch {
    saveFailed.value = true
  }
  return { text: '', goal: 'natural' }
}

const drafts = reactive({ 'CET-4': restore('CET-4'), 'CET-6': restore('CET-6') })
const draft = computed(() => drafts[props.level])
const length = computed(() => [...draft.value.text].length)
const busy = ref(false)
const feedback = ref('')
const result = ref<Upgrade | null>(null)
watch(result, value => {
  // The local-only editor must not make even a metadata request.
  if (value?.upgraded && props.mode === 'model') {
    trackLearning('upgrade', 'complete', props.level, { skill: 'language', assisted: true })
  }
})
const copyState = ref('')
const output = ref<HTMLElement>()
const online = computed(() => props.mode === 'model')
const source = computed(() => online.value && result.value?.mode !== 'local' ? props.modelName || props.model || 'AI' : '本地润色')
let pending: AbortController | undefined
let revision = 0

for (const level of ['CET-4', 'CET-6'] as const) {
  watch(drafts[level], value => {
    try {
      localStorage.setItem(storageKey(level), JSON.stringify(value))
      saveFailed.value = false
    } catch {
      saveFailed.value = true
    }
  }, { flush: 'sync' })
}

function reset() {
  revision++
  pending?.abort()
  pending = undefined
  busy.value = false
  result.value = null
  feedback.value = copyState.value = ''
}

watch(() => [props.level, props.model, props.mode, draft.value.text, draft.value.goal], reset, { flush: 'sync' })
onBeforeUnmount(reset)

async function upgrade() {
  const text = draft.value.text.trim()
  if (!text || length.value > 600 || busy.value) return
  reset()
  const { level, model } = props
  const goal = draft.value.goal
  if (!online.value) {
    result.value = localUpgrade(text, level, goal)
    return
  }
  busy.value = true
  const controller = new AbortController()
  pending = controller
  const timer = window.setTimeout(() => controller.abort(), 40000)
  try {
    const response = await fetch('/api/writing/upgrade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, level, model, goal }),
      signal: controller.signal,
    })
    if (!response.ok) {
      if (pending !== controller) return
      if (response.status === 422) feedback.value = '未找到能保留原意的改写。请补充上下文或换一个升级目标。'
      else if (response.status === 504) feedback.value = '升级超时，原文已保留，请重试。'
      else if (response.status === 503) {
        result.value = localUpgrade(text, level, goal)
        feedback.value = result.value.upgraded ? '' : 'AI 暂不可用。' + result.value.explanation
      } else feedback.value = '暂时无法获得可靠的改写。原文已保留，请稍后重试。'
      return
    }
    const value = parseUpgrade(await response.json(), text)
    if (controller === pending && !controller.signal.aborted) result.value = value
  } catch {
    if (pending === controller) feedback.value = '暂时无法完成升级。原文已保留，请稍后重试。'
  } finally {
    window.clearTimeout(timer)
    if (pending === controller) {
      if (controller.signal.aborted) feedback.value = '升级超时，原文已保留，请重试。'
      busy.value = false
      pending = undefined
    }
  }
}

async function copy() {
  const current = revision
  const text = result.value?.upgraded
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    if (current === revision) copyState.value = '已复制'
  } catch {
    if (current !== revision) return
    if (output.value) window.getSelection()?.selectAllChildren(output.value)
    copyState.value = '请手动复制英文'
  }
}
</script>

<template>
  <section class="station" aria-labelledby="upgrade-title">
    <header class="row">
      <h1 id="upgrade-title">语料升级站</h1>
      <span class="source">{{ source }}</span>
    </header>
    <div class="editor">
      <div class="row">
        <label for="upgrade-original">我的原文</label>
        <span id="upgrade-count" class="count" :class="{ warning: length > 600 }">
          {{ length > 600 ? '已超出 ' + (length - 600) + ' 字符' : length + ' / 600' }}
        </span>
      </div>
      <textarea
        id="upgrade-original" v-model="draft.text" rows="5" aria-describedby="upgrade-count"
        :aria-invalid="length > 600"
        :placeholder="online ? '中文或英文语料' : '英文语料'"
      ></textarea>
      <WritingMethod v-if="!result?.upgraded && length <= 600" :text="draft.text" :upgrade="result" :checked="!!result" />
      <div class="row toolbar">
        <div class="goals" role="group" aria-label="升级目标">
          <button v-for="(label, key) in goals" :key="key" type="button"
            :aria-pressed="draft.goal === key" @click="draft.goal = key">{{ label }}</button>
        </div>
        <button type="button" class="submit" :disabled="busy || !draft.text.trim() || length > 600" @click="upgrade">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L21 7l-4-4L4 16v4Zm10-14 4 4M12 20h8"/></svg>
          {{ busy ? '升级中…' : '升级语料' }}
        </button>
      </div>
      <p v-if="saveFailed" role="status">浏览器无法保存草稿，离开前请复制原文。</p>
    </div>
    <div aria-live="polite" :aria-busy="busy">
      <p v-if="feedback" class="notice warning">{{ feedback }}</p>
      <p v-else-if="result && !result.upgraded" class="notice">{{ result.explanation }}</p>
      <article v-else-if="result" class="answer">
        <div class="row">
          <h2>升级后的英文 <small v-if="result.mode === 'local' && online">AI 暂不可用，已使用本地规则</small></h2>
          <button class="copy" type="button" @click="copy">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V3H3v12h2"/></svg>
            {{ copyState || '复制英文' }}
          </button>
        </div>
        <p ref="output" lang="en" class="english">{{ result.upgraded }}</p>
        <p class="explanation"><TeachingExplanation category="写作" :show-method="false" :material="draft.text" :text="result.explanation" question="改写前后，哪一个表达更准确？" /></p>
        <ul v-if="result.changes.length">
          <li v-for="(item, index) in result.changes" :key="index">
            <div class="diff"><span>{{ item.before }}</span><span class="revised-label">改为</span><strong>{{ item.after }}</strong></div>
            <p v-if="item.reason !== result.explanation">{{ item.reason }}</p>
          </li>
        </ul>
        <WritingMethod :text="draft.text" :upgrade="result" checked />
      </article>
    </div>
  </section>
</template>

<style scoped>
.station { width: 100%; max-width: 880px; margin: 0 auto 28px; color: var(--cet-text); overflow-wrap: anywhere; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
header { margin-bottom: 16px; }
h1, h2, p { margin: 0; }
h1, h2, label { color: var(--cet-ink); }
h1 { font-size: 26px; line-height: 1.35; }
h2, label { font-size: 18px; font-weight: 650; }
.source, .count, small { font-size: 15px; font-weight: 400; color: var(--cet-muted); }
.count { font-variant-numeric: tabular-nums; }
.editor, .answer { padding: 20px; border-radius: 12px; border: 1px solid var(--cet-card-border); background: var(--cet-card-bg); }
textarea { display: block; box-sizing: border-box; width: 100%; min-height: 130px; resize: vertical; margin: 12px 0 16px; padding: 13px 15px; font: inherit; font-size: 18px; line-height: 1.7; color: var(--cet-input-text); background: var(--cet-input-bg); border: 1px solid var(--cet-input-border); border-radius: 8px; }
textarea::placeholder { color: var(--cet-muted); }
button { display: inline-flex; justify-content: center; align-items: center; gap: 7px; padding: 8px 14px; min-height: 42px; font: inherit; font-size: 15px; font-weight: 600; border: 0; border-radius: 7px; background: transparent; color: var(--cet-muted); cursor: pointer; }
button:focus-visible, textarea:focus { outline: 2px solid var(--cet-brand); outline-offset: 2px; }
button:hover:not(:disabled) { color: var(--cet-ink); background: var(--cet-brand-tint); }
.goals { display: flex; padding: 3px; border-radius: 9px; background: var(--cet-surface-2); }
.goals [aria-pressed="true"] { background: var(--cet-card-bg); color: var(--cet-brand-deep); }
.submit { min-height: 42px; min-width: 130px; background: var(--cet-brand); color: var(--cet-brand-fg); }
.submit:hover:not(:disabled) { background: var(--cet-brand); color: var(--cet-brand-fg); filter: brightness(1.08); }
button:disabled { opacity: .55; cursor: not-allowed; }
svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
p, li { font-size: 15px; line-height: 1.75; }
.notice, .answer, .editor p { margin-top: 16px; }
.notice { padding: 12px 16px; background: var(--cet-surface-2); border-radius: 8px; }
.warning { color: var(--cet-verdict-bad-fg); }
.copy { color: var(--cet-brand-deep); padding: 6px 10px; }
.english { margin: 12px 0; padding: 12px 16px; background: var(--cet-brand-tint); border-left: 3px solid var(--cet-brand); color: var(--cet-ink); font-size: 18px; line-height: 1.75; white-space: pre-wrap; user-select: text; }
.explanation { white-space: pre-line; }
ul { margin: 14px 0 0; padding: 0; list-style: none; }
li { padding: 12px 0; border-top: 1px solid var(--cet-card-border); }
.revised-label { font-size:14px; color:var(--rl-ok); background:var(--rl-hover); padding:1px 8px; border-radius:6px; }
.diff { display: flex; align-items: baseline; gap: 2px 10px; flex-wrap: wrap; font-size: 16px; color: var(--cet-muted); }
.diff strong { color: var(--cet-brand-deep); }
@media (max-width: 560px) {
  .editor, .answer { padding: 14px; }
  h1 { font-size: 22px; }
  .toolbar { align-items: stretch; flex-direction: column; }
  .goals button { flex: 1; min-height: 40px; padding: 6px 2px; }
  .submit { min-height: 44px; }
  .english { font-size: 17px; padding: 10px 12px; }
}
</style>
