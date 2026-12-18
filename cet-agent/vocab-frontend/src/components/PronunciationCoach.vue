<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  speechApi,
  type CoachMessage,
  type Conversation,
  type Measurement
} from '@/api/pronunciation'
type Step = Measurement['trace'][number]

const props = defineProps<{
  exerciseId: string
  practiceId?: string
  disabled?: boolean
  autoFeedback?: boolean
  instruction?: string
  plan?: Advice
  focusClips?: { start_s: number; end_s: number; location?: string }[]
}>()
type TeachingStatus = 'idle' | 'running' | 'completed' | 'interrupted' | 'failed'
const emit = defineEmits<{
  busy: [value: boolean]
  feedback: []
  seek: [from: number, to: number]
  progress: [state: { trace: Step[]; busy: boolean; status: TeachingStatus; error?: string }]
}>()
type ModelOption = { id: string; name: string }
type Advice = { summary: string; steps: string[]; focus?: string }
type Evidence = { id?: string; start_s: number | null; end_s: number | null; location?: string }
type Turn = CoachMessage & { report?: Advice | string; evidence?: Evidence[] }
type Source = { title: string; url: string }
const models = ref<ModelOption[]>([])
const model = ref('')
const chatId = ref('')
const messages = ref<Turn[]>([])
const question = ref('')
const busy = ref(false)
const trace = ref<Step[]>([])
const notice = ref('')
const error = ref('')
const sources = ref<Source[]>([])
const log = ref<HTMLElement>()
const prompt = '请分析本句最需要改善的一处，给出短语、整句和回听练习。'
const isPlan = (m: Turn) => m.question === prompt || m.question === '请结合本次实测曲线、当前目标和已有记忆，给出具体的下一轮练习。'
const automatic = computed(() => messages.value.filter(isPlan).at(-1))
const conversation = computed(() => messages.value.filter(m => !isPlan(m)))
const excerpts = computed(() => {
  const turn = messages.value.at(-1)
  let evidence: Evidence[] | undefined = !turn || (turn.question !== prompt && isPlan(turn))
    ? props.focusClips : turn.evidence
  if (!evidence && turn && typeof turn.report === 'string') {
    try {
      evidence = JSON.parse(turn.report)?.evidence
    } catch {
      return []
    }
  }
  if (!Array.isArray(evidence)) return []
  const seen = new Set<string>()
  return evidence.flatMap((item) => {
    const start = item?.start_s
    const end = item?.end_s
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(end) ||
      !Number.isFinite(start) || start < 0 || end <= start) return []
    const key = start.toFixed(2) + '–' + end.toFixed(2)
    if (seen.has(key)) return []
    seen.add(key)
    return [{ key, start, end, label: item.location || key + ' 秒' }]
  }).slice(0, 3)
})
const saved = computed<Advice | null>(() => {
  const message = automatic.value
  if (!message || (props.plan && message.question !== prompt)) return null
  try {
    const report =
      typeof message.report === 'string' ? JSON.parse(message.report)?.advice : message.report
    if (typeof report?.summary === 'string' && Array.isArray(report.steps) &&
        (!props.plan || report.steps.length >= props.plan.steps.length)) return report
  } catch {
    return null
  }
  return null
})
const advice = computed(() => saved.value || props.plan)
const offline = computed(() => messages.value.length ? messages.value.at(-1)?.source === 'local' : !!props.plan)
const status = computed<TeachingStatus>(() => {
  if (trace.value.some((step) => step.status === 'failed')) return 'failed'
  if (error.value) return trace.value.length ? 'interrupted' : 'failed'
  if (busy.value) return 'running'
  return messages.value.length ? 'completed' : 'idle'
})
watch(
  [trace, status, busy, error],
  () => {
    emit('progress', { trace: [...trace.value], busy: busy.value, status: status.value, error: error.value || undefined })
  },
  { immediate: true, flush: 'sync' }
)
let catalogRevision = 0
let revision = 0
let controller: AbortController | undefined
async function refreshModels() {
  const run = ++catalogRevision
  model.value = ''
  models.value = []
  try {
    const catalog = await speechApi<{ default: string; models: ModelOption[] }>('/models', {
      cache: 'no-store'
    })
    if (run !== catalogRevision || !Array.isArray(catalog.models)) return
    models.value = catalog.models
    model.value =
      catalog.models.find((item) => item.id === catalog.default)?.id ?? models.value[0]?.id ?? ''
  } catch {
    /* Omit the override and use the configured teaching model. */
  }
}
function refreshTeaching() {
  void refreshModels()
}
function setBusy(value: boolean) {
  busy.value = value
  emit('busy', value)
}
async function restore(run: number) {
  if (!props.practiceId) return
  try {
    const chats = await speechApi<Conversation[]>(
      '/conversations?exercise_id=' +
        encodeURIComponent(props.exerciseId) +
        '&practice_id=' +
        encodeURIComponent(props.practiceId)
    )
    if (run !== revision || !chats[0]) return
    const chat = await speechApi<Conversation>('/conversations/' + encodeURIComponent(chats[0].id))
    if (
      run !== revision ||
      chat.practice !== props.practiceId ||
      chat.exercise !== props.exerciseId
    )
      return
    chatId.value = chat.id
    messages.value = chat.messages || []
    trace.value = messages.value.at(-1)?.trace || []
  } catch (caught) {
    if (run === revision) error.value = (caught as Error).message
  }
}
async function ask(auto = false) {
  if (busy.value || props.disabled || (!auto && !question.value.trim())) return
  const run = ++revision
  const asked = auto ? prompt : question.value.trim()
  trace.value = []
  notice.value = ''
  error.value = ''
  setBusy(true)
  controller = new AbortController()
  try {
    const response = await fetch('/api/pronunciation/coach-stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      signal: controller.signal,
      body: JSON.stringify({
        question: asked,
        model: model.value || undefined,
        exercise_id: props.exerciseId,
        practice_id: props.practiceId || null,
        conversation_id: chatId.value || null
      })
    })
    if (!response.ok || !response.body) {
      const data = await response.json().catch(() => ({}))
      throw new Error(typeof data.detail === 'string' ? data.detail : '教学请求未完成。')
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (run === revision) {
        const { done, value } = await reader.read()
        if (run !== revision) return
        buffer = (buffer + decoder.decode(value, { stream: !done })).replace(/\r\n/g, '\n')
        let boundary
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          const lines = block.split('\n')
          const event = lines
            .find((line) => line.startsWith('event:'))
            ?.slice(6)
            .trim()
          const data = lines
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trim())
            .join('\n')
          if (!data) continue
          const payload = JSON.parse(data)
          if (Array.isArray(payload.trace)) trace.value = payload.trace
          if (event === 'error') throw new Error(payload.message)
          if (event !== 'result') continue
          chatId.value = payload.conversation_id
          messages.value.push({
            question: asked,
            answer: payload.answer,
            source: payload.source,
            report: payload.report,
            evidence: payload.evidence,
            trace: [...trace.value]
          })
          sources.value = payload.sources || []
          notice.value = payload.notice || ''
          if (!auto) question.value = ''
          emit('feedback')
          await nextTick()
          if (log.value) log.value.scrollTop = log.value.scrollHeight
          return
        }
        if (done) break
      }
      throw new Error('连接中断，尚未收到完整建议。请重试。')
    } finally {
      reader.releaseLock()
    }
  } catch (caught) {
    if (run === revision && (caught as Error).name !== 'AbortError')
      error.value = caught instanceof TypeError ? '暂时连不上教学服务，录音分析已保存。' : (caught as Error).message
  } finally {
    if (run === revision) setBusy(false)
  }
}
let initiated = ''
watch(
  () => [props.exerciseId, props.practiceId] as const,
  () => {
    controller?.abort()
    if (busy.value) setBusy(false)
    const run = ++revision
    initiated = ''
    chatId.value = ''
    messages.value = []
    question.value = ''
    error.value = ''
    notice.value = ''
    trace.value = []
    sources.value = []
    if (!props.autoFeedback) void restore(run)
  },
  { immediate: true }
)
watch(
  () => [props.exerciseId, props.practiceId, props.autoFeedback, props.disabled] as const,
  () => {
    if (
      !props.practiceId ||
      props.disabled ||
      !props.autoFeedback ||
      initiated === props.practiceId ||
      busy.value
    )
      return
    initiated = props.practiceId
    void ask(true)
  },
  { immediate: true }
)
onMounted(() => {
  window.addEventListener('cet-models-updated', refreshTeaching)
  void refreshModels()
})
onBeforeUnmount(() => {
  catalogRevision++
  revision++
  window.removeEventListener('cet-models-updated', refreshTeaching)
  controller?.abort()
  if (busy.value) setBusy(false)
})
</script>

