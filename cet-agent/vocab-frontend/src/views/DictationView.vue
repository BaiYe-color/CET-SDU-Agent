<script setup lang="ts">
import { vocabularyPrompt, vocabularyReview } from '@/utils/vocabularyTeaching'
import { trackLearning } from '@/utils/learningTrail'
import { activityKey, trainingQuery } from '@/utils/trainingTarget'
import { onMounted, onUnmounted, reactive, ref, nextTick, computed } from 'vue'
import TopNav from '@/components/TopNav.vue'
import VocabTabs from '@/components/VocabTabs.vue'
import {
  fetchList as apiFetchList,
  fetchLists as apiFetchLists,
  submitReviewByEn,
  submitListReview as apiSubmitListReview,
  setReviewFlag,
  type ListSummaryDto,
} from '@/api/vocab'
import { bookFromLevel, currentBook, getListNo, setListNo, type Book } from '@/composables/vocabSession'

type Direction = 'en_to_zh' | 'zh_to_en'
type Status = 'loading' | 'question' | 'judging' | 'result' | 'done'
type Mode = 'en_to_zh' | 'zh_to_en_hint' | 'zh_to_en_full' | 'mixed'

const MODE_LABELS: Record<Mode, string> = {
  en_to_zh: '英→中',
  zh_to_en_hint: '中→英 · 提示',
  zh_to_en_full: '中→英',
  mixed: '混合',
}

interface Question {
  id: number
  activity: string
  en: string
  zh: string        // short (first meaning) — used for display
  zhFull: string    // raw multi-POS string from wordlist — used for local match
  direction: Direction
  hintMode: boolean
  hintPrefix: string
}

interface JudgeResult {
  correct: boolean
  reason: string
  correctAnswer: string
}

const createRound = (book: Book) => reactive({
  status: 'loading' as Status,
  book,
  level: book === 'cet6' ? 'CET-6' : 'CET-4',
  mastered: false,
  request: 0,
  mode: 'zh_to_en_hint' as Mode,
  words: [] as { id:number; en: string; zh: string; zhFull: string }[],
  cursor: 0,
  sessionSize: 20,
  q: null as Question | null,
  userAnswer: '',
  result: null as JudgeResult | null,
  right: 0,
  total: 0,
  errorMsg: '',
  listNo: getListNo(book),
  lists: [] as ListSummaryDto[],
  listReviewMsg: '',
})

type Round = ReturnType<typeof createRound>
const current = ref(createRound(currentBook()))
const target = trainingQuery()
const targetBook = current.value.book
const rounds = new Map<Book, Round>([[current.value.book, current.value]])

const inputRef = ref<HTMLInputElement | null>(null)

const displayPrompt = computed(() => {
  if (!current.value.q) return ''
  return current.value.q.direction === 'en_to_zh' ? current.value.q.en : current.value.q.zh
})

const dictationCue = computed(() => {
  const { q, status, result, cursor, userAnswer } = current.value
  if (!q) return ''
  const exercise = q.direction === 'en_to_zh' ? 'meaning' : 'spelling'
  if (status === 'question' || status === 'judging') {
    return vocabularyPrompt({ text: displayPrompt.value, exercise, prefix: q.hintPrefix, index: cursor })
  }
  if (status !== 'result' || !result) return ''
  return vocabularyReview({
    word: q.en, meaning: q.zhFull, exercise, index: cursor, assisted: q.hintMode,
    attempt: exercise === 'spelling' ? q.hintPrefix + userAnswer.trim() : undefined,
  })
})

const directionLabel = computed(() => {
  if (!current.value.q) return ''
  return current.value.q.direction === 'en_to_zh' ? '英 → 中' : '中 → 英'
})

const answerLabel = computed(() => {
  if (current.value.q?.direction === 'en_to_zh') return '中文释义'
  if (current.value.q?.hintMode) return `补全英文单词，已给出前缀 ${current.value.q.hintPrefix}`
  return '英文单词'
})

const currentNumber = computed(() => Math.min(current.value.cursor + 1, current.value.words.length))
const hasAnswer = computed(() => !!current.value.userAnswer.trim())

