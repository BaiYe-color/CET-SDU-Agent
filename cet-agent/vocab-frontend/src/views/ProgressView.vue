<script setup lang="ts">
import RhineIcon from '@/components/RhineIcon.vue'
import { computed, ref, watch } from 'vue'
import LearningDesk from '@/components/personal/LearningDesk.vue'
import { bookFromLevel, currentBook, type Book } from '@/composables/vocabSession'
import TopNav from '@/components/TopNav.vue'
import ProgressOrbit from '@/components/ProgressOrbit.vue'
import ScorePredictionCard from '@/components/ScorePredictionCard.vue'
import { readJourney } from '@/games/fogHarbor/journey'
import { library } from '@/games/collection/catalog'
import { libraryProgress } from '@/games/collection/progress'
import { buildOrbitMetrics, ORBIT_SESSION_LIMIT, type OrbitSessionData } from '@/components/progressOrbitMetrics'
import {
  fetchStats,
  fetchToday,
  fetchLists,
  fetchActivity,
  fetchStruggling,
  fetchSessions,
  fetchScorePrediction,
  type ListSummaryDto,
  type TodayResponse,
  type ActivityPoint,
  type StrugglingWord,
  type PracticeSessionDto,
  type ScorePredictionDto,
} from '@/api/vocab'

const appBase = import.meta.env.BASE_URL

const book = ref(currentBook())
const harbor = ref(readJourney(book.value))
const adventures = ref(libraryProgress(book.value, library))
const loading = ref(false)
const stats = ref<{ total_words: number; reviewed: number; mastered: number; manual_known?: number; avg_forget_rate: number | null } | null>(null)
const detailsLoaded = ref(false)
function loadDetails() {
  if (detailsLoaded.value) return
  detailsLoaded.value = true
  void refetchAll()
}
const today = ref<TodayResponse | null>(null)
const lists = ref<ListSummaryDto[]>([])
const activity = ref<ActivityPoint[]>([])
const activityRange = ref<7 | 30>(7)
const struggling = ref<StrugglingWord[]>([])
const sessions = ref<PracticeSessionDto[]>([])
const sessionModule = ref<'all' | PracticeSessionDto['module']>('all')
const orbitSessions = ref<OrbitSessionData>({ writing: null, listening: null, speaking: null })
const listsReady = ref(false)
const activityReady = ref(false)
const fetchError = ref('')
const prediction = ref<ScorePredictionDto | null>(null)
const predictionLoading = ref(false)
const predictionError = ref(false)
let refreshRequest = 0
let activityRequest = 0
let sessionRequest = 0

const orbitMetrics = computed(() => buildOrbitMetrics({
  book: book.value,
  stats: stats.value,
  lists: listsReady.value ? lists.value : null,
  activity: activityReady.value ? activity.value : null,
  days: activityRange.value,
  sessions: orbitSessions.value,
}))

const STAGE_LABELS = ['未学', '1 天', '2 天', '4 天', '7 天', '15 天', '30 天']
const STAGE_COLORS = [
  'var(--progress-stage-0)',
  'var(--progress-stage-1)',
  'var(--progress-stage-2)',
  'var(--progress-stage-3)',
  'var(--progress-stage-4)',
  'var(--progress-stage-5)',
  'var(--progress-stage-6)',
]

async function refetchPrediction(request: number, level: Book) {
  prediction.value = null
  predictionError.value = false
  predictionLoading.value = true
  try {
    const result = await fetchScorePrediction(level)
    if (request === refreshRequest) prediction.value = result
  } catch {
    if (request === refreshRequest) predictionError.value = true
  } finally {
    if (request === refreshRequest) predictionLoading.value = false
  }
}

async function refetchAll() {
  harbor.value = readJourney(book.value)
  adventures.value = libraryProgress(book.value, library)
  const request = ++refreshRequest
  void refetchPrediction(request, book.value)
  const activityId = ++activityRequest
  const sessionId = ++sessionRequest
  loading.value = true
  fetchError.value = ''
  stats.value = null
  today.value = null
  lists.value = []
  activity.value = []
  struggling.value = []
  sessions.value = []
  listsReady.value = false
  activityReady.value = false
  orbitSessions.value = { writing: null, listening: null, speaking: null }
  try {
    const modArg = sessionModule.value === 'all' ? undefined : sessionModule.value
    const [s, t, ls, act, strug, sess, writing, listening, speaking] = await Promise.allSettled([
      fetchStats(book.value),
      fetchToday(book.value),
      fetchLists(book.value),
      fetchActivity(activityRange.value, book.value),
      fetchStruggling(20, book.value),
      fetchSessions(modArg, 10, book.value),
      fetchSessions('writing', ORBIT_SESSION_LIMIT, book.value),
      fetchSessions('listening', ORBIT_SESSION_LIMIT, book.value),
      fetchSessions('speaking', ORBIT_SESSION_LIMIT, book.value),
    ])
    if (request !== refreshRequest) return
    if (s.status === 'fulfilled') stats.value = s.value
    if (t.status === 'fulfilled') today.value = t.value
    if (ls.status === 'fulfilled') { lists.value = ls.value; listsReady.value = true }
    if (activityId === activityRequest && act.status === 'fulfilled') { activity.value = act.value; activityReady.value = true }
    if (strug.status === 'fulfilled') struggling.value = strug.value
    if (sessionId === sessionRequest && sess.status === 'fulfilled') sessions.value = sess.value
    orbitSessions.value = {
      writing: writing.status === 'fulfilled' ? writing.value : null,
      listening: listening.status === 'fulfilled' ? listening.value : null,
      speaking: speaking.status === 'fulfilled' ? speaking.value : null,
    }
    if ([s, t, ls, act, strug, sess, writing, listening, speaking].some(result => result.status === 'rejected')) {
      fetchError.value = '部分记录未加载，请刷新重试。'
    }
  } catch (e) {
    if (request === refreshRequest) fetchError.value = '记录加载失败，请刷新重试。'
  } finally {
    if (request === refreshRequest) loading.value = false
  }
}

