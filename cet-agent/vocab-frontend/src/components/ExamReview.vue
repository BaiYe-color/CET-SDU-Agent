<script setup lang="ts">
import { computed, inject, onMounted, ref } from 'vue'
import { routerKey } from 'vue-router'
import { loadExamReview, assessTranslation, type ExamReviewData, type ReviewQuestion,
  type TimedExam, type TranslationFeedback } from '@/api/timedExam'
import { sendSubmission } from '@/composables/examTransfer'
import ExamHighlighter from '@/components/ExamHighlighter.vue'

const { exam } = defineProps<{ exam: TimedExam }>()
const router = inject(routerKey, null)
const reviewSurface = ref<HTMLElement | null>(null)
const data = ref<ExamReviewData>()
const error = ref('')
const tabs = { listening: '听力', reading: '阅读', writing: '作文', translation: '翻译' }
const filters = { all: '全部', wrong: '错题', blank: '未答', right: '答对' }
const tab = ref<keyof typeof tabs>('listening')
const filter = ref<keyof typeof filters>('all')
const number = ref(0)
const marking = ref(false)
const message = ref('')
const feedback = ref<TranslationFeedback>()
const feedbackKey = 'cet-exam:translation:' + exam.id
function passageKey(no: number, index: number) {
  const section = no < 36 ? 'banked_cloze' : no < 46 ? 'paragraph_matching' : 'careful_reading'
  return `passage-${section}-${index}`
}
function status(q: ReviewQuestion) {
  return !q.chosen ? 'blank' : q.chosen.toUpperCase() === q.answer.toUpperCase() ? 'right' : 'wrong'
}
const groups = computed(() => data.value?.parts.filter(p => p.module === tab.value) || [])
const questions = computed(() => groups.value.flatMap(part => part.questions.map(q => ({ q, part }))))
function matching(key: keyof typeof filters) {
  return questions.value.filter(({q}) => key === 'all' || status(q) === key)
}
const visible = computed(() => matching(filter.value))
const current = computed(() => visible.value.find(x => x.q.no === number.value) || visible.value[0])
const q = computed(() => current.value?.q)
const part = computed(() => current.value?.part)
const submission = computed(() => tab.value === 'translation' || tab.value === 'writing' ? data.value?.[tab.value] : null)
function time(ms: number) {
  const sec = Math.round(ms / 1000)
  return Math.floor(sec / 60) + '′' + String(sec % 60).padStart(2, '0') + '″'
}
function nextQuestion() {
  const item = current.value
  if (!item || visible.value.length < 2) return
  const next = visible.value[(visible.value.indexOf(item) + 1) % visible.value.length]
  if (next) number.value = next.q.no
}
function change(key: keyof typeof tabs) {
  tab.value = key
  filter.value = 'all'
  number.value = 0
}
async function load() {
  error.value = ''
  try {
    data.value = await loadExamReview(exam.id)
    const first = data.value.parts.flatMap(p => p.questions.map(q => ({ q, p }))).find(x => status(x.q) === 'wrong')
    if (first) {
      change(first.p.module)
      number.value = first.q.no
    }
  } catch { error.value = '暂时无法读取复盘，请检查服务后重试。' }
}
onMounted(() => {
  void load()
  try { feedback.value = JSON.parse(localStorage.getItem(feedbackKey) || 'null') } catch { /* optional cache */ }
})
function practice(mode: 'writing' | 'translation') {
  if (!data.value || !router) return
  const item = data.value[mode]
  sendSubmission({ mode, level: exam.level, prompt: item.prompt, answer: item.answer,
    feedback: mode === 'translation' ? feedback.value : undefined, at: Date.parse(exam.ends_at || exam.server_time) })
  if (mode === 'writing') void router.push({ path: '/writing', query: { mode: 'review' } })
  else void router.push({ path: '/translation', query: { train: 'tree', from: 'exam' } })
}
async function grade() {
  if (!data.value || marking.value) return
  marking.value = true
  message.value = ''
  try {
    feedback.value = await assessTranslation(exam.level, data.value.translation)
    try { localStorage.setItem(feedbackKey, JSON.stringify(feedback.value)) }
    catch { message.value = '本次评价未能缓存在浏览器中。' }
  } catch (e) { message.value = e instanceof Error ? e.message : '请检查模型设置后重试。' }
  finally { marking.value = false }
}
</script>

