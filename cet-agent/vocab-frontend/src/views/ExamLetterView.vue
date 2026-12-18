<script setup lang="ts">
import RhineIcon from '@/components/RhineIcon.vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import TopNav from '@/components/TopNav.vue'

type Level = 'CET-4' | 'CET-6'
type Word = { word: string; meaning: string; reviews: number; forget_rate: number }
type Issue = { category: string; example: string; advice: string }
type LocalIssue = Issue & { level: Level; at: number }
type Summary = {
  level: Level
  words: Word[]
  grammar: (Issue & { count: number })[]
  essays: number
}

const route = useRoute()
const fromProgress = computed(() => route.query.from === 'progress')
const level = ref<Level>(localStorage.getItem('cet-agent-level') === 'CET-6' ? 'CET-6' : 'CET-4')
const summary = ref<Summary | null>(null)
const localIssues = ref<LocalIssue[]>([])
const localError = ref(false)
const loading = ref(true)
const edition = ref(0)
const copied = ref(false)
const manualCopy = ref(false)
const date = ref(new Date())
const variant = computed(() => (edition.value + 2) % 3)
const dateLabel = computed(() => date.value.toLocaleDateString('zh-CN', { dateStyle: 'long' }))
const exam = computed(() => level.value === 'CET-6' ? '六级' : '四级')
const duration = computed(() => level.value === 'CET-6' ? 130 : 125)
const source = 'https://cet.neea.edu.cn/html1/folder/16113/1586-1.htm'
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
let request: AbortController | undefined
let copyTimer: number | undefined

const planHeading = ref<HTMLElement>()
function goToPlan() {
  planHeading.value?.focus({ preventScroll: true })
  planHeading.value?.scrollIntoView({ block: 'start' })
}
const sections = ['写作', '听力', '阅读', '翻译']
const defaults = (lv: Level) => [30, lv === 'CET-6' ? 30 : 25, 40, 30]
const plans = ref({ 'CET-4': defaults('CET-4'), 'CET-6': defaults('CET-6') })
const minutes = computed(() => plans.value[level.value])
const total = computed(() => minutes.value.reduce((sum, n) => sum + n, 0))
const timeList = computed(() => sections.map((name, i) => name + ' ' + minutes.value[i] + ' 分钟').join('、'))
const timing = computed(() => [
    '写作 30 分钟，先用 4 分钟审题列提纲，再写 22 分钟，留 4 分钟检查' + (grammar.value[0]?.category || '时态和主谓一致') + '。',
    '听力 ' + defaults(level.value)[1] + ' 分钟，跟随录音作答，利用题间停顿核对选项。',
    '阅读 40 分钟，仔细阅读 20 分钟，长篇匹配 13 分钟，选词填空 7 分钟。',
    '翻译 30 分钟，先用 3 分钟理清主干，23 分钟翻译，最后 4 分钟查漏。'
  ])
const customized = computed(() => minutes.value.some((n, i) => n !== defaults(level.value)[i]))

function clearCopy() {
  window.clearTimeout(copyTimer)
  copied.value = false
  manualCopy.value = false
}

function editTime(index: number, input: Event) {
  const field = input.target as HTMLInputElement
  const value = field.valueAsNumber
  if (Number.isFinite(value)) {
    minutes.value[index] = Math.min(180, Math.max(1, Math.round(value)))
    clearCopy()
  }
  field.value = String(minutes.value[index])
}

function resetTime() {
  plans.value[level.value] = defaults(level.value)
  clearCopy()
}

function readLocal() {
  localIssues.value = []
  localError.value = false
  try {
    const rows = JSON.parse(localStorage.getItem('cet-essay-issues-v1') ?? '[]')
    if (!Array.isArray(rows)) throw new Error()
    localIssues.value = rows.filter((row: LocalIssue) =>
      row?.level === level.value && Number.isFinite(row.at) && row.at > 0 &&
      typeof row.category === 'string' && row.category.trim()
    ).sort((a, b) => b.at - a.at)
  } catch {
    localError.value = true
  }
}