<template>
  <section class="lesson" aria-label="发音建议与追问">
    <div v-if="advice" class="advice">
      <p class="lesson-focus">{{ advice.summary }}</p>
      <ol>
        <li v-for="(step, i) in advice.steps" :key="i">
          <span>{{ String(i + 1).padStart(2, '0') }}</span>
          <div>{{ step }}</div>
        </li>
      </ol>
    </div>
    <p v-else-if="automatic" class="model-words">{{ automatic.answer }}</p>
    <p v-else-if="instruction">{{ instruction }}</p>
    <div v-if="conversation.length" ref="log" class="lesson-log" role="log" aria-live="polite">
      <article v-for="(message, i) in conversation" :key="message.id || i" class="lesson-turn">
        <b>{{ message.question }}</b>
        <p class="model-words">{{ message.answer }}</p>
      </article>
    </div>
    <div class="advice-actions">
      <button v-for="clip in excerpts" :key="clip.key" type="button" class="listen-evidence"
        :disabled="disabled" :title="clip.key + ' 秒'" @click="emit('seek', Math.max(0, clip.start - 0.08), clip.end + 0.08)">
        回听 {{ clip.label }}
      </button>
      <button v-if="!busy && practiceId && (!error || messages.length)" type="button"
        class="retry-teaching" :disabled="disabled" @click="ask(true)">{{ advice || automatic ? '重新解读' : '获取发音指导' }}</button>
    </div>
    <p v-if="busy" class="lesson-responding" role="status">正在结合这段录音整理建议…</p>
    <p v-if="error" role="alert" class="lesson-error">{{ error }}</p>
    <button
      v-if="error && !messages.length"
      type="button"
      class="retry-teaching"
      :disabled="busy || disabled"
      @click="ask(true)"
    >
      重新获取建议
    </button>
    <form
      class="inquiry"
      @submit.prevent="ask()"
    >
      <input
        v-model="question"
        aria-label="发音练习问题"
        placeholder="还想问哪一处发音？"
        maxlength="1000"
        :disabled="busy || disabled"
      />
      <button type="submit" :disabled="busy || disabled || !question.trim()">追问</button>
    </form>
    <details class="lesson-meta">
      <summary>
        {{ offline ? '本地声学建议' : '教学模型' }}{{ sources.length ? '与资料' : '' }}
      </summary>
      <p v-if="notice">{{ notice }}</p>
      <label>
        教学模型
        <select
          v-model="model"
          aria-label="教学模型"
          :disabled="busy || disabled || !models.length"
        >
          <option v-if="!models.length" value="">跟随系统设置</option>
          <option v-for="item in models" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
      </label>
      <div v-if="sources.length" class="lesson-sources">
        <a
          v-for="source in sources"
          :key="source.url"
          :href="source.url"
          target="_blank"
          rel="noopener noreferrer"
          >{{ source.title }}</a
        >
      </div>
    </details>
  </section>