const scoreText = computed(() => `${current.value.right} / ${current.value.total}`)

function shuffle<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

async function startRound(state: Round) {
  try {
    state.lists = await apiFetchLists(state.book)
    if (!state.lists.some((l) => l.list_no === state.listNo)) {
      state.listNo = state.lists[0]?.list_no ?? 1
    }
  } catch (e: any) {
    state.lists = []
    state.errorMsg = `加载 list 目录失败: ${e.message || e}`
  }
  await loadWords(state)
}

async function loadWords(state: Round) {
  const request = ++state.request
  state.q = null
  state.words = []
  state.right = state.total = state.cursor = 0
  state.status = 'loading'
  state.errorMsg = ''
  state.listReviewMsg = ''
  try {
    const words = await apiFetchList(state.book, state.listNo)
    if (request !== state.request) return
    if (!words.length) throw new Error('该 list 为空')
    const mapped = words.map((w) => ({ id:w.id, en: w.en, zh: w.zh, zhFull: w.zh_full || w.zh }))
    const pool = shuffle(mapped.slice())
    if (state.book === targetBook && target.has('word')) {
      const exact = target.get('word')!.trim().toLowerCase()
      const i = pool.findIndex(w => w.en.toLowerCase() === exact || String(w.id) === exact)
      if (i >= 0) pool.unshift(...pool.splice(i, 1))
      else state.errorMsg = '目标词不在当前可练习的词表中，已切换到常规练习。'
      target.delete('word')
    }
    state.words = pool.slice(0, Math.min(state.sessionSize, pool.length))
    buildQuestion(state)
  } catch (e: any) {
    if (request !== state.request) return
    state.errorMsg = `加载 List ${state.listNo} 失败: ${e.message || e}`
    state.status = 'question'
  }
}

async function reportListDone(state: Round) {
  const request = state.request
  try {
    const r = await apiSubmitListReview(state.book, state.listNo)
    if (request !== state.request) return
    const pct = Math.round(r.session_rate * 100)
    state.listReviewMsg = `本轮记忆率 ${pct}%，进入阶段 ${r.ebbinghaus_stage}，下次复习 ${r.days_until_due} 天后 (${r.next_due_date})`
  } catch (e: any) {
    console.warn('[dictation] submitListReview failed:', e)
  }
}

async function setList(n: number) {
  const state = current.value
  if (n === state.listNo) return
  state.listNo = n
  setListNo(state.book, n)
  await loadWords(state)
}

function pickShape(state: Round): { direction: Direction; wantsHint: boolean } {
  const m = state.mode
  if (m === 'en_to_zh') return { direction: 'en_to_zh', wantsHint: false }
  if (m === 'zh_to_en_hint') return { direction: 'zh_to_en', wantsHint: true }
  if (m === 'zh_to_en_full') return { direction: 'zh_to_en', wantsHint: false }
  // mixed: uniform across the three primary shapes
  const r = Math.random()
  if (r < 1 / 3) return { direction: 'en_to_zh', wantsHint: false }
  if (r < 2 / 3) return { direction: 'zh_to_en', wantsHint: true }
  return { direction: 'zh_to_en', wantsHint: false }
}

function buildQuestion(state: Round) {
  if (state.cursor >= state.words.length) {
    state.status = 'done'
    void reportListDone(state)
    return
  }
  const { id, en, zh, zhFull } = state.words[state.cursor]
  const { direction, wantsHint } = pickShape(state)
  let hintMode = false
  let hintPrefix = ''
  if (direction === 'zh_to_en' && wantsHint && en.length >= 3) {
    hintMode = true
    hintPrefix = en.slice(0, en.length >= 4 ? 2 : 1).toLowerCase()
  }
  state.q = { id, activity: activityKey(), en, zh, zhFull, direction, hintMode, hintPrefix }
  state.userAnswer = ''
  state.result = null
  state.status = 'question'
  state.mastered = false
  nextTick(() => { if (state === current.value) inputRef.value?.focus() })
}