async function setActivityRange(n: 7 | 30) {
  if (activityRange.value === n) return
  activityRange.value = n
  const request = ++activityRequest
  activity.value = []
  activityReady.value = false
  try {
    const result = await fetchActivity(n, book.value)
    if (request === activityRequest) { activity.value = result; activityReady.value = true }
  } catch (e) {
    if (request === activityRequest) fetchError.value = '复习趋势未加载，请刷新重试。'
  }
}

async function setSessionModule(m: 'all' | PracticeSessionDto['module']) {
  if (sessionModule.value === m) return
  sessionModule.value = m
  const request = ++sessionRequest
  sessions.value = []
  try {
    const result = await fetchSessions(m === 'all' ? undefined : m, 10, book.value)
    if (request === sessionRequest) sessions.value = result
  } catch (e) {
    if (request === sessionRequest) fetchError.value = '近期练习未加载，请刷新重试。'
  }
}

const activityMaxReviewed = computed(() =>
  Math.max(1, ...activity.value.map((p) => p.reviewed)),
)

// SVG chart geometry: 720x180 viewBox, 40px padding on each side.
const CHART_W = 720
const CHART_H = 180
const CHART_PAD_L = 44
const CHART_PAD_R = 20
const CHART_PAD_T = 16
const CHART_PAD_B = 30
const chartInnerW = computed(() => CHART_W - CHART_PAD_L - CHART_PAD_R)
const chartInnerH = computed(() => CHART_H - CHART_PAD_T - CHART_PAD_B)

function xAt(i: number): number {
  const n = Math.max(1, activity.value.length - 1)
  return CHART_PAD_L + (i / n) * chartInnerW.value
}
function yForCount(count: number): number {
  const scale = count / activityMaxReviewed.value
  return CHART_PAD_T + (1 - scale) * chartInnerH.value
}
function yForRate(rate: number | null): number | null {
  if (rate == null) return null
  return CHART_PAD_T + rate * chartInnerH.value
}

const barW = computed(() => {
  const n = activity.value.length
  if (n <= 1) return 12
  return Math.max(4, Math.min(20, (chartInnerW.value / n) * 0.7))
})

const rateLinePath = computed(() => {
  const points: string[] = []
  activity.value.forEach((p, i) => {
    const y = yForRate(p.forget_rate)
    if (y == null) return
    points.push(`${xAt(i).toFixed(1)},${y.toFixed(1)}`)
  })
  if (!points.length) return ''
  return 'M ' + points.join(' L ')
})

const dateTicks = computed(() => {
  const n = activity.value.length
  if (!n) return [] as { x: number; label: string }[]
  const step = n > 14 ? Math.ceil(n / 6) : Math.max(1, Math.ceil(n / 7))
  const ticks: { x: number; label: string }[] = []
  for (let i = 0; i < n; i += step) {
    const p = activity.value[i]
    ticks.push({ x: xAt(i), label: p.date.slice(5) })
  }
  return ticks
})

const activitySummary = computed(() => {
  let total = 0
  let forgot = 0
  let daysActive = 0
  for (const p of activity.value) {
    total += p.reviewed
    forgot += p.forgot
    if (p.reviewed > 0) daysActive++
  }
  const rate = total > 0 ? `${Math.round((forgot / total) * 100)}%` : '—'
  return { total, daysActive, rate }
})

function jumpToWord(w: StrugglingWord) {
  window.location.href = `${appBase}#/typing?list=${w.list_no}&word=${encodeURIComponent(w.en)}`
}