<template>
  <section ref="reviewSurface" class="recap" aria-label="考后复盘">
    <header>
      <h3>考后复盘</h3>
      <ExamHighlighter v-if="data" :exam="exam" :surface="reviewSurface" />
    </header>
    <p v-if="error" role="alert">{{ error }} <button @click="load">重试</button></p>
    <p v-else-if="!data" role="status">正在读取答卷…</p>
    <template v-else>
      <nav aria-label="复盘模块">
        <button v-for="(name, key) in tabs" :key="key" :aria-pressed="tab === key" @click="change(key)">{{ name }}</button>
      </nav>
      <div v-if="submission" class="compare">
        <section>
          <h4>题目</h4><p :data-ink="tab">{{ submission.prompt }}</p>
          <h4>我的作答 <small v-if="submission.spent_ms != null">计时 {{ time(submission.spent_ms) }}</small></h4>
          <p class="submitted">{{ submission.answer || '未作答' }}</p>
          <div v-if="tab === 'writing'">
            <button :disabled="!submission.answer.trim()" @click="practice('writing')">带入作文实战评审</button>
          </div>
          <div v-else>
            <nav>
              <button :disabled="marking" @click="practice('translation')">打开翻译思维树</button>
              <button v-if="submission.answer.trim() && !feedback" :disabled="marking || submission.answer.length > 3500" @click="grade">
                {{ marking ? '正在评价…' : 'AI 评价译文' }}
              </button>
            </nav>
            <p class="hint" v-if="!feedback">{{ submission.answer.length > 3500 ? '译文超过 3500 字符，暂不支持在线评价。' : '仅点击 AI 评价时才会将原文、作答与参考译文发给配置的模型。' }}</p>
            <p v-if="message" role="status">{{ message }}</p>
            <template v-if="feedback">
              <h4>AI 参考评价</h4>
              <p>信息 {{ feedback.meaning }}/6 · 词汇 {{ feedback.vocabulary }}/3 · 语法 {{ feedback.grammar }}/3 · 衔接 {{ feedback.flow }}/3</p>
              <p>{{ feedback.summary }}</p>
              <p v-for="(c,i) in feedback.changes" :key="i"><b>{{ c.kind }}　{{ c.quote }}</b><br>{{ c.reason }}　{{ c.suggestion }}</p>
              <h4>修改示例</h4><p>{{ feedback.improved }}</p>
            </template>
          </div>
        </section>
        <section>
          <h4>{{ tab === 'writing' ? '参考范文与讲解' : '参考译文与分句讲解' }}</h4>
          <p v-if="!submission.analysis.length" class="hint">该试卷未附参考讲解。</p>
          <p v-for="(line, i) in submission.analysis" :key="i" :data-ink="tab + '-analysis-' + i" :class="{ marker: /^第[0-9]+句讲解|^参考范文/.test(line) }">{{ line }}</p>
        </section>
      </div>
      <template v-else>
        <div v-if="tab === 'reading' && data.translation.spent_ms != null" class="timing">
          <span v-for="g in groups" :key="g.label">{{ g.label }} {{ time(g.questions.reduce((sum, item) => sum + (item.spent_ms || 0), 0)) }}</span>
          <span>翻译 {{ time(data.translation.spent_ms) }}</span>
        </div>
        <nav class="filter" aria-label="筛选题目">
          <button v-for="(name,key) in filters" :key="key" :aria-pressed="filter === key" @click="filter = key; number = 0">{{ name }} {{ matching(key).length }}</button>
        </nav>
        <div v-if="q && part" class="objective">
          <aside>
            <div class="numbers">
              <button v-for="row in visible" :key="row.q.no" :aria-pressed="q.no === row.q.no" :class="status(row.q)"
                :aria-label="'第' + row.q.no + '题 ' + filters[status(row.q)]" @click="number = row.q.no">
                {{ row.q.no }}<small>{{ ({right:'✓',wrong:'×',blank:'–'})[status(row.q)] }}</small>
              </button>
            </div>
            <small>✓ 答对　× 错题　– 未答</small>
          </aside>
          <article>
            <h4>第 {{ q.no }} 题　{{ part.label }} <small v-if="q.spent_ms != null">计时 {{ time(q.spent_ms) }}</small></h4>
            <template v-if="part.audio_url">
              <audio :key="part.audio_url + '#' + part.offset" controls preload="metadata" :src="part.audio_url + '#t=' + (part.offset || 0)" />
            </template>
            <details v-if="part.transcript"><summary>查看听力原文</summary><p :data-ink="'transcript-' + part.questions[0]?.no">{{ part.transcript }}</p></details>
            <p v-if="q.stem" :data-ink="'stem-' + q.no">{{ q.stem }}</p>
            <details v-if="part.content" :key="q.no">
              <summary>查看阅读原文</summary>
              <template v-for="(passage,i) in part.content.passages" :key="i">
                <p v-if="part.label !== '仔细阅读' || !q.passage || q.passage === i+1"><b>{{ passage.label }}</b>　<span
                  :data-ink="passageKey(q.no, i)">{{ passage.text }}</span></p>
              </template>
            </details>
            <p v-if="part.content?.word_bank">
              <template v-for="(word,i) in part.content.word_bank" :key="i">
                <span :data-ink="'bank-' + i">{{ String.fromCharCode(65+i) + '. ' + word }}</span>{{ i + 1 < part.content.word_bank.length ? '　' : '' }}
              </template>
            </p>
            <div v-for="(text,key) in q.options" :key="key" class="option" :class="{ correct:key === q.answer, missed:key === q.chosen && key !== q.answer }">
              {{ key }}　<span :data-ink="'option-' + q.no + '-' + key">{{ text }}</span>
            </div>
            <p class="answer"><b>我的答案　{{ q.chosen || '未答' }}</b><b>参考答案　{{ q.answer }}</b></p>
            <p v-if="q.basis" :data-ink="'basis-' + q.no">{{ q.basis }}</p>
            <p :data-ink="q.explanation ? 'explanation-' + q.no : undefined">{{ q.explanation || '该题未附详细解析。' }}</p>
            <button v-if="visible.length > 1" @click="nextQuestion">下一题 →</button>
          </article>
        </div>
        <p v-else>没有符合条件的题目。</p>
        <details v-if="data.notes.length"><summary>题源与解析说明</summary><p v-for="note in data.notes" :key="note">{{ note }}</p></details>
      </template>
    </template>
  </section>