async function submit() {
  const state = current.value
  if (state.status !== 'question' || !state.q) return
  const q = state.q
  const raw = state.userAnswer.trim()
  if (!raw) return
  state.total++
  // Hint mode: local exact check on the completion (case-insensitive).
  if (q.hintMode) {
    const full = (q.hintPrefix + raw).toLowerCase()
    const target = q.en.toLowerCase()
    const correct = full === target
    if (correct) state.right++
    state.result = {
      correct,
      reason: correct ? '拼写正确' : `应为 ${q.en.slice(q.hintPrefix.length)}`,
      correctAnswer: q.en,
    }
    state.status = 'result'
    recordReview(state.book, q, correct)
    return
  }
  // AI judgment path.
  state.status = 'judging'
  try {
    const res = await fetch('/api/vocab/judge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        direction: q.direction,
        reference_en: q.en,
        reference_zh: q.zh,
        reference_zh_full: q.zhFull,
        answer: raw,
      }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    recordReview(state.book, q, !!data.correct)
    if (state.q !== q) return
    if (data.correct) state.right++
    state.result = {
      correct: !!data.correct,
      reason: data.reason || (data.correct ? '正确' : '不正确'),
      correctAnswer: data.correct_answer,
    }
  } catch (e: any) {
    if (state.q !== q) return
    state.result = {
      correct: false,
      reason: `判分失败: ${e.message || e}`,
      correctAnswer: q.direction === 'en_to_zh' ? q.zh : q.en,
    }
    // Judgment failed — don't record a review; the answer's correctness
    // is unknown and a false "wrong" would poison the ebbinghaus schedule.
  }
  state.status = 'result'
}

function recordReview(book: Book, q: Question, correct: boolean) {
  submitReviewByEn(book, q.en, correct).then(() => {
    trackLearning('dictation','step',book,{
      material_id:q.id,activity_id:q.activity,step:'recall',correct,assisted:q.hintMode,
      mode:q.direction==='en_to_zh'?'en_to_zh':q.hintMode?'zh_to_en_hint':'zh_to_en_full',
      skill:q.direction==='en_to_zh'?'meaning':'spelling',
    })
  }).catch((e) => {
    console.warn('[dictation] recordReview failed:', e)
  })
}

async function markMastered() {
  const state = current.value
  if (!state.q || state.mastered) return
  const { book, q } = state
  try {
    await setReviewFlag({ book, en: state.q.en, flag: 2 })
    trackLearning('dictation','mark',book,{material_id:q.id,mode:'manual'})
    if (state.q === q) state.mastered = true
  } catch (e) {
    console.warn('[dictation] markMastered failed:', e)
  }
}

function next() {
  const state = current.value
  state.cursor++
  buildQuestion(state)
}

function restart() {
  const state = current.value
  loadWords(state)
}

function onLevelChange(lv: 'CET-4' | 'CET-6') {
  const book = bookFromLevel(lv)
  if (current.value.book === book) return
  const previous = rounds.get(book)
  if (previous) current.value = previous
  else {
    const state = createRound(book)
    state.mode = current.value.mode
    rounds.set(book, state)
    current.value = state
    void startRound(state)
  }
  nextTick(() => inputRef.value?.focus())
}

function setMode(m: Mode) {
  const state = current.value
  if (state.mode === m) return
  state.mode = m
  localStorage.setItem('cet-agent-dictation-mode', m)
  loadWords(state)
}

const MODES: Mode[] = ['en_to_zh', 'zh_to_en_hint', 'zh_to_en_full', 'mixed']
function modeLabel(m: Mode): string { return MODE_LABELS[m] }

function isComposing(e: KeyboardEvent) {
  return e.isComposing || e.keyCode === 229
}

function onAnswerEnter(e: KeyboardEvent) {
  if (isComposing(e) || e.repeat) return
  e.preventDefault()
  void submit()
}