const sessionNames = { writing: '作文', listening: '听力', reading: '阅读', speaking: '口语' }
const readingNames: Record<string, string> = {
  banked_cloze: '选词填空', paragraph_matching: '段落匹配', careful_reading: '仔细阅读',
}
function sessionLabel(m: PracticeSessionDto['module']) {
  return sessionNames[m]
}
function sessionRoute(m: PracticeSessionDto['module']) {
  return appBase + '#/' + m
}
function formatWhen(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  const now = Date.now()
  const diffSec = (now - d.getTime()) / 1000
  if (diffSec < 60) return '刚刚'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)} 天前`
  return d.toISOString().slice(0, 10)
}

function onLevelChange(lv: 'CET-4' | 'CET-6') {
  book.value = bookFromLevel(lv)
}

watch(book, () => {
  harbor.value = readJourney(book.value)
  adventures.value = libraryProgress(book.value, library)
  if (detailsLoaded.value) void refetchAll()
})

const kpiCards = computed(() => {
  const s = stats.value
  if (!s) return []
  const bookLabel = book.value === 'cet6' ? 'CET-6' : 'CET-4'
  const forgetPct = s.avg_forget_rate == null ? '—' : `${Math.round(s.avg_forget_rate * 100)}%`
  return [
    { label: '词书总量', value: s.total_words.toLocaleString(), hint: `${bookLabel} 全部词条` },
    { label: '有记录的词', value: s.reviewed.toLocaleString(), hint: '按词去重' },
    { label: '掌握标记', value: String(s.mastered), hint: s.manual_known == null ? '含手动标记' : `手动认识 ${s.manual_known} 词` },
    { label: '平均遗忘率', value: forgetPct, hint: '各词累计遗忘率均值' },
  ]
})

const weakLists = computed(() => {
  return [...lists.value]
    .filter(l => l.recent_forget_rate != null && l.recent_forget_rate > 0 && l.reviewed >= 5)
    .sort((a, b) => (b.recent_forget_rate ?? 0) - (a.recent_forget_rate ?? 0))
    .slice(0, 5)
})

const stageDistribution = computed(() => {
  const counts = new Array(STAGE_COLORS.length).fill(0)
  for (const l of lists.value) {
    const stage = l.last_review_date == null ? 0 : Math.max(1, l.ebbinghaus_stage ?? 0)
    counts[Math.min(stage, counts.length - 1)]++
  }
  return counts
})

function cellStyle(l: ListSummaryDto) {
  const stage = l.last_review_date == null ? 0 : Math.max(1, l.ebbinghaus_stage ?? 0)
  return {
    background: STAGE_COLORS[Math.min(stage, STAGE_COLORS.length - 1)],
    // brighter foreground on the darkest cells
    color: stage >= 5 ? 'var(--cet-brand-fg)' : 'var(--cet-text)',
  }
}

function cellTitle(l: ListSummaryDto) {
  const stage = l.last_review_date == null ? 0 : (l.ebbinghaus_stage ?? 0)
  const parts = [
    `List ${l.list_no}`,
    `阶段 ${STAGE_LABELS[Math.min(stage, STAGE_LABELS.length - 1)]}`,
    l.last_review_date ? `上次 ${l.last_review_date}` : '未复习',
    l.recent_forget_rate == null ? '' : `近期遗忘 ${Math.round(l.recent_forget_rate * 100)}%`,
    l.due ? '今日到期' : `${l.days_until_due}天后`,
  ]
  return parts.filter(Boolean).join(' · ')
}

function jumpToList(list_no: number) {
  // HomeView is now at /typing. Its own route.query watcher does a full
  // reload on change, so just changing the hash is enough.
  window.location.href = `${appBase}#/typing?list=${list_no}`
}

function askAgent(list_no: number) {
  const q = `讲讲 List ${list_no} 里我记不住的词`
  window.location.href = `${appBase}#/?ask=${encodeURIComponent(q)}`
}
</script>

