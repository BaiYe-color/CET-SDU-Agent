<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { answerAssessment, getLatestAssessment, startAssessment, updateAssessmentMemory, type AssessmentBook, type VocabularyAssessment, type VocabularyMemory } from '@/api/vocabAssessment'

const props = defineProps<{ book: AssessmentBook }>()
const emit = defineEmits<{ updated: [] }>()
const assessment = ref<VocabularyAssessment | null>(null)
const memory = ref<VocabularyMemory | null>(null)
const open = ref(false)
const busy = ref(false)
const error = ref('')
let revision = 0
let requestId = ''
const result = computed(() => assessment.value?.result)
const question = computed(() => assessment.value?.question)
const report = computed(() => result.value ?? (open.value ? null : memory.value?.latest_estimate))
const extendId = computed(() => assessment.value?.status === 'completed' && result.value?.can_extend
  ? assessment.value.id : undefined)
const retestLabel = computed(() => extendId.value ? '补测一组' : '再测一次')
const number = (value: number) => value.toLocaleString('zh-CN')
const estimate = computed(() => {
  if (!report.value) return null
  const { status, value, lower, upper } = report.value.estimate
  const size = report.value.domain.size
  if (status === 'insufficient' || value === null || !Number.isFinite(value) || value <= 0
    || value > size || (!status && !(lower > 0))) return null
  const validRange = Number.isFinite(lower) && Number.isFinite(upper)
    && lower >= 0 && lower <= value && value <= upper && upper <= size
  return {
    value: number(value),
    interval: validRange ? `参考范围 ${number(lower)} — ${number(upper)} 词` : '',
  }
})
const scores = computed(() => {
  const rows: { label: string; correct: number; total: number }[] = []
  const add = (label: string, correct?: number, total?: number) => {
    if (correct === undefined || total === undefined || !Number.isInteger(correct)
      || !Number.isInteger(total) || total <= 0 || correct < 0 || correct > total) return
    rows.push({ label, correct, total })
  }
  const data = report.value
  if (data) {
    add('答对', data.correct, data.sample_size)
    add('复核通过', data.confirmation_correct ?? data.confirmed_words?.length, data.confirmation_count)
  }
  return rows
})
const recent = computed(() => {
  if (open.value || !report.value) return ''
  if (estimate.value) return [`约 ${estimate.value.value} 词`, estimate.value.interval].filter(Boolean).join(' · ')
  return scores.value.map(s => `${s.label} ${s.correct} / ${s.total}`).join(' · ') || '暂无法估算'
})
const progress = computed(() => {
  const p = assessment.value?.progress
  if (!p || !question.value) return ''
  if (p.phase === 'confirmation') return `复核 ${p.answered - p.sample_answered + 1} / ${p.total - p.sample_size}`
  return `词义辨认 ${p.sample_answered + 1} / ${p.sample_size}`
})

watch(() => props.book, async () => {
  const version = ++revision
  open.value = false; assessment.value = null; memory.value = null; error.value = ''; requestId = ''; busy.value = true
  try {
    const data = await getLatestAssessment(props.book)
    if (version !== revision) return
    assessment.value = data.assessment; memory.value = data.memory
  } catch (e) { if (version === revision) error.value = (e as Error).message }
  finally { if (version === revision) busy.value = false }
}, { immediate: true })

async function begin(extend?: string) {
  if (busy.value) return
  open.value = true
  if (question.value) return
  const version = revision
  busy.value = true; error.value = ''
  try {
    requestId ||= crypto.randomUUID()
    const value = extend
      ? await startAssessment(props.book, requestId, extend)
      : await startAssessment(props.book, requestId)
    if (version === revision) { assessment.value = value; requestId = '' }
  } catch (e) { if (version === revision) error.value = (e as Error).message }
  finally { if (version === revision) busy.value = false }
}

async function answer(optionId: string | null) {
  if (busy.value || !assessment.value || !question.value) return
  const version = revision
  busy.value = true; error.value = ''
  try {
    const next = await answerAssessment(assessment.value.id, question.value.id, optionId)
    if (version !== revision) return
    assessment.value = next
    if (next.status === 'completed') {
      emit('updated')
      const latest = await getLatestAssessment(props.book)
      if (version === revision) memory.value = latest.memory
    }
  } catch (e) { if (version === revision) error.value = (e as Error).message }
  finally { if (version === revision) busy.value = false }
}