function onKey(e: KeyboardEvent) {
  if (current.value.status !== 'result' || isComposing(e) || e.repeat) return
  if (e.key !== 'Enter' && e.key !== ' ') return
  // 关键: 同一个 Enter 键会先在 input 上触发 submit (把状态设为 result),
  // 然后冒泡到 window; 这里若不过滤, next() 会立刻覆盖掉刚显示的 verdict,
  // 用户根本看不到判分结果. e.target 是原始触发元素, disabled 后也不变.
  const t = e.target as HTMLElement | null
  if (t?.closest('input, textarea, select, button, a') || t?.isContentEditable) return
  e.preventDefault()
  next()
}

onMounted(async () => {
  const state = current.value
  const savedMode = localStorage.getItem('cet-agent-dictation-mode') as Mode | null
  if (savedMode && (MODES as string[]).includes(savedMode)) state.mode = savedMode
  const requestedMode = target.get('mode') as Mode | null
  if (requestedMode && MODES.includes(requestedMode)) state.mode = requestedMode
  const list = Number(target.get('list'))
  if (Number.isSafeInteger(list) && list > 0) state.listNo = list
  window.addEventListener('keydown', onKey)
  await startRound(state)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <TopNav active="vocab" @level-change="onLevelChange" />
  <VocabTabs active="dictation" />
  <main class="dictation">
    <div class="dict-subbar">
      <h1 class="dict-title">默写 <span>{{ current.level }} · L{{ current.listNo }}</span></h1>
      <div class="dict-stats">
        <span class="stat"><span class="label">得分</span>{{ scoreText }}</span>
        <span class="stat"><span class="label">进度</span>{{ currentNumber }} / {{ current.words.length || current.sessionSize }}</span>
        <span class="progress-track" aria-hidden="true">
          <span :style="{ transform: `scaleX(${currentNumber / (current.words.length || current.sessionSize)})` }"></span>
        </span>
      </div>
    </div>
    <div class="mode-picker">
      <label class="mode-label" for="dict-list">List</label>
      <select
        id="dict-list"
        class="list-select"
        :value="current.listNo"
        :disabled="current.status === 'loading' || !current.lists.length"
        @change="setList(Number(($event.target as HTMLSelectElement).value))"
      >
        <option v-for="l in current.lists" :key="l.list_no" :value="l.list_no">
          L{{ l.list_no }}{{ l.due ? ' · 到期' : '' }}
        </option>
      </select>
      <span class="mode-label mode-caption" id="dict-mode">题型</span>
      <div class="mode-btns" role="group" aria-labelledby="dict-mode">
        <button
          v-for="m in MODES"
          :key="m"
          class="mode-btn"
          :class="{ active: current.mode === m }"
          :disabled="current.status === 'loading'"
          :aria-pressed="current.mode === m"
          @click="setMode(m)"
          type="button"
        >{{ modeLabel(m) }}</button>
      </div>
    </div>

    <section class="card">
      <div v-if="current.errorMsg" class="error">{{ current.errorMsg }}</div>

      <template v-if="current.status === 'loading'">
        <div class="loading">加载词库中…</div>
      </template>

      <button v-else-if="!current.q && current.errorMsg" class="btn primary" @click="restart">重新加载</button>
      <template v-else-if="current.status === 'done'">
        <h2 class="done-title">List {{ current.listNo }} 完成</h2>
        <p class="done-score">得分 {{ scoreText }}（正确率 {{ Math.round((current.right / Math.max(current.total, 1)) * 100) }}%）</p>
        <p v-if="current.listReviewMsg" class="done-ebbinghaus">{{ current.listReviewMsg }}</p>
        <button class="btn primary" @click="restart">再来一组</button>
      </template>

      <template v-else>
        <div class="direction">
          {{ directionLabel }}
          <span v-if="current.q?.hintMode" class="hint-tag">提示模式</span>
        </div>
        <h2
          id="dict-prompt"
          :key="current.cursor"
          class="prompt"
          :class="{ long: displayPrompt.length > (current.q?.direction === 'en_to_zh' ? 22 : 14) }"
          :lang="current.q?.direction === 'en_to_zh' ? 'en' : 'zh-CN'"
        >{{ displayPrompt }}</h2>

        <p v-if="current.status !== 'result' && dictationCue" class="dictation-cue">{{ dictationCue }}</p>
        <div class="answer-row" :class="{ filled: hasAnswer }">
          <span v-if="current.status === 'result'" class="answer-writing submitted-answer">{{ current.q?.hintPrefix }}{{ current.userAnswer }}</span>
          <label v-else class="answer-writing">
            <span v-if="current.q?.hintMode" class="hint-prefix" aria-hidden="true">{{ current.q.hintPrefix }}</span>
            <input
              ref="inputRef"
              v-model="current.userAnswer"
              :aria-label="answerLabel"
              aria-describedby="dict-prompt"
              :placeholder="current.q?.hintMode ? '' : answerLabel"
              :disabled="current.status !== 'question'"
              @keydown.enter.stop="onAnswerEnter"
              enterkeyhint="done"
              autocomplete="off"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
            />
          </label>
          <button
            type="button"
            class="submit-answer"
            :disabled="current.status !== 'question' || !hasAnswer"
            aria-keyshortcuts="Enter"
            @click="submit"
          >
            {{ current.status === 'judging' ? '判分中' : '提交' }}
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none">
              <path d="M16.5 4v6a2 2 0 0 1-2 2h-11m4-4-4 4 4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>

        <div v-if="current.status === 'result' && current.result" class="verdict" role="status" :class="{ ok: current.result.correct, bad: !current.result.correct }">
          <div class="verdict-icon">{{ current.result.correct ? '✓ 正确' : '✗ 错误' }}</div>
          <div class="verdict-reason">{{ current.result.reason }}</div>
          <div class="verdict-answer">
            <span class="label">正确答案：</span>
            <span class="value">{{ current.result.correctAnswer }}</span>
          </div>
          <p v-if="dictationCue" class="dictation-cue">{{ dictationCue }}</p>
          <div class="verdict-actions">
            <button class="btn secondary" aria-keyshortcuts="Enter Space" title="回车或空格" @click="next">下一题</button>
            <button class="btn ghost" @click="markMastered" :disabled="current.mastered">
              {{ current.mastered ? '✓ 已标记' : '标记为已掌握' }}
            </button>
          </div>
        </div>
      </template>
    </section>
  </main>
</template>

<style scoped>
.dictation {
  --dict-blue: color-mix(in srgb, var(--cet-brand) 72%, var(--cet-ink));
  min-height: calc(100vh - var(--cet-nav-h, 52px));
  background: var(--cet-body-bg);
  color: var(--cet-text);
  padding: clamp(18px, 3vw, 36px) clamp(12px, 4vw, 32px) 48px;
  font-family: var(--cet-font);
}

.dict-subbar, .mode-picker, .card {
  max-width: 680px;
  margin-inline: auto;
}

.dict-subbar, .dict-stats, .mode-picker, .stat {
  display: flex;
  align-items: center;
}

.dict-subbar {
  justify-content: space-between;
  gap: 6px 16px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}

#app .dict-title {
  font-size: 19px;
  color: var(--cet-ink);
  letter-spacing: 0.02em;
}

.dict-title span {
  margin-left: 6px;
  font-size: 14px;
  letter-spacing: 0;
  color: var(--cet-muted);
}

.dict-stats {
  gap: 16px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.stat { gap: 6px; white-space: nowrap; }
.stat .label, .mode-label { color: var(--cet-muted); font-size: 12px; }

.progress-track {
  width: 72px;
  height: 3px;
  border-radius: 3px;
  background: var(--cet-input-border);
}

.progress-track span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--cet-brand);
  transform-origin: left;
  transition: transform 320ms var(--cet-ease);
}