<template>
  <TopNav active="progress" @level-change="onLevelChange" />
  <div class="progress-wrap">
    <main class="progress-page">
      <LearningDesk :key="book" :level="book" @fallback="loadDetails" @refresh="detailsLoaded && refetchAll()">
        <section v-if="adventures.recent || harbor" class="lr-panel">
          <div class="lr-row"><h3>游戏进度</h3></div>
          <div v-if="adventures.recent" class="lr-row lr-entry">
            <div class="lr-slot">
              <strong>{{ adventures.recent.game.title }}</strong>
              <span v-if="adventures.recent.run && !adventures.recent.run.ending" class="lr-note"> · 第 {{ adventures.recent.run.current + 1 }} 关</span>
            </div>
            <a class="harbor-progress" :href="`${appBase}#/games/${adventures.recent.game.id}`"
               :aria-label="(adventures.recent.run?.ending ? '回顾故事' : '继续游戏') + ' · ' + adventures.recent.game.title">
              {{ adventures.recent.run?.ending ? '回顾故事' : '继续游戏' }}
            </a>
          </div>
          <div v-if="harbor" class="lr-row lr-entry">
            <div class="lr-slot">
              <strong>雾港音乐节</strong>
              <span class="lr-note"> · 第 {{ harbor.round }} 轮</span>
            </div>
            <a class="harbor-progress" :href="`${appBase}#/games/harbor`"
               :aria-label="harbor.page === 'final' ? '回顾演出 · 雾港音乐节' : '继续游戏 · 雾港音乐节'">{{ harbor.page === 'final' ? '回顾演出' : '继续游戏' }}</a>
          </div>
        </section>
      </LearningDesk>
      <div class="lr-archive-head">
        <h2>专项记录与报告</h2>
        <RouterLink class="letter-link" to="/exam-letter?from=progress">
          <RhineIcon name="mail" />
          考前寄语
        </RouterLink>
      </div>

    <p v-if="fetchError" class="progress-fetch-error" role="status">{{ fetchError }}</p>

    <details class="lr-archive" @toggle="loadDetails">
      <summary>考试报告 · 分项依据</summary>
    <ScorePredictionCard v-if="detailsLoaded"
      :level="book"
      :prediction="prediction"
      :loading="predictionLoading"
      :failed="predictionError"
    />

    </details>
    <details class="lr-archive" @toggle="loadDetails">
      <summary>词汇与练习记录</summary>
    <section class="kpi-row">
      <div class="kpi" v-for="k in kpiCards" :key="k.label">
        <div class="kpi-value">{{ k.value }}</div>
        <div class="kpi-label">{{ k.label }}</div>
        <div v-if="k.hint" class="kpi-hint">{{ k.hint }}</div>
      </div>
      <div class="kpi" v-if="!kpiCards.length">
        <div class="kpi-value">—</div>
        <div class="kpi-label">{{ loading ? '加载中' : '数据暂不可用' }}</div>
      </div>
    </section>

    <ProgressOrbit v-if="detailsLoaded" :metrics="orbitMetrics" :loading="loading" />

    <section id="progress-trend" class="card" tabindex="-1">
      <div class="card-head">
        <h2>词汇复习趋势</h2>
        <div class="range-tabs">
          <button
            type="button"
            :class="{ active: activityRange === 7 }"
            @click="setActivityRange(7)"
          >7 天</button>
          <button
            type="button"
            :class="{ active: activityRange === 30 }"
            @click="setActivityRange(30)"
          >30 天</button>
        </div>
      </div>
      <div class="activity-summary">
        <span>{{ activitySummary.total }} 次复习</span>
        <span>·</span>
        <span>{{ activitySummary.daysActive }} 天活跃</span>
        <span>·</span>
        <span>平均遗忘率 {{ activitySummary.rate }}</span>
      </div>
      <svg v-if="activity.length" class="activity-chart" :viewBox="`0 0 ${CHART_W} ${CHART_H}`" role="img" aria-label="复习趋势">
        <!-- horizontal grid lines at 0/50/100% of max -->
        <line v-for="frac in [0, 0.5, 1]" :key="frac"
              :x1="CHART_PAD_L" :x2="CHART_W - CHART_PAD_R"
              :y1="CHART_PAD_T + frac * chartInnerH"
              :y2="CHART_PAD_T + frac * chartInnerH"
              class="grid-line" />
        <!-- daily bar for reviewed count -->
        <rect v-for="(p, i) in activity" :key="`bar-${i}`"
              :x="xAt(i) - barW / 2"
              :y="yForCount(p.reviewed)"
              :width="barW"
              :height="Math.max(0, chartInnerH - (yForCount(p.reviewed) - CHART_PAD_T))"
              class="bar" rx="3"
              :class="{ empty: p.reviewed === 0 }">
          <title>{{ p.date }} · {{ p.reviewed }} 次 · 遗忘 {{ p.forgot }}</title>
        </rect>
        <!-- forget-rate line (overlay, 0-100% of chartInnerH) -->
        <path :d="rateLinePath" class="rate-line" />
        <!-- forget-rate dots -->
        <template v-for="(p, i) in activity" :key="`dot-${i}`">
          <circle
            v-if="p.forget_rate != null"
            :cx="xAt(i)"
            :cy="yForRate(p.forget_rate) ?? 0"
            r="2.5"
            class="rate-dot"
          />
        </template>
        <!-- date ticks -->
        <text v-for="t in dateTicks" :key="t.label"
              :x="t.x" :y="CHART_H - 8"
              class="tick-label" text-anchor="middle">{{ t.label }}</text>
        <!-- axis labels -->
        <text :x="8" :y="CHART_PAD_T + 4" class="axis-label">复习量</text>
        <text :x="CHART_W - 8" :y="CHART_PAD_T + 4" class="axis-label" text-anchor="end">遗忘率</text>
      </svg>
      <div v-else class="empty">还没有复习数据。</div>
      <div class="chart-legend">
        <span class="legend-item"><span class="legend-bar"></span>每日复习量</span>
        <span class="legend-item"><span class="legend-line"></span>当日遗忘率</span>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>具体错词</h2>
        <span class="card-sub">近 5 次复习内错 ≥ 3 次的词</span>
      </div>
      <div v-if="struggling.length" class="word-grid">
        <button v-for="w in struggling" :key="w.word_id" class="word-chip" @click="jumpToWord(w)" :title="`L${w.list_no} · 累计 ${w.forget_num}/${w.total_num} 忘`">
          <span class="word-en">{{ w.en }}</span>
          <span class="word-history">
            <span v-for="(bit, i) in w.recent_history.split('')" :key="i" :class="['bit', bit === '1' ? 'ok' : 'bad']">{{ bit === '1' ? '✓' : '✗' }}</span>
          </span>
          <span class="word-zh">{{ w.zh }}</span>
          <span class="word-meta">L{{ w.list_no }}</span>
        </button>
      </div>
      <div v-else class="empty">暂无高频错词。</div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>最近 10 条练习</h2>
        <div class="mod-tabs">
          <button v-for="m in [{ id: 'all', label: '全部' }, { id: 'writing', label: '作文' }, { id: 'listening', label: '听力' }, { id: 'reading', label: '阅读' }, { id: 'speaking', label: '口语' }] as const"
                  :key="m.id"
                  type="button"
                  :class="{ active: sessionModule === m.id }"
                  @click="setSessionModule(m.id)">{{ m.label }}</button>
        </div>
      </div>
      <div v-if="sessions.length" class="session-list">
        <a v-for="s in sessions" :key="s.id" class="session-row" :href="sessionRoute(s.module)">
          <span class="session-tag" :class="`tag-${s.module}`">{{ sessionLabel(s.module) }}</span>
          <span class="session-score">
            <template v-if="s.module === 'writing'">{{ s.score ?? '—' }}/15</template>
            <template v-else>{{ s.score == null ? '—' : Math.round(s.score) + '%' }}</template>
          </span>
          <span class="session-meta">
            <template v-if="s.module === 'writing' && s.meta">
              {{ s.meta.level }}
              <template v-if="s.meta.dimensions">
                · 5 维: {{ Math.round(s.meta.dimensions.content_relevance) }}/{{ Math.round(s.meta.dimensions.structure_logic) }}/{{ Math.round(s.meta.dimensions.vocabulary_richness) }}/{{ Math.round(s.meta.dimensions.grammar_accuracy) }}/{{ Math.round(s.meta.dimensions.coherence) }}
              </template>
            </template>
            <template v-else-if="s.module === 'listening' && s.meta">
              {{ book === 'cet6' ? '六级' : '四级' }}听力 ·
              {{ s.meta.source === 'ai' ? 'AI 练习' : '真题练习' }} ·
              {{ s.meta.script_viewed ? '辅助练习' : '听音作答' }}
            </template>
            <template v-else-if="s.module === 'reading' && s.meta">
              {{ book === 'cet6' ? '六级' : '四级' }}阅读 · {{ readingNames[s.meta.exercise_type] || '阅读练习' }}
            </template>
            <template v-else-if="s.module === 'speaking' && s.meta">
              {{ book === 'cet6' ? '六级' : '四级' }}口语 · {{ s.meta.title }}<template v-if="s.meta.turns != null"> · {{ s.meta.turns }} 轮对话</template>
            </template>
          </span>
          <span class="session-when">{{ formatWhen(s.ended_at) }}</span>
        </a>
      </div>
      <div v-else class="empty">
        <template v-if="sessionModule === 'all'">暂无练习记录。</template>
        <template v-else>暂无{{ sessionLabel(sessionModule) }}练习记录。</template>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>今日队列</h2>
      </div>
      <div v-if="today && today.lists.length" class="chip-row">
        <button
          v-for="l in today.lists"
          :key="l.list_no"
          class="chip"
          :class="{ 'chip-new': l.hit_reason === 'new' }"
          @click="jumpToList(l.list_no)"
          :title="`复习 List ${l.list_no}`"
        >
          <span class="chip-title">L{{ l.list_no }}</span>
          <span class="chip-reason">{{ l.hit_reason === 'new' ? '未学' : `阶段 ${l.ebbinghaus_stage}` }}</span>
        </button>
      </div>
      <div v-else-if="today" class="empty">今日无待复习内容。</div>
      <div v-else class="empty">加载中…</div>
    </section>

    <section id="progress-heatmap" class="card" tabindex="-1">
      <div class="card-head">
        <h2>记忆热力图</h2>
      </div>
      <div class="legend">
        <span v-for="(c, i) in STAGE_COLORS" :key="i" class="legend-item">
          <span class="legend-swatch" :style="{ background: c }"></span>
          <span class="legend-label">{{ STAGE_LABELS[i] }}</span>
          <span class="legend-count">({{ stageDistribution[i] }})</span>
        </span>
      </div>
      <div class="heatmap">
        <button
          v-for="l in lists"
          :key="l.list_no"
          class="cell"
          :class="{ 'cell-due': l.due }"
          :style="cellStyle(l)"
          :title="cellTitle(l)"
          @click="jumpToList(l.list_no)"
        >{{ l.list_no }}</button>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>建议回看的词表</h2>
        <span class="card-sub">至少记录 5 个词 · 按近期遗忘率列出前 5 组</span>
      </div>
      <div v-if="weakLists.length" class="weak-table">
        <div class="weak-row weak-head">
          <span>List</span><span>近期遗忘</span><span>累计遗忘</span><span>阶段</span><span>上次</span><span></span>
        </div>
        <div class="weak-row" v-for="l in weakLists" :key="l.list_no">
          <span class="weak-cell weak-list">L{{ l.list_no }}</span>
          <span class="weak-cell weak-forget">{{ Math.round((l.recent_forget_rate ?? 0) * 100) }}%</span>
          <span class="weak-cell">{{ l.avg_forget_rate == null ? '—' : Math.round(l.avg_forget_rate * 100) + '%' }}</span>
          <span class="weak-cell">{{ STAGE_LABELS[Math.min(l.ebbinghaus_stage ?? 0, STAGE_LABELS.length - 1)] }}</span>
          <span class="weak-cell">{{ l.last_review_date ?? '—' }}</span>
          <div class="weak-actions">
            <button class="weak-cta" @click="jumpToList(l.list_no)">去复习</button>
            <button class="weak-cta weak-cta-ghost" @click="askAgent(l.list_no)" title="讲解这组错词">问 AI</button>
          </div>
        </div>
      </div>
      <div v-else class="empty">暂无满足条件的词表。</div>
    </section>
    </details>
    </main>
  </div>