async function load() {
  request?.abort()
  const controller = new AbortController()
  request = controller
  const lv = level.value
  loading.value = true
  summary.value = null
  clearCopy()
  readLocal()
  const timeout = window.setTimeout(() => controller.abort(), 10000)
  try {
    const res = await fetch(`/api/progress/exam-letter?level=${lv}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal
    })
    if (!res.ok) return
    const data: Summary = await res.json()
    if (controller === request && data?.level === lv && Array.isArray(data.words) &&
      Array.isArray(data.grammar) && Number.isInteger(data.essays) && data.essays >= 0) {
      summary.value = data
    }
  } catch {
    if (controller === request) summary.value = null
  } finally {
    window.clearTimeout(timeout)
    if (controller === request) loading.value = false
  }
}

function changeLevel(next: Level) {
  if (level.value === next) return
  level.value = next
  edition.value = 0
  load()
}

onMounted(load)
onBeforeUnmount(() => {
  request?.abort()
  window.clearTimeout(copyTimer)
})

const words = computed(() => (summary.value?.words ?? [])
  .filter(w => typeof w?.word === 'string' && w.word.trim() && w.reviews > 0 &&
    Number.isInteger(w.reviews) && Number.isFinite(w.forget_rate) &&
    w.forget_rate > 0 && w.forget_rate <= 1)
  .sort((a, b) => b.forget_rate - a.forget_rate || b.reviews - a.reviews)
  .slice(0, 5))

const grammar = computed(() => {
  const groups = new Map<string, Issue & { count: number; local: number }>()
  function add(issue: Issue, count: number, local: boolean) {
    const category = issue.category.trim()
    const key = category.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
    if (!key) return
    const item = groups.get(key) ?? { category, count: 0, local: 0, example: '', advice: '' }
    item.count += count
    if (local) item.local += count
    if (!item.example && typeof issue.example === 'string') item.example = issue.example.trim()
    if (!item.advice && typeof issue.advice === 'string') item.advice = issue.advice.trim()
    groups.set(key, item)
  }
  for (const row of localIssues.value) add(row, 1, true)
  for (const row of summary.value?.grammar ?? []) {
    if (typeof row?.category === 'string' && Number.isInteger(row.count) && row.count > 0) {
      add(row, row.count, false)
    }
  }
  return [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 4)
})

function generate() {
  load()
  date.value = new Date()
  edition.value++
}

const letter = computed(() => {
  const i = variant.value
  const word = words.value[0]
  const issue = grammar.value[0]
  const paragraphs = [
    [
      '试卷发下来时，先把肩膀放松，慢慢呼一口气。你只需要读清眼前这一题，下一题等会儿再想。',
      '临考前，把摊开的资料合上几本吧。给自己留一张白纸，写下今天最想带进考场的两三件事。',
      '如果心里还有点紧张，就从一件小事开始。把笔放好，把题目读完，给自己一点进入状态的时间。'
    ][i]
  ]
  if (word) {
    const action = [
      '遮住释义，试着用它说一句今天发生的事，再核对词义。',
      '写下一个和它搭配的词。过几分钟，合上词表再写一次。',
      '先凭记忆写出词义，再把它放回熟悉的句子里读一遍。'
    ][i]
    paragraphs.push(`这次先看一眼 ${word.word}。在 ${word.reviews} 次复习里，它的遗忘率是 ${percent.format(word.forget_rate)}。${action}`)
  }
  if (issue) {
    const evidence = issue.count > 1
      ? `“${issue.category}”在练习里出现了 ${issue.count} 次。写完作文，留一点时间专门检查这一处。`
      : `“${issue.category}”只记录到一次，临考前顺手看一眼就好。`
    paragraphs.push(evidence + (issue.advice || '下次动笔时，试着用一个短句练一遍。'))
  }
  if (!word && !issue) {
    paragraphs.push('最后一轮练习，挑一段读过的文章，试着用两句英文讲清它的意思。遇到想不起的词，就换个熟悉的说法。')
  }
  paragraphs.push([
    `考前再练一次阅读，给自己 ${minutes.value[2]} 分钟。难题先做个记号，读完后面的题，再回头看它。`,
    `考前试着用 ${minutes.value[0]} 分钟写一篇短文。先列出观点和例子，收尾时再读一遍，看看每一段是否都回应了题目。`,
    `复习时给翻译留 ${minutes.value[3]} 分钟。碰到很长的中文句子，先找主干，再把时间、地点和原因补进去。`
  ][i])
  return paragraphs
})

const closing = computed(() => [
  '祝你下笔从容，写出心里想说的话。',
  '愿你走出考场时，脚步轻快。',
  '祝你听得专注，读得沉稳，写得自在。'
][variant.value])

const copyText = computed(() => [
  `${level.value} 考前寄语 · ${dateLabel.value}`,
  '写给即将赴考的你',
  ...letter.value,
  closing.value,
  'CET Agent',
  ...(words.value.length ? ['考前再看一眼', words.value.map(w =>
    `${w.word} ${w.meaning || ''} · 复习 ${w.reviews} 次 · 遗忘率 ${percent.format(w.forget_rate)}`
  ).join('\n')] : []),
  ...(grammar.value.length ? ['语法回顾', grammar.value.map(g => [
    `${g.category} · ${g.count} 次`, g.example, g.advice
  ].filter(Boolean).join('\n')).join('\n\n')] : []),
  ...timing.value,
  `考前复习建议 · 共 ${total.value} 分钟\n${timeList.value}。`,
  `${exam.value}正式考试时长 ${duration.value} 分钟 · 考试安排 ${source}`
].join('\n\n'))

async function copyLetter() {
  clearCopy()
  const text = copyText.value
  try {
    await navigator.clipboard.writeText(text)
    if (text !== copyText.value) return
    copied.value = true
    copyTimer = window.setTimeout(() => { copied.value = false }, 2200)
  } catch {
    if (text === copyText.value) manualCopy.value = true
  }
}
</script>

<template>
  <TopNav :active="fromProgress ? 'progress' : 'vocab'" @level-change="changeLevel" />
  <main class="letter-page">
    <header class="toolbar">
      <RouterLink :to="fromProgress ? '/progress' : '/typing'">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M17 10H3m6-6-6 6 6 6" /></svg>
        {{ fromProgress ? '返回进度' : '返回词汇' }}
      </RouterLink>
      <div class="actions">
        <button type="button" :disabled="!edition || loading" @click="copyLetter" aria-live="polite">
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <rect x="7" y="7" width="10" height="11" rx="2" />
            <path d="M4 13H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v1" />
          </svg>
          {{ copied ? '已复制' : '复制' }}
        </button>
        <button type="button" class="write" :disabled="loading" @click="generate">
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="m3 13 10-10a2.4 2.4 0 0 1 3.4 3.4L6.5 16.5 2 18ZM11 5l3.5 3.5M11 17.5h7" />
          </svg>
          {{ edition ? '重新生成' : '生成寄语' }}
        </button>
      </div>
    </header>
    <label v-if="manualCopy" class="manual">
      浏览器未允许自动复制，请选中下方文字复制。
      <textarea readonly :value="copyText" rows="5" @focus="($event.target as HTMLTextAreaElement).select()" />
    </label>
    <div v-if="!loading && (!summary || localError)" class="notice" role="status">
      <span>
        {{ !summary ? '暂时无法读取词汇和作文记录。' : '' }}
        {{ localError ? '本机自写记录读取失败。' : '' }}
      </span>
      <button type="button" @click="load">重试</button>
    </div>

    <div class="layout">
      <article class="paper" :aria-busy="loading">
        <header class="letterhead">
          <div>
            <div class="dateline">{{ level }} <span></span> {{ dateLabel }}</div>
            <h1>考前寄语</h1>
          </div>
          <svg class="stamp" viewBox="0 0 158 110" fill="none" aria-hidden="true">
            <g transform="rotate(8 107 56)">
              <rect x="71" y="10" width="72" height="90" stroke="currentColor" stroke-width="5" stroke-dasharray="3 3" />
              <rect x="75" y="14" width="64" height="82" fill="var(--cet-brand-tint)" stroke="currentColor" />
              <circle cx="117" cy="38" r="12" fill="var(--flow-active)" opacity=".72" />
              <path fill="currentColor" opacity=".22" d="M76 67 95 47l9 9 10-9 24 20v25H76Z" />
              <path fill="currentColor" opacity=".68" d="M76 65q13-10 30 1t32-6v35H76Z" />
              <path stroke="var(--cet-surface)" d="M76 70q14-9 31 0t31-4m-62 9q14-9 31 0t31-4" />
              <path stroke="currentColor" stroke-width="1.5" d="m84 38 5 2 5-5m5-8 4 2 5-4" />
              <text x="107" y="90" text-anchor="middle" fill="var(--cet-surface)" font-size="10" letter-spacing="2">{{ level }}</text>
            </g>
            <g stroke="currentColor" opacity=".67" transform="rotate(-12 57 68)">
              <circle cx="54" cy="63" r="28" /><circle cx="54" cy="63" r="24" />
              <path v-for="n in 3" :key="n" :transform="`translate(0 ${7*n})`" d="M2 47q16-8 32 0t32 0 32 0" />
            </g>
          </svg>
        </header>
        <div class="correspondence" aria-live="polite">
          <h2>写给即将赴考的你</h2>
          <p v-if="loading" role="status">正在整理你的{{ exam }}练习记录…</p>
          <template v-else-if="edition">
            <p v-for="paragraph in letter" :key="paragraph">{{ paragraph }}</p>
            <p>{{ closing }}</p>
          </template>
          <template v-else>
            <p>考前这几天，留一点时间给自己。挑一篇读过的文章，合上书，试着用两句英文讲给朋友听。</p>
            <p v-if="words.length">再想想 {{ words[0].word }} 这个词。你会把它用在哪句话里？</p>
            <p v-if="grammar.length">写完作文，留一分钟检查一下{{ grammar[0].category }}。</p>
            <p>进了考场，遇到一时想不起的词，就换个熟悉的说法。把你想表达的意思写清楚，接着往下写。</p>
          </template>
          <div class="signature">CET Agent</div>
        </div>

        <button type="button" class="jump" @click="goToPlan()">调整考前复习时间</button>
        <section v-if="!loading && words.length" class="notes">
          <h2><i>01</i> 最需要回顾的单词</h2>
          <ul>
            <li v-for="w in words" :key="w.word" class="word">
              <div><strong lang="en">{{ w.word }}</strong> {{ w.meaning }}</div>
              <small>复习 {{ w.reviews }} 次 · 遗忘率 {{ percent.format(w.forget_rate) }}</small>
            </li>
          </ul>
        </section>
        <section v-if="!loading && grammar.length" class="notes">
          <h2><i>{{ words.length ? '02' : '01' }}</i> 语法回顾</h2>
          <ul>
            <li v-for="g in grammar" :key="g.category" class="issue">
              <div class="issue-title">
                <strong>{{ g.category }}</strong>
                <span>{{ g.count > 1 ? `反复出现 ${g.count} 次` : '单次记录' }}</span>
              </div>
              <blockquote v-if="g.example">{{ g.example }}</blockquote>
              <p v-if="g.advice">{{ g.advice }}</p>
            </li>
          </ul>
        </section>
      </article>

      <aside class="schedule" aria-label="考试时长与考前复习建议">
        <section class="official">
          <h2>{{ exam }}正式考试时长</h2>
          <div>
            <span><strong>{{ duration }}</strong> 分钟</span>
            <a class="calendar-link" :href="source" target="_blank" rel="noopener noreferrer"><RhineIcon name="calendar" />考试安排</a>
          </div>
        </section>
        <details class="timing">
          <summary>考场时间怎么分</summary>
          <p v-for="tip in timing" :key="tip">{{ tip }}</p>
        </details>
        <section class="planner">
          <h2 ref="planHeading" tabindex="-1">考前复习建议</h2>
          <div class="segments" aria-hidden="true">
            <span v-for="(value, i) in minutes" :key="i" :style="{ flexGrow: value }"></span>
          </div>
          <div v-for="(section, i) in sections" :key="section" class="time-row">
            <label :for="`review-${i}`">{{ section }}</label>
            <input :id="`review-${i}`" type="number" inputmode="numeric" min="1" max="180" step="1"
              :value="minutes[i]" :aria-label="`${section}复习分钟数`" @change="editTime(i, $event)"
              @keydown.enter="($event.target as HTMLInputElement).blur()" />
            分钟
          </div>
          <div class="sum">
            <span aria-live="polite">复习共 <strong>{{ total }}</strong> 分钟</span>
            <button type="button" :disabled="!customized" @click="resetTime">恢复建议</button>
          </div>
        </section>
      </aside>
    </div>
  </main>
</template>

<style scoped>
.letter-page {
  max-width: 1136px;
  margin: auto;
  padding: 26px 24px 72px;
  color: var(--cet-text);
  overflow-wrap: anywhere;
}
.toolbar, .toolbar a, .actions, button, .notice, .letterhead, .dateline,
.word, .issue-title, .official div, .time-row, .sum {
  display: flex;
  align-items: center;
  gap: 8px;
}
.toolbar, .notice, .letterhead, .word, .official div, .sum {
  justify-content: space-between;
}
.toolbar { margin-bottom: 20px; }
.toolbar svg {
  height: 18px;
  width: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.toolbar a, .official a, button {
  justify-content: center;
  padding: 0 14px;
  min-height: 40px;
  font: 600 14px/1.5 var(--cet-font);
  border-radius: 2px;
  text-decoration: none;
  border: 1px solid var(--cet-input-border);
  background: var(--cet-surface);
  color: var(--cet-brand-deep);
  cursor: pointer;
}
button:disabled { opacity: .55; }
.toolbar a:hover, .official a:hover, button:hover:not(:disabled) { background: var(--cet-brand-tint); border-color: var(--rl-orange); }
.write { color: var(--cet-brand-fg); border-color: transparent; background: var(--cet-brand); }
.write:hover:not(:disabled) { background: var(--cet-brand-deep); }
.notice, .manual {
  display: flex;
  padding: 12px 18px;
  margin-bottom: 16px;
  font-size: 14px;
  border-radius: 10px;
  background: var(--flow-warning-tint);
  color: var(--flow-warning);
}
.notice button { flex-shrink: 0; }
.manual { flex-direction: column; gap: 8px; }
.manual textarea {
  padding: 10px;
  background: var(--cet-input-bg);
  color: var(--cet-input-text);
  border: 1px solid var(--cet-input-border);
}
.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(286px, 29vw, 322px);
  gap: clamp(20px, 2.6vw, 36px);
  align-items: start;
}
.paper {
  background: var(--cet-surface);
  border: 1px solid var(--cet-card-border);
  border-radius: 6px;
  padding: 0 clamp(30px, 4vw, 62px) 36px;
  box-shadow: 0 10px 32px #102c5210, 0 5px 0 -1px var(--cet-surface), 0 5px 0 var(--cet-line);
}
.letterhead {
  padding: 26px 0 22px;
  border-bottom: 3px double var(--cet-line);
}
.dateline {
  font-size: 13px;
  color: var(--cet-muted);
  letter-spacing: .055em;
  font-variant-numeric: tabular-nums;
}
.dateline span { height: 1px; width: 26px; background: var(--cet-input-border); }
h1, h2, strong { color: var(--cet-ink); }
.letterhead h1 {
  font: 560 clamp(34px, 3.4vw, 46px)/1.35 var(--cet-serif);
  margin-top: 8px;
}
.stamp { width: 144px; color: var(--cet-brand); flex-shrink: 0; }
.correspondence {
  padding: 30px 0 28px;
  font: 450 17px/2 var(--cet-serif);
  color: var(--cet-ink);
}
.correspondence h2 { font-size: 21px; margin-bottom: 14px; }
.correspondence p { margin-top: 12px; text-wrap: pretty; }
.signature {
  margin-top: 20px;
  text-align: right;
  color: var(--cet-brand-deep);
  font: italic 470 25px/1.3 var(--cet-serif);
}
.notes { border-top: 1px solid var(--cet-line); padding: 24px 0 14px; }
.notes h2 { font: 550 20px/1.6 var(--cet-serif); }
.notes i { margin-right: 12px; color: var(--cet-brand); font-size: 22px; }
small {
  color: var(--cet-muted);
  font-size: 13px;
  line-height: 1.8;
}
ul { padding: 0; list-style: none; }
li { padding: 12px 0; line-height: 1.75; }
li + li { border-top: 1px dashed var(--cet-line); }
.word { font-size: 14px; gap: 14px; }
.word strong { font: 520 21px/1.4 var(--cet-serif); margin-right: 10px; }
.word small { flex-shrink: 0; font-variant-numeric: tabular-nums; }
.issue-title { flex-wrap: wrap; gap: 4px 14px; }
.issue-title strong { font-size: 17px; font-weight: 550; }
.issue-title span { font-size: 13px; color: var(--cet-brand-deep); }
blockquote {
  font: 430 18px/1.65 var(--cet-serif);
  border-left: 2px solid var(--cet-brand-tint-2);
  margin: 10px 0 8px;
  padding-left: 14px;
}
.issue p { font-size: 14px; }
.jump { display: none; }
.schedule { min-width: 0; }
.planner h2 { scroll-margin-top: calc(var(--cet-nav-h) + 160px); }
.schedule h2 { font-size: 18px; }
.official, .planner {
  padding: 24px;
  border: 1px solid var(--cet-card-border);
  background: var(--cet-surface);
}
.official {
  background: var(--cet-brand-tint);
  border-radius: 14px 14px 0 0;
  padding-bottom: 15px;
}
.official h2 { font-size: 15px; color: var(--cet-brand-deep); }
.official div { margin-top: 12px; flex-wrap: wrap; }
.official strong { font: 470 46px/1 var(--cet-serif); color: var(--cet-brand-deep); }
.official a { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.timing { background:var(--cet-surface); padding:13px 22px; border-inline:1px solid var(--cet-line); font-size:14px; line-height:1.7; }
.timing summary { color:var(--cet-brand); cursor:pointer; font-weight:600; }
.timing p { margin:9px 0; }
.planner { border-radius: 0 0 14px 14px; border-top: 0; padding-bottom: 14px; }
.segments { display: flex; height: 7px; gap: 3px; border-radius: 4px; overflow: hidden; margin: 20px 0 12px; }
.segments span, .time-row label::before { background: var(--tone); }
.segments span:nth-child(1), .time-row:nth-of-type(2) { --tone: var(--cet-brand); }
.segments span:nth-child(2), .time-row:nth-of-type(3) { --tone: #80a9de; }
.segments span:nth-child(3), .time-row:nth-of-type(4) { --tone: #538b98; }
.segments span:nth-child(4), .time-row:nth-of-type(5) { --tone: #c49a58; }
.time-row { font-size: 14px; padding: 7px 0; color: var(--cet-muted); }
.time-row label { flex: 1; color: var(--cet-ink); font-size: 15px; }
.time-row label::before {
  content: '';
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 10px;
  vertical-align: 2px;
}
input {
  width: 76px;
  font-size: 16px;
  text-align: center;
  color: var(--cet-input-text);
  background: var(--cet-input-bg);
  padding: 8px;
  border: 1px solid var(--cet-input-border);
  border-radius: 8px;
}
.sum { padding-top: 12px; margin-top: 12px; border-top: 1px solid var(--cet-line); }
.sum strong { font-weight: 600; font-size: 18px; }
.sum button { padding-inline: 10px; }
@media (min-width: 861px) and (min-height: 790px) {
  .schedule { position: sticky; top: calc(var(--cet-nav-h) + 22px); }
}
@media (max-width: 860px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
  .letter-page { max-width: 740px; }
  .jump { display: flex; margin: 0 0 20px; }
}
@media (max-width: 600px) {
  .letter-page { padding: 15px 14px 42px; }
  .toolbar { margin-bottom: 14px; flex-wrap: wrap; }
  .toolbar a, .toolbar button { gap: 5px; padding-inline: 9px; }
  .paper { padding: 0 20px 14px; }
  .letterhead { padding: 22px 0 18px; }
  .dateline { font-size: 12px; letter-spacing: 0; gap: 5px; }
  .dateline span { width: 14px; }
  .stamp { width: min(28vw, 115px); }
  .correspondence { padding: 21px 0; font-size: 16px; line-height: 1.95; }
  .correspondence h2, .notes h2 { font-size: 18px; }
  .notes { padding-top: 19px; }
  .word { align-items: start; flex-direction: column; gap: 3px; }
  .official, .planner { padding: 20px; }
}
@media (max-width: 365px) {
  .stamp { width: 22vw; }
  .toolbar svg { display: none; }
}
</style>