async function changeMemory(update: { enabled?: boolean; skip_verified?: boolean }) {
  const version = revision
  if (busy.value) return
  busy.value = true; error.value = ''
  try {
    const value = await updateAssessmentMemory(props.book, update)
    if (version === revision) { memory.value = value; emit('updated') }
  } catch (e) { if (version === revision) error.value = (e as Error).message }
  finally { if (version === revision) busy.value = false }
}
</script>

<template>
  <section class="vqa" aria-label="词汇量快测" @keydown.stop>
    <header class="vqa-head">
      <div class="vqa-title">
        <span class="vqa-symbol" aria-hidden="true">Aa</span>
        <div>
          <h2>词汇量快测</h2>
          <p v-if="recent">上次 · {{ recent }}</p>
        </div>
      </div>
      <div v-if="!open && result" class="vqa-head-actions">
        <button class="vqa-quiet" @click="open = true">查看结果</button>
        <button class="vqa-primary" :disabled="busy" @click="begin(extendId)">
          {{ retestLabel }} <span aria-hidden="true">→</span>
        </button>
      </div>
      <button v-else-if="!open" class="vqa-primary" :disabled="busy" @click="begin()">
        {{ busy ? '正在准备' : question ? '继续快测' : '开始快测' }}
        <span aria-hidden="true">→</span>
      </button>
      <button v-else class="vqa-quiet" @click="open = false">收起</button>
    </header>
    <div v-if="error" role="alert" class="vqa-error">
      {{ error }}
      <button v-if="!assessment" :disabled="busy" @click="begin()">重试</button>
    </div>
    <div v-if="open" class="vqa-body">
      <div v-if="question" :key="question.id" class="vqa-question" :aria-busy="busy">
        <div class="vqa-progress-label">{{ progress }}</div>
        <h3>{{ question.prompt }}</h3>
        <div class="vqa-options">
          <button v-for="(option, i) in question.options" :key="option.id" :disabled="busy" @click="answer(option.id)">
            <span>{{ String.fromCharCode(65 + i) }}</span>{{ option.text }}
          </button>
        </div>
        <button v-if="question.allow_unknown" class="vqa-primary vqa-unknown" :disabled="busy" @click="answer(null)">
          这个词还不熟悉，下一题 <span aria-hidden="true">→</span>
        </button>
      </div>
      <div v-else-if="result" class="vqa-result" aria-live="polite">
        <div v-if="estimate" class="vqa-estimate">
          <div class="vqa-value">约 <strong>{{ estimate.value }}</strong> 词</div>
          <p v-if="estimate.interval">{{ estimate.interval }}</p>
        </div>
        <div v-if="scores.length" class="vqa-scores">
          <span v-for="s in scores" :key="s.label">{{ s.label }} <strong>{{ s.correct }}</strong> / {{ s.total }}</span>
        </div>
        <p v-else-if="!estimate">暂无法估算</p>
        <div v-if="result.confirmed_words?.length" class="vqa-word-list" aria-label="本次复核通过的词">
          <span v-for="word in result.confirmed_words" :key="word">{{ word }}</span>
        </div>
        <div class="vqa-result-actions">
          <button class="vqa-primary" @click="open = false">继续背词 <span aria-hidden="true">→</span></button>
          <button class="vqa-quiet" :disabled="busy" @click="begin(extendId)">{{ retestLabel }}</button>
        </div>
      </div>
      <p v-else-if="busy" class="vqa-preparing" role="status">正在抽取词目…</p>
    </div>
    <footer v-if="memory" class="vqa-memory">
      <label>
        <input type="checkbox" :checked="memory.enabled" :disabled="busy" @change="changeMemory({ enabled: ($event.target as HTMLInputElement).checked })">
        同步快测结果
      </label>
      <label>
        <input type="checkbox" :checked="memory.skip_verified" :disabled="busy || !memory.enabled" @change="changeMemory({ skip_verified: ($event.target as HTMLInputElement).checked })">
        自动跳过已验证熟词
      </label>
    </footer>
  </section>
</template>