</template>

<style scoped>
.progress-wrap {
  background: var(--cet-body-bg);
  min-height: calc(100vh - var(--cet-nav-h));
  color: var(--cet-text);
  font-family: var(--cet-font);
}
.progress-page {
  --progress-stage-0: #f1f4f8;
  --progress-stage-1: #e8f0fb;
  --progress-stage-2: #dce8f8;
  --progress-stage-3: #cbdef5;
  --progress-stage-4: #adc9ed;
  --progress-stage-5: #3d70ba;
  --progress-stage-6: #2d5591;
  --progress-shadow: rgb(56 87 135 / 9%);
  --progress-light: #ffffff;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  max-width: 1000px;
  margin: 0 auto;
  padding: 24px 20px 60px;
}
.page-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  margin-bottom: 24px;
}
.progress-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.letter-link {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 7px 16px 7px 10px;
  border-radius: 12px;
  color: var(--cet-brand-fg);
  background: var(--cet-brand);
  font-weight: 600;
  text-decoration: none;
}
.letter-link:hover { background: var(--cet-brand-deep); }
.progress-fetch-error { color: var(--cet-text); font-size: 16px; line-height: 1.6; }
#progress-trend, #progress-heatmap { scroll-margin-top: calc(var(--cet-nav-h, 70px) + 24px); }
.page-head h1 {
  margin: 0;
  font-size: 26px;
  color: var(--cet-ink);
  font-weight: 700;
}
.page-head .sub {
  margin: 6px 0 0;
  color: var(--cet-muted);
  font-size: 13px;
}
.refresh-btn {
  padding: 6px 14px;
  border-radius: 6px;
  border: 1px solid var(--cet-line);
  background: var(--cet-surface);
  color: var(--cet-text);
  font-size: 13px;
  cursor: pointer;
}
.refresh-btn:hover { border-color: var(--cet-brand); color: var(--cet-brand); }
.refresh-btn:disabled { opacity: 0.5; cursor: default; }