.mode-picker {
  gap: 10px;
  margin-bottom: 22px;
  flex-wrap: wrap;
}

.mode-caption { margin-left: auto; }

.mode-btns {
  display: flex;
  gap: 2px;
  padding: 3px;
  background: var(--cet-surface);
  border: 1px solid var(--cet-line);
  border-radius: 11px;
}

.mode-btn {
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--cet-text);
  padding: 6px 12px;
  font-size: 13px;
  line-height: 1.6;
  white-space: nowrap;
  cursor: pointer;
}

.mode-btn:hover:not(.active) { background: var(--cet-surface-2); }
.mode-btn.active {
  background: var(--cet-brand-tint);
  color: var(--cet-brand-deep);
  font-weight: 600;
}

#app .dictation .card {
  padding: clamp(28px, 4vw, 44px) clamp(16px, 5vw, 46px);
  background: var(--cet-card-bg);
  border: 1px solid var(--cet-card-border);
  border-radius: 20px;
  box-shadow: var(--cet-shadow);
  overflow-wrap: anywhere;
}

.loading { text-align: center; color: var(--cet-muted); padding: 40px 0; }

.error {
  background: var(--cet-verdict-bad-bg);
  border: 1px solid var(--cet-verdict-bad-border);
  color: var(--cet-verdict-bad-fg);
  padding: 8px 12px;
  border-radius: 6px;
  margin-bottom: 16px;
  font-size: 13px;
}