<style scoped>
.vqa {
  max-width: 900px;
  margin: 18px auto 24px;
  border: 1px solid var(--cet-border);
  border-radius: 2px;
  color: var(--cet-text);
  background: var(--cet-surface);
  font-variant-numeric: tabular-nums;
}
.vqa button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 40px;
  padding: 9px 16px;
  border: 1px solid var(--cet-input-border);
  border-radius: 2px;
  background: transparent;
  color: inherit;
  font: 650 14px/1.45 var(--cet-font);
  cursor: pointer;
}
.vqa button:disabled { opacity: .55; cursor: wait; }
.vqa button:focus-visible, .vqa input:focus-visible { outline: 2px solid var(--cet-brand); outline-offset: 3px; }
.vqa button:hover:enabled { border-color: var(--rl-orange, var(--cet-brand)); }
.vqa-head, .vqa-title, .vqa-estimate, .vqa-scores, .vqa-result-actions, .vqa-memory {
  display: flex;
  align-items: center;
  gap: 16px;
}
.vqa-head { justify-content: space-between; padding: 20px 28px; }
.vqa-title { min-width: 0; }
.vqa-title h2 { margin: 0; font-size: 18px; font-weight: 650; }
.vqa-title p, .vqa-estimate p, .vqa-progress-label, .vqa-preparing {
  margin: 0;
  font-size: 14px;
  line-height: 1.65;
  color: var(--cet-muted);
}
.vqa-title p { margin-top: 4px; }
.vqa-symbol { font: 600 32px/1 var(--cet-serif); color: var(--cet-brand); }
.vqa-head button, .vqa-result-actions button { flex: none; }
.vqa-head-actions { display: flex; flex: none; gap: 10px; }
#app .vqa button.vqa-primary, #app .vqa button.vqa-primary.vqa-unknown {
  background: #27251c !important;
  color: #fff !important;
  font-weight: 700;
}
.vqa-primary > span { font-size: 20px; line-height: 1; }
.vqa-body { padding: 22px 28px 24px; border-top: 1px solid var(--cet-border); }
.vqa-body:empty { display: none; }
.vqa-question h3 { font-size: 23px; line-height: 1.5; margin: 6px 0 18px; overflow-wrap: anywhere; }
.vqa-options { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 10px; }
.vqa-options button {
  justify-content: flex-start;
  min-height: 60px;
  padding: 14px 18px;
  font-size: 15px;
  font-weight: 500;
  text-align: left;
  overflow-wrap: anywhere;
}
.vqa-options button > span { font-size: 13px; color: var(--cet-muted); }
.vqa-unknown { margin-top: 16px; }
.vqa-result { display: grid; gap: 16px; }
.vqa-estimate, .vqa-scores, .vqa-result-actions, .vqa-memory { flex-wrap: wrap; gap: 8px 26px; }
.vqa-estimate, .vqa-scores { align-items: baseline; }
.vqa-value, .vqa-scores span { white-space: nowrap; }
.vqa-value strong, .vqa-scores strong {
  font: 650 26px/1.2 var(--rl-mono, var(--cet-font));
  color: var(--cet-brand);
}
.vqa-value strong { font-size: 36px; }
.vqa-scores { font-size: 16px; }
.vqa-word-list { display: flex; flex-wrap: wrap; gap: 8px; }
.vqa-word-list span {
  padding: 4px 10px;
  border: 1px solid var(--cet-border);
  border-radius: 2px;
  font-size: 15px;
  overflow-wrap: anywhere;
}
.vqa-result-actions { gap: 10px; margin-top: 4px; }
.vqa-memory {
  border-top: 1px solid var(--cet-border);
  padding: 13px 28px;
  font-size: 14px;
  background: var(--cet-surface-2);
}
.vqa-memory label { display: flex; align-items: center; gap: 7px; cursor: pointer; }
.vqa-memory input { margin: 0; accent-color: var(--cet-brand); width: 16px; height: 16px; }
.vqa-error { padding: 0 28px 16px; color: var(--flow-error); font-size: 14px; overflow-wrap: anywhere; }
@media (max-width: 600px) {
  .vqa-head, .vqa-body { padding: 16px; }
  .vqa-head, .vqa-title { gap: 10px; }
  .vqa-head { flex-wrap: wrap; }
  .vqa-head-actions { flex: 0 1 auto; flex-wrap: wrap; }
  .vqa-title h2 { font-size: 16px; }
  .vqa-symbol { display: none; }
  .vqa-head button { padding-inline: 10px; }
  .vqa-options { grid-template-columns: 1fr; }
  .vqa-options button { min-height: 50px; padding: 12px; }
  .vqa-question h3 { font-size: 21px; }
  .vqa-memory { padding: 12px 16px; }
  .vqa-scores { gap: 8px 16px; font-size: 15px; }
  .vqa-scores strong { font-size: 21px; }
  .vqa-result-actions button { padding-inline: 12px; }
}
</style>