.kpi-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin-bottom: 20px;
}
.kpi {
  background: var(--cet-card-bg);
  border: 1px solid var(--cet-card-border);
  border-radius: 10px;
  padding: 16px 18px;
}
.kpi-value {
  font-size: 26px;
  font-weight: 700;
  color: var(--cet-ink);
  line-height: 1.1;
}
.kpi-label {
  margin-top: 6px;
  font-size: 13px;
  color: var(--cet-text);
}
.kpi-hint {
  margin-top: 2px;
  font-size: 11px;
  color: var(--cet-muted);
}

.card {
  background: var(--cet-card-bg);
  border: 1px solid var(--cet-card-border);
  border-radius: 10px;
  padding: 16px 18px;
  margin-bottom: 16px;
}
.card-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 12px;
}
.card-head h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--cet-ink);
}
.card-sub { font-size: 12px; color: var(--cet-muted); }
.empty { color: var(--cet-muted); font-size: 13px; padding: 8px 0; }

.chip-row { display: flex; flex-wrap: wrap; gap: 8px; }
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 20px;
  border: 1px solid var(--cet-line);
  background: var(--cet-surface);
  color: var(--cet-text);
  font-size: 12px;
  cursor: pointer;
}
.chip:hover { border-color: var(--cet-brand); color: var(--cet-brand); }
.chip-new {
  background: var(--cet-brand-tint);
  border-color: var(--cet-brand-tint-2);
  color: var(--cet-brand-deep);
}
.chip-title { font-weight: 600; }
.chip-reason { opacity: 0.8; }

.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 16px;
  font-size: 11px;
  color: var(--cet-muted);
  margin-bottom: 12px;
}
.legend-item { display: inline-flex; align-items: center; gap: 4px; }
.legend-swatch {
  display: inline-block;
  width: 12px;
  height: 12px;
  border-radius: 3px;
  border: 1px solid var(--cet-line);
}
.legend-count { opacity: 0.7; }

.heatmap {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(38px, 1fr));
  gap: 4px;
}
.cell {
  aspect-ratio: 1 / 1;
  border-radius: 4px;
  border: 1px solid transparent;
  font-size: 11px;
  cursor: pointer;
  color: inherit;
  padding: 0;
  transition: transform 0.05s, box-shadow 0.05s;
}
.cell:hover {
  transform: scale(1.15);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
  z-index: 1;
  position: relative;
}
.cell-due {
  outline: 2px solid var(--cet-brand);
  outline-offset: -1px;
}

.weak-table { display: flex; flex-direction: column; gap: 6px; overflow-x: auto; }
.weak-row {
  display: grid;
  grid-template-columns: 60px 100px 100px 80px 1fr 160px;
  align-items: center;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--cet-surface-2);
  font-size: 13px;
}
.weak-actions {
  display: flex;
  gap: 6px;
  justify-self: end;
}
.weak-head {
  background: transparent;
  color: var(--cet-muted);
  font-size: 11px;
  padding: 0 10px;
}
.weak-list { font-weight: 600; color: var(--cet-ink); }
.weak-forget { color: var(--cet-verdict-bad-fg); font-weight: 600; }
.weak-cell { color: var(--cet-text); }
.weak-cta {
  padding: 4px 10px;
  font-size: 12px;
  border-radius: 4px;
  border: 1px solid var(--cet-brand);
  background: transparent;
  color: var(--cet-brand);
  cursor: pointer;
  justify-self: end;
}
.weak-cta:hover { background: var(--cet-brand-tint); }
.weak-cta-ghost {
  border-color: var(--cet-line);
  color: var(--cet-muted);
}
.weak-cta-ghost:hover {
  border-color: var(--cet-brand);
  color: var(--cet-brand);
  background: transparent;
}