#app .dictation .direction {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  font-size: 13px;
  color: var(--dict-blue);
  font-weight: 500;
}

.hint-tag {
  border-left: 1px solid var(--cet-input-border);
  margin-left: 12px;
  padding-left: 12px;
  color: var(--cet-muted);
  font-size: 12px;
  line-height: 1.1;
  letter-spacing: 0.04em;
}

#app .dictation .prompt {
  font-family: var(--cet-serif);
  font-size: clamp(28px, 4vw, 40px);
  font-weight: 550;
  line-height: 1.5;
  text-align: center;
  text-wrap: balance;
  letter-spacing: 0;
  padding: 0;
  margin: 18px 0 clamp(28px, 4vw, 42px);
  overflow-wrap: anywhere;
}

#app .dictation .prompt.long {
  font-size: clamp(22px, 3vw, 30px);
  line-height: 1.65;
}

#app .dictation .answer-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 7px 7px clamp(14px, 3vw, 22px);
  background: var(--cet-input-bg);
  border: 1px solid var(--cet-input-border);
  border-radius: 16px;
  transition: background-color 180ms, border-color 180ms, box-shadow 180ms;
}

#app .dictation .answer-row:focus-within {
  background: var(--cet-surface);
  border-color: color-mix(in srgb, var(--dict-blue) 76%, var(--cet-input-border));
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--cet-brand) 11%, transparent);
}

.answer-writing {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  align-items: baseline;
  font-family: var(--cet-serif);
  font-size: clamp(23px, 3vw, 29px);
  line-height: 1.5;
  color: var(--cet-input-text);
  cursor: text;
}

.submitted-answer {
  display: block;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.hint-prefix {
  flex: none;
  color: var(--dict-blue);
  transition: color 220ms;
}

.filled .hint-prefix { color: inherit; }

#app .answer-writing input {
  flex: 1 1 0;
  min-width: 0;
  width: 0;
  appearance: none;
  border: 0;
  border-radius: 0;
  outline: none;
  box-shadow: none;
  background: transparent;
  padding: 0;
  margin: 0;
  font: inherit;
  color: inherit;
  caret-color: var(--cet-brand);
}

.answer-writing input::placeholder {
  color: var(--cet-muted);
  font: 16px var(--cet-font);
}

.answer-writing input:disabled { opacity: 1; -webkit-text-fill-color: currentColor; }

#app .dictation .submit-answer {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 96px;
  min-height: 46px;
  padding: 0 14px;
  border: none;
  border-radius: 10px;
  font-size: 15px;
  font-weight: 550;
  color: var(--cet-brand-fg);
  background: var(--dict-blue);
  cursor: pointer;
  transition: background-color 180ms, color 180ms, transform 160ms;
}

#app .dictation .submit-answer:hover:enabled { background: var(--cet-brand-deep); }
#app .dictation .submit-answer:disabled {
  cursor: default;
  background: var(--cet-brand-tint);
  color: var(--cet-brand-deep);
}

.submit-answer svg { transition: transform 200ms var(--cet-ease); }
.submit-answer:enabled svg { transform: translateX(2px); }

#app .dictation .submit-answer:focus-visible { outline-offset: 2px; }