</template>

<style scoped>
.recap { margin-top: 28px; padding-top: 20px; border-top:1px solid var(--cet-card-border); text-align:left; overflow-wrap:anywhere; line-height:1.8; color:var(--cet-ink) }
header, nav, .timing, .answer { display:flex; align-items:center; flex-wrap:wrap; gap:10px 18px }
h3,h4 { margin:0; font-size:21px; font-weight:750 }
h4 { font-size:18px; margin-bottom:10px }
small,.hint { color:var(--cet-muted); font-size:14px; font-weight:400 }
header { justify-content:space-between }
nav { margin:16px 0; gap:6px }
button { padding:9px 18px; border:1px solid var(--cet-card-border); background:var(--cet-card-bg); color:inherit; border-radius:1px; cursor:pointer }
button[aria-pressed=true] { color:var(--cet-card-bg); background:var(--cet-ink); border-left:3px solid #e07639 }
.filter button { padding:6px 12px; font-size:14px }
.objective,.compare { display:grid; grid-template-columns:minmax(235px,30%) minmax(0,1fr); gap:28px; padding-top:20px; border-top:1px solid var(--cet-card-border); align-items:start }
.compare { grid-template-columns:repeat(2,minmax(0,1fr)) }
.compare section + section { padding-left:24px; border-left:1px solid var(--cet-card-border) }
.numbers { display:grid; grid-template-columns:repeat(5,1fr); gap:5px; margin-bottom:10px }
.numbers button { padding:8px 0; font-family:monospace; font-weight:600 }
.numbers small { margin-left:3px; color:inherit }
.right,.correct { background:color-mix(in srgb,#67a6a1 15%,transparent) }
.wrong,.missed { background:color-mix(in srgb,#e07639 13%,transparent); color:var(--cet-brand) }
.numbers button[aria-pressed=true] { background:var(--cet-ink); color:var(--cet-card-bg) }
.option { padding:6px 10px }
p { margin:8px 0 16px; white-space:pre-wrap }
.submitted,.answer { background:var(--cet-surface-2); padding:14px; border-left:3px solid #e07639 }
.marker { font-weight:700; border-top:1px solid var(--cet-card-border); padding-top:12px }
summary { cursor:pointer; color:var(--cet-brand) }
details { margin:16px 0 }
audio { width:100%; display:block; margin:10px 0 16px }
.timing { font-size:15px; font-variant-numeric:tabular-nums }
@media(max-width:800px) {
  .objective,.compare { grid-template-columns:minmax(0,1fr); gap:16px }
  .compare section + section { padding:16px 0 0; border-left:0; border-top:1px solid var(--cet-card-border) }
  button { padding:8px 12px }
  .numbers { grid-template-columns:repeat(auto-fit,minmax(44px,1fr)) }
}
</style>