/* Activity chart */
.range-tabs, .mod-tabs {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  background: var(--cet-surface-2);
  border-radius: 6px;
}
.range-tabs button, .mod-tabs button {
  padding: 3px 10px;
  font-size: 11.5px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--cet-muted);
  cursor: pointer;
  font-family: inherit;
}
.range-tabs button.active, .mod-tabs button.active {
  background: var(--cet-card-bg);
  color: var(--cet-ink);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
}
.activity-summary {
  display: flex;
  gap: 6px;
  color: var(--cet-muted);
  font-size: 12px;
  margin-bottom: 10px;
}
.activity-chart {
  width: 100%;
  height: auto;
  display: block;
}
.grid-line { stroke: var(--cet-line); stroke-dasharray: 2 3; opacity: 0.5; }
.bar { fill: var(--cet-brand-tint-2); }
.bar.empty { fill: var(--cet-surface-2); }
.bar:hover { fill: var(--cet-brand); }
.rate-line { fill: none; stroke: var(--cet-verdict-bad-fg); stroke-width: 1.5; opacity: 0.85; }
.rate-dot { fill: var(--cet-verdict-bad-fg); }
.tick-label { fill: var(--cet-muted); font-size: 10px; font-family: var(--cet-font); }
.axis-label { fill: var(--cet-muted); font-size: 10px; font-family: var(--cet-font); }
.chart-legend {
  display: flex;
  gap: 16px;
  margin-top: 8px;
  font-size: 11px;
  color: var(--cet-muted);
}
.chart-legend .legend-item { display: inline-flex; align-items: center; gap: 6px; }
.chart-legend .legend-bar {
  display: inline-block;
  width: 10px;
  height: 10px;
  background: var(--cet-brand-tint-2);
  border-radius: 2px;
}
.chart-legend .legend-line {
  display: inline-block;
  width: 14px;
  height: 2px;
  background: var(--cet-verdict-bad-fg);
}