@media (forced-colors: active) {
  #app .dictation .answer-row:focus-within { outline: 2px solid Highlight; }
}

.btn {
  padding: 10px 24px;
  border-radius: 8px;
  border: none;
  cursor: pointer;
  font-size: 14px;
  font-weight: 500;
  transition: transform 0.1s, background 0.15s;
  font-family: inherit;
}

.btn:disabled { opacity: 0.5; cursor: not-allowed; }

.btn.primary { background: var(--cet-brand); color: var(--cet-brand-fg); }
.btn.primary:hover:not(:disabled) { background: var(--cet-brand-2); }
.btn.primary:active:not(:disabled) { transform: translateY(1px); }

.btn.secondary {
  background: var(--cet-surface-2);
  color: var(--cet-text);
  border: 1px solid var(--cet-line);
  margin-top: 12px;
}
.btn.secondary:hover { background: var(--cet-line); }

.btn.ghost {
  background: transparent;
  color: var(--cet-muted);
  border: 1px solid var(--cet-line);
  padding: 8px 16px;
  font-size: 13px;
}
.btn.ghost:hover:not(:disabled) { border-color: var(--cet-brand); color: var(--cet-brand); }
.btn.ghost:disabled { opacity: 0.6; cursor: default; }

.verdict-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-top: 12px; align-items: center; }
.verdict-actions .btn { margin: 0; }

.verdict {
  margin-top: 24px;
  padding: 16px 20px;
  border-radius: 8px;
  text-align: center;
}

.verdict.ok {
  background: var(--cet-verdict-ok-bg);
  border: 1px solid var(--cet-verdict-ok-border);
}
.verdict.bad {
  background: var(--cet-verdict-bad-bg);
  border: 1px solid var(--cet-verdict-bad-border);
}

.verdict-icon { font-size: 20px; font-weight: 700; margin-bottom: 6px; }
.verdict.ok .verdict-icon { color: var(--cet-verdict-ok-fg); }
.verdict.bad .verdict-icon { color: var(--cet-verdict-bad-fg); }

.dictation-cue { margin: 8px 0 12px; color: var(--cet-brand-deep); font-size: 14px; line-height: 1.55; overflow-wrap: anywhere; }
.verdict-reason { font-size: 13px; color: var(--cet-text); margin-bottom: 10px; }

.verdict-answer { font-size: 14px; margin-bottom: 8px; }
.verdict-answer .label { color: var(--cet-muted); }
.verdict-answer .value { color: var(--cet-ink); font-weight: 600; margin-left: 4px; }

.done-title { text-align: center; margin-bottom: 12px; color: var(--cet-ink); }
.done-score { text-align: center; color: var(--cet-muted); margin-bottom: 8px; }
.done-ebbinghaus { text-align: center; color: var(--cet-brand); font-size: 13px; margin-bottom: 20px; padding: 8px 12px; background: var(--cet-brand-tint); border-radius: 6px; display: inline-block; max-width: 100%; margin-left: auto; margin-right: auto; }
.list-select { min-height: 40px; padding: 6px 10px; border-radius: 10px; border: 1px solid var(--cet-line); background: var(--cet-surface); color: var(--cet-text); font-size: 12.5px; font-family: inherit; cursor: pointer; }
.list-select:disabled { opacity: .6; cursor: not-allowed; }
.card > .btn.primary { display: block; margin: 12px auto 0; }

@media (max-width: 620px) {
  .mode-picker { gap: 8px; margin-bottom: 16px; }
  .list-select { font-size: 16px; }
  .mode-caption { display: none; }
  .mode-btns { width: 100%; flex-wrap: wrap; }
  .mode-btn { flex: 1 0 auto; font-size: 12px; padding: 8px 2px; }
  .progress-track { display: none; }
  .dict-stats { gap: 10px; }
  #app .dictation .submit-answer { min-width: 76px; min-height: 44px; padding: 0 10px; gap: 5px; font-size: 14px; }
  #app .dictation .verdict { padding: 16px 12px; }
  .verdict-actions .btn { padding-inline: 12px; }
}
</style>