</template>

<style scoped>
.lesson {
  min-width: 0;
  color: var(--rl-text);
  font-size: 16px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.lesson p {
  margin: 6px 0 0;
}
.lesson .lesson-focus {
  margin: 0;
  font-size: 18px;
  font-weight: 780;
  color: var(--desk-ink);
  line-height: 1.48;
}
.advice ol { margin: 10px 0 15px; padding: 0; list-style: none; }
.advice li {
  display: grid;
  grid-template-columns: 2em 1fr;
  align-items: baseline;
  padding: 9px 0;
  border-top: 1px solid var(--desk-line);
  font-weight: 570;
  font-size: 16px;
  line-height: 1.65;
}
.advice li > span {
  color: var(--desk-accent);
  font: 750 15px/1.35 var(--rl-mono, monospace);
}
.lesson-log {
  overflow-y: auto;
  max-height: 360px;
  margin: 10px 0;
}
.lesson-turn {
  border-top: 1px solid var(--rl-line);
  padding: 12px 0;
}
.lesson-turn b {
  color: var(--rl-ok);
}
.model-words {
  white-space: pre-wrap;
}
.lesson-error {
  color: var(--rl-error);
}
.inquiry,
.lesson-meta label {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 14px;
}
.lesson :is(input, select, button) {
  box-sizing: border-box;
  padding: 8px 14px;
  border: 1px solid var(--rl-strong-line);
  border-radius: var(--rl-control);
  background: var(--rl-raised);
  color: var(--rl-ink);
  min-height: 42px;
  font: 500 var(--desk-control, 16px)/1.4 var(--rl-sans, system-ui, sans-serif);
}
.inquiry input,
.lesson-meta select {
  flex: 1;
  width: 100%;
  min-width: 120px;
  max-width: 100%;
}
.lesson button {
  color: var(--rl-ok);
  background: var(--rl-hover);
  border-color: color-mix(in srgb, var(--rl-ok) 30%, var(--rl-line));
  cursor: pointer;
  font-weight: 600;
  padding-inline: 14px;
}
.lesson button:disabled {
  opacity: 0.65;
}
.lesson button:not(:disabled):hover {
  border-color: var(--rl-ok);
}
.lesson-meta {
  font-size: 16px;
  color: var(--rl-muted);
  margin-top: 10px;
}
.lesson-meta summary,
.lesson-sources a {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
  color: var(--rl-muted);
  min-height: 42px;
  max-width: 100%;
  border-radius: var(--rl-control);
  padding: 8px 14px;
  border: 1px solid var(--rl-line);
  background: var(--rl-raised);
  text-decoration: none;
  font: 580 var(--desk-control, 16px)/1.4 var(--rl-sans, system-ui, sans-serif);
  list-style: none;
}
.lesson-meta summary::-webkit-details-marker {
  display: none;
}
.lesson-meta summary::before {
  content: '+';
  font-size: 18px;
  line-height: 1;
  color: var(--rl-ok);
}
.lesson-meta[open] summary::before {
  content: '−';
}
.lesson-meta summary:hover,
.lesson-sources a:hover {
  border-color: var(--rl-ok);
  background: var(--rl-hover);
  color: var(--rl-ok);
}
.lesson-sources {
  display: flex;
  flex-wrap: wrap;
  gap: 9px;
  margin: 14px 0;
}
.lesson-sources a,
.retry-teaching {
  color: var(--rl-ok);
}
.lesson-responding {
  font-size: 16px;
  color: var(--rl-ok);
}
.advice-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.lesson .advice-actions button {
  min-height: 40px;
  border: 1px solid var(--desk-line);
  background: var(--desk-raised);
  border-radius: var(--desk-radius);
  padding: 8px 14px;
  color: var(--desk-ink);
  font-weight: 720;
}
.lesson .advice-actions button:not(:disabled):hover {
  background: var(--desk-soft);
  color: var(--desk-accent);
  border-color: var(--desk-accent);
}
</style>