/* Struggling word grid */
.word-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 8px;
}
.word-chip {
  display: grid;
  grid-template-columns: 1fr auto;
  grid-template-rows: auto auto;
  gap: 2px 8px;
  padding: 10px 12px;
  border: 1px solid var(--cet-line);
  border-radius: 8px;
  background: var(--cet-surface);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;
  font-family: inherit;
}
.word-chip:hover { border-color: var(--cet-brand); background: var(--cet-brand-tint); }
.word-en { color: var(--cet-ink); font-weight: 600; font-size: 14px; }
.word-history {
  justify-self: end;
  display: inline-flex;
  gap: 2px;
  font-size: 10px;
}
.word-history .bit { display: inline-block; width: 12px; text-align: center; }
.word-history .bit.ok { color: var(--cet-brand); opacity: 0.6; }
.word-history .bit.bad { color: var(--cet-verdict-bad-fg); font-weight: 700; }
.word-zh { grid-column: 1 / 2; color: var(--cet-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.word-meta { grid-column: 2 / 3; align-self: end; color: var(--cet-muted); font-size: 10px; }

/* Session list */
.session-list { display: flex; flex-direction: column; gap: 6px; }
.session-row {
  display: grid;
  grid-template-columns: 56px 70px 1fr 90px;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--cet-surface-2);
  color: var(--cet-text);
  text-decoration: none;
  font-size: 13px;
  transition: background 0.12s;
}
.session-row:hover { background: var(--cet-brand-tint); }
.session-tag {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 10px;
  font-size: 11px;
  font-weight: 600;
  text-align: center;
}
.session-tag.tag-writing { background: var(--cet-brand-tint); color: var(--cet-brand-deep); }
.session-tag:is(.tag-listening, .tag-reading) { background: var(--cet-hint-bg); color: var(--cet-hint-fg); }
.session-tag.tag-speaking { background: var(--cet-verdict-ok-bg); color: var(--cet-verdict-ok-fg); }
.session-score { color: var(--cet-ink); font-weight: 600; font-variant-numeric: tabular-nums; }
.session-meta { color: var(--cet-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.session-when { color: var(--cet-muted); font-size: 11px; text-align: right; }

@media (max-width: 700px) {
  .kpi-row { grid-template-columns: repeat(2, 1fr); }
  .weak-row { grid-template-columns: 44px 60px 60px 50px 1fr 130px; min-width: 520px; font-size: 12px; }
  .cell { font-size: 10px; }
  .session-row { grid-template-columns: 48px 60px 1fr 70px; font-size: 12px; gap: 8px; padding: 8px 10px; }
  .word-grid { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
}

#app .progress-wrap .progress-page { max-width: 1120px; padding: 32px 24px 64px; font-size: 16px; }
#app .progress-page .page-head { align-items: center; gap: 24px; margin-bottom: 28px; }
#app .progress-page .page-head h1 { font-size: 32px; font-weight: 500; letter-spacing: -.02em; }
#app .progress-page .page-head .sub { font-size: 16px; margin-top: 12px; }
#app .progress-page .refresh-btn { min-height: 44px; padding: 8px 18px; font: inherit; border-color: var(--cet-card-border); border-radius: 12px; background: var(--cet-card-bg); box-shadow: 0 2px 4px var(--progress-shadow); }
#app .progress-page .kpi-row { gap: 16px; margin-bottom: 24px; grid-template-columns: repeat(4, minmax(0, 1fr)); }
#app .progress-page .kpi { border-radius: 18px; padding: 24px; background: linear-gradient(145deg, var(--cet-card-bg), var(--cet-body-bg)); border-color: var(--cet-card-border); box-shadow: inset 0 1px 0 var(--progress-light); }
#app .progress-page .kpi-value { font-family: var(--cet-serif); font-size: 44px; letter-spacing: -.025em; font-weight: 400; font-variant-numeric: tabular-nums; }
#app .progress-page .kpi-label { font-size: 16px; margin-top: 12px; }
#app .progress-page .kpi-hint { font-size: 14px; margin-top: 6px; line-height: 1.6; }
#app .progress-page .card { border-radius: 20px; border-color: var(--cet-card-border); padding: 28px; margin-bottom: 24px; box-shadow: 0 6px 24px -14px var(--progress-shadow); }
#app .progress-page .card-head { gap: 16px; flex-wrap: wrap; align-items: center; margin-bottom: 24px; }
#app .progress-page .card-head h2 { font-size: 22px; font-weight: 500; }
#app .progress-page :is(.card-sub, .empty, .chip, .weak-row, .weak-cta, .activity-summary, .session-row, .word-zh, .range-tabs button, .mod-tabs button) { font-size: 16px; }
#app .progress-page .empty { padding: 24px 0; text-wrap: pretty; }
#app .progress-page .activity-summary { flex-wrap: wrap; gap: 8px; margin-bottom: 24px; }
#app .progress-page .activity-chart { margin-top: 12px; }
#app .progress-page .bar { fill: var(--progress-stage-4); }
#app .progress-page .bar.empty { fill: var(--progress-stage-0); }
#app .progress-page .rate-line { stroke-width: 2; }
#app .progress-page :is(.chart-legend, .legend) { font-size: 14px; gap: 12px 20px; }
#app .progress-page .chart-legend { margin-top: 20px; }
#app .progress-page :is(.range-tabs, .mod-tabs) { padding: 4px; gap: 4px; border: 1px solid var(--cet-card-border); border-radius: 12px; }
#app .progress-page :is(.range-tabs, .mod-tabs) button { min-height: 40px; padding: 8px 12px; border-radius: 8px; }
#app .progress-page :is(.range-tabs, .mod-tabs) button.active { color: var(--cet-brand); background: var(--cet-card-bg); box-shadow: 0 1px 4px var(--progress-shadow); }
#app .progress-page .word-grid { gap: 12px; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); }
#app .progress-page .word-chip { padding: 16px; gap: 8px; border-radius: 12px; border-color: var(--cet-card-border); background: var(--cet-card-bg); }
#app .progress-page .word-en { font: 400 28px/1.2 var(--cet-serif); }
#app .progress-page .word-history { align-items: center; font-size: 13px; }
#app .progress-page .word-zh { line-height: 1.6; white-space: normal; }
#app .progress-page .word-meta { font-size: 14px; }
#app .progress-page .session-list { gap: 8px; }
#app .progress-page .session-row { padding: 16px; grid-template-columns: 64px 88px minmax(0, 1fr) 110px; border: 1px solid var(--cet-card-border); border-radius: 12px; background: var(--cet-card-bg); }
#app .progress-page .session-tag { font-size: 14px; font-weight: 500; padding: 6px 8px; border-radius: 8px; }
#app .progress-page .session-tag.tag-writing { color: var(--cet-brand); background: var(--progress-stage-1); }
#app .progress-page .session-tag:is(.tag-listening, .tag-reading) { color: var(--cet-ink); background: var(--cet-surface-2); }
#app .progress-page .session-tag.tag-speaking { color: var(--cet-brand); background: var(--progress-stage-2); }
#app .progress-page .session-meta { font-size: 16px; line-height: 1.6; }
#app .progress-page .session-when { font-size: 14px; }
#app .progress-page .chip { min-height: 44px; border-radius: 10px; border-color: var(--cet-card-border); padding: 10px 16px; }
#app .progress-page .chip-new { background: var(--progress-stage-1); color: var(--cet-brand); }
#app .progress-page .heatmap { gap: 8px; grid-template-columns: repeat(auto-fill, minmax(44px, 1fr)); }
#app .progress-page .cell { font-size: 16px; border-radius: 8px; box-shadow: inset 0 1px 0 color-mix(in srgb, var(--progress-light) 65%, transparent); transition: transform 160ms cubic-bezier(.23, 1, .32, 1); }
#app .progress-page .cell:hover { transform: none; }
#app .progress-page .weak-row { grid-template-columns: 64px 100px 100px 80px minmax(100px, 1fr) 190px; min-width: 720px; padding: 14px 12px; border-radius: 10px; }
#app .progress-page .weak-head { color: var(--cet-muted); font-size: 14px; }
#app .progress-page .weak-cta { min-height: 40px; padding: 8px 12px; border-radius: 9px; }
#app .progress-page :is(button, a) { transition: transform 160ms cubic-bezier(.23, 1, .32, 1); }
#app .progress-page button:active { transform: scale(.98); }
#app .progress-page :is(button, a):focus-visible { outline: 2px solid var(--cet-brand); outline-offset: 3px; }
@media (hover: hover) and (pointer: fine) {
  #app .progress-page .cell:hover { transform: translateY(-2px); }
  #app .progress-page .word-chip:hover, #app .progress-page .session-row:hover { background: var(--progress-stage-1); border-color: var(--progress-stage-3); }
}
@media (max-width: 700px) {
  #app .progress-wrap .progress-page { padding: 24px 16px 40px; }
  #app .progress-page .kpi-row { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  #app .progress-page .kpi { padding: 20px 16px; }
  #app .progress-page .kpi-value { font-size: 36px; }
  #app .progress-page .card { padding: 20px 16px; }
  #app .progress-page .word-grid { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
  #app .progress-page .session-row { grid-template-columns: 64px minmax(0, 1fr) auto; gap: 8px 12px; }
  #app .progress-page .session-meta { grid-column: 1 / -1; grid-row: 2; white-space: normal; }
  #app .progress-page .session-when { grid-column: 3; grid-row: 1; }
}
@media (prefers-reduced-motion: reduce) {
  #app .progress-page :is(button, a) { transition: none; }
  #app .progress-page .cell:hover, #app .progress-page button:active { transform: none; }
}
</style>
