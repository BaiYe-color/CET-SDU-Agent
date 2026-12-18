<script setup lang="ts">
import { vocabularyPrompt, vocabularyReview } from '@/utils/vocabularyTeaching'
import { trackLearning } from '@/utils/learningTrail'
import { bookFromLevel, type CetLevel as Level } from '@/composables/vocabSession'
import { computed, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import VocabTabs from '@/components/VocabTabs.vue'
import { recordWordbookStudy } from '@/utils/wordbookStudyHistory'
import lexicon from '@/assets/campus/lexicon.webp'
import {
  fetchList,
  fetchLists,
  setReviewFlag,
  type ListSummaryDto,
  type WordDto,
} from '@/api/vocab'
import {
  deleteSavedWord,
  fetchSavedWords,
  generateSavedWordStory,
  reviewSavedWord,
  saveSharedWord,
  type SavedWordStory,
  type SharedSavedWord,
} from '@/api/savedWords'

type Collection = 'book' | 'saved'
type StudyMode = 'today' | 'review'
type WordState = 'hidden' | 'revealed' | 'marked'

interface StudyPlan {
  totalDays: number
  startDate: string
  currentDay?: number
  lastAdvancedAt?: string
}

type DailyStudyItem =
  | { key: string; kind: 'book'; item: WordDto }
  | { key: string; kind: 'saved'; item: SharedSavedWord }

type PendingMasteryWord =
  | { kind: 'book'; item: WordDto }
  | { kind: 'saved'; item: SharedSavedWord }

const props = defineProps<{ level: Level }>()
const collection = ref<Collection>('book')
const words = ref<SharedSavedWord[]>([])
const bookLists = ref<ListSummaryDto[]>([])
const bookWords = ref<WordDto[]>([])
const search = ref('')
const loadingSaved = ref(false)
const loadingBook = ref(false)
const busyId = ref<number | null>(null)
const message = ref('')
const plan = ref<StudyPlan | null>(null)
const draftDays = ref(100)
const settingsOpen = ref(false)
const studyMode = ref<StudyMode>('today')
const activeDay = ref(1)
const revealedWordIds = ref<Set<number>>(new Set())
const markedWordIds = ref<Set<number>>(new Set())
const masteredWordIds = ref<Set<number>>(new Set())
const revealedSavedWordIds = ref<Set<number>>(new Set())
const viewedByDay = ref<Record<string, number[]>>({})
const viewedSavedByDay = ref<Record<string, number[]>>({})
const savedAssignmentsByDay = ref<Record<string, number[]>>({})
const definitionWord = ref<WordDto | null>(null)
const pendingMasteryWord = ref<PendingMasteryWord | null>(null)
const masteryBusy = ref(false)
const planDayPickerOpen = ref(false)
const generatedStory = ref<SavedWordStory | null>(null)
const storyGenerating = ref(false)
const storyError = ref('')
const addWordOpen = ref(false)
const addWordSaving = ref(false)
const addWordError = ref('')
const manualWord = ref('')
const manualMeaning = ref('')
const manualExample = ref('')

let longPressTimer: ReturnType<typeof setTimeout> | null = null
let suppressClickId: number | null = null
let viewedResetTimer: ReturnType<typeof setTimeout> | null = null

const apiLevel = computed(() => bookFromLevel(props.level))
const filteredWords = computed(() => {
  const key = search.value.trim().toLowerCase()
  return words.value.filter((item) => (
    !key || item.word.includes(key) || item.meaning.toLowerCase().includes(key)
  ))
})
const dailySavedLimit = computed(() => Math.floor(bookWords.value.length / 9))
const dailySavedWords = computed(() => {
  const limit = dailySavedLimit.value
  if (!limit || !words.value.length) return []
  const assignedIds = savedAssignmentsByDay.value[String(activeDay.value)] || []
  const wordById = new Map(words.value.map((item) => [item.id, item]))
  return assignedIds.map((id) => wordById.get(id)).filter(Boolean).slice(0, limit) as SharedSavedWord[]
})
const dailyStudyItems = computed<DailyStudyItem[]>(() => {
  const bookItems: DailyStudyItem[] = bookWords.value.map((item) => ({
    key: `book-${item.id}`,
    kind: 'book',
    item,
  }))
  const savedItems: DailyStudyItem[] = dailySavedWords.value.map((item) => ({
    key: `saved-${item.id}`,
    kind: 'saved',
    item,
  }))
  if (!savedItems.length) return bookItems
  const result: DailyStudyItem[] = []
  let savedIndex = 0
  bookItems.forEach((item, index) => {
    result.push(item)
    const targetSavedCount = Math.floor((index + 1) * savedItems.length / bookItems.length)
    while (savedIndex < targetSavedCount) result.push(savedItems[savedIndex++])
  })
  return result.concat(savedItems.slice(savedIndex))
})
const filteredStudyItems = computed(() => {
  const key = search.value.trim().toLowerCase()
  return dailyStudyItems.value.filter(({ kind, item }) => (
    !key || (kind === 'book'
      ? item.en.toLowerCase().includes(key)
        || item.zh.toLowerCase().includes(key)
        || item.zh_full.toLowerCase().includes(key)
      : item.word.toLowerCase().includes(key)
        || item.meaning.toLowerCase().includes(key))
  ))
})
const selectedWordKey = ref('')
const studyCue = computed(() => {
  const items = filteredStudyItems.value
  const visible = (entry: DailyStudyItem) => entry.kind === 'book'
    ? isMeaningVisible(entry.item) : revealedSavedWordIds.value.has(entry.item.id)
  const selected = items.findIndex(entry => entry.key === selectedWordKey.value && visible(entry))
  const index = selected >= 0 ? selected : Math.max(0, items.findIndex(entry => !visible(entry)))
  const entry = items[index]
  if (!entry) return
  const word = entry.kind === 'book' ? entry.item.en : entry.item.word
  const start = index - index % 5
  const other = items.slice(start, start + 5).find(row => row.key !== entry.key)
  const peer = other?.kind === 'book' ? other.item.en : other?.item.word
  const text = visible(entry)
    ? vocabularyReview({
        word, index, peer, exercise: 'meaning',
        meaning: entry.kind === 'book' ? entry.item.zh_full || entry.item.zh : entry.item.meaning,
        example: entry.kind === 'saved' ? entry.item.example : undefined,
      })
    : vocabularyPrompt({ text: word, exercise: 'meaning', index, peer })
  return text ? { key: entry.key, text } : undefined
})
const definitionCue = computed(() => {
  const item = definitionWord.value
  return item && vocabularyReview({ word: item.en, meaning: item.zh_full || item.zh, exercise: 'meaning' })
})
const savedCues = computed(() => filteredWords.value.map((item, index) => vocabularyReview({
  word: item.word, meaning: item.meaning, example: item.example, index,
})))
const dueCount = computed(() => words.value.filter(
  (item) => new Date(item.next_due_at).getTime() <= Date.now(),
).length)
const bookTotal = computed(() => bookLists.value.reduce((sum, item) => sum + item.size, 0))
const dailyWordCount = computed(() => {
  if (!plan.value || !bookTotal.value) return 0
  return Math.ceil(bookTotal.value / plan.value.totalDays)
})
const draftDailyWordCount = computed(() => {
  if (!bookTotal.value || !draftDays.value) return 0
  return Math.ceil(bookTotal.value / Math.max(1, Number(draftDays.value)))
})
const currentPlanDay = computed(() => {
  if (!plan.value) return 1
  const savedDay = Math.max(1, Number(plan.value.currentDay) || 1)
  return Math.min(plan.value.totalDays, savedDay)
})
const planProgress = computed(() => {
  if (!plan.value) return 0
  return Math.min(100, Math.round(currentPlanDay.value / plan.value.totalDays * 100))
})
const reviewDays = computed(() => pickReviewDays(currentPlanDay.value))
const planStudyDays = computed(() => Array.from(
  { length: plan.value?.totalDays || 0 },
  (_, index) => index + 1,
))
const viewedTodayCount = computed(() => (
  bookWords.value.filter((item) => isMeaningVisible(item)).length
  + dailySavedWords.value.filter((item) => revealedSavedWordIds.value.has(item.id)).length
))
const dailyStudyWordCount = computed(() => bookWords.value.length + dailySavedWords.value.length)
const pendingMasteryLabel = computed(() => {
  if (!pendingMasteryWord.value) return ''
  return pendingMasteryWord.value.kind === 'book'
    ? pendingMasteryWord.value.item.en
    : pendingMasteryWord.value.item.word
})
const loading = computed(() => collection.value === 'book' ? loadingBook.value : loadingSaved.value)
const generatedStoryWords = computed(() => {
  const byWord = new Map(words.value.map((item) => [item.word.toLowerCase(), item]))
  return (generatedStory.value?.used_words || [])
    .map((word) => byWord.get(word.toLowerCase()))
    .filter(Boolean) as SharedSavedWord[]
})
const storyParagraphs = computed(() => {
  if (!generatedStory.value) return []
  const targets = [...generatedStory.value.used_words]
    .sort((left, right) => right.length - left.length)
  if (!targets.length) return [[{ text: generatedStory.value.story, target: false }]]
  const escaped = targets.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const matcher = new RegExp(`(${escaped.join('|')})`, 'gi')
  const targetSet = new Set(targets.map((word) => word.toLowerCase()))
  return generatedStory.value.story
    .split(/\n+/)
    .filter(Boolean)
    .map((paragraph) => paragraph.split(matcher).filter(Boolean).map((text) => ({
      text,
      target: targetSet.has(text.toLowerCase()),
    })))
})

async function loadWords() {
  loadingSaved.value = true
  message.value = ''
  try {
    words.value = (await fetchSavedWords(apiLevel.value)).filter(item => item.level === apiLevel.value)
    ensureDailySavedAssignment(activeDay.value)
  } catch (reason: any) {
    message.value = reason?.message || '生词库加载失败'
  } finally {
    loadingSaved.value = false
  }
}

function localDateString(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function planStorageKey() {
  return `cet-agent-wordbook-plan-${apiLevel.value}`
}

function markedStorageKey() {
  return `cet-agent-wordbook-marked-${apiLevel.value}`
}

function viewedStorageKey() {
  return `cet-agent-wordbook-viewed-${apiLevel.value}`
}

function masteredStorageKey() {
  return `cet-agent-wordbook-mastered-${apiLevel.value}`
}

function viewedSavedStorageKey() {
  return `cet-agent-wordbook-viewed-saved-${apiLevel.value}`
}

function viewedSessionStorageKey() {
  return `cet-agent-wordbook-viewed-session-${apiLevel.value}`
}

function savedAssignmentsStorageKey() {
  return `cet-agent-wordbook-saved-assignments-${apiLevel.value}`
}

function loadMarkedWords() {
  try {
    const ids = JSON.parse(localStorage.getItem(markedStorageKey()) || '[]')
    markedWordIds.value = new Set(Array.isArray(ids) ? ids.filter(Number.isInteger) : [])
  } catch {
    markedWordIds.value = new Set()
  }
}

function loadViewedWords() {
  try {
    const stored = JSON.parse(localStorage.getItem(viewedStorageKey()) || '{}')
    viewedByDay.value = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
  } catch {
    viewedByDay.value = {}
  }
}

function learningSessionKey(date = new Date()) {
  const learningDate = new Date(date)
  if (learningDate.getHours() < 5) learningDate.setDate(learningDate.getDate() - 1)
  return localDateString(learningDate)
}

function resetViewedStateIfNeeded(force = false) {
  const currentSession = learningSessionKey()
  const storedSession = localStorage.getItem(viewedSessionStorageKey())
  if (!force && storedSession === currentSession) return
  viewedByDay.value = {}
  viewedSavedByDay.value = {}
  revealedWordIds.value = new Set()
  revealedSavedWordIds.value = new Set()
  localStorage.setItem(viewedStorageKey(), '{}')
  localStorage.setItem(viewedSavedStorageKey(), '{}')
  localStorage.setItem(viewedSessionStorageKey(), currentSession)
}

function scheduleViewedReset() {
  if (viewedResetTimer) clearTimeout(viewedResetTimer)
  const now = new Date()
  const nextReset = new Date(now)
  nextReset.setHours(5, 0, 0, 0)
  if (nextReset.getTime() <= now.getTime()) nextReset.setDate(nextReset.getDate() + 1)
  viewedResetTimer = setTimeout(() => {
    resetViewedStateIfNeeded(true)
    scheduleViewedReset()
  }, nextReset.getTime() - now.getTime())
}

function loadMasteredWords() {
  try {
    const ids = JSON.parse(localStorage.getItem(masteredStorageKey()) || '[]')
    masteredWordIds.value = new Set(Array.isArray(ids) ? ids.filter(Number.isInteger) : [])
  } catch {
    masteredWordIds.value = new Set()
  }
}

function loadViewedSavedWords() {
  try {
    const stored = JSON.parse(localStorage.getItem(viewedSavedStorageKey()) || '{}')
    viewedSavedByDay.value = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
  } catch {
    viewedSavedByDay.value = {}
  }
}

function loadSavedAssignments() {
  try {
    const stored = JSON.parse(localStorage.getItem(savedAssignmentsStorageKey()) || '{}')
    savedAssignmentsByDay.value = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
  } catch {
    savedAssignmentsByDay.value = {}
  }
}

function persistMasteredWords() {
  localStorage.setItem(masteredStorageKey(), JSON.stringify([...masteredWordIds.value]))
}

function persistViewedSavedWords() {
  localStorage.setItem(viewedSavedStorageKey(), JSON.stringify(viewedSavedByDay.value))
}

function persistSavedAssignments() {
  localStorage.setItem(savedAssignmentsStorageKey(), JSON.stringify(savedAssignmentsByDay.value))
}

function ensureDailySavedAssignment(day: number) {
  const key = String(day)
  if (!words.value.length || !bookWords.value.length) return
  const ids = new Set(words.value.map(item => item.id))
  if (savedAssignmentsByDay.value[key]?.some(id => ids.has(id))) return
  const limit = Math.floor(bookWords.value.length / 9)
  if (!limit) return
  const currentBookWords = new Set(bookWords.value.map((item) => item.en.toLowerCase()))
  const candidates = [...words.value]
    .filter((item) => !currentBookWords.has(item.word.toLowerCase()))
    .sort((left, right) => left.id - right.id)
  if (!candidates.length) return
  const start = ((day - 1) * limit) % candidates.length
  const count = Math.min(limit, candidates.length)
  const assignedIds = Array.from(
    { length: count },
    (_, index) => candidates[(start + index) % candidates.length].id,
  )
  savedAssignmentsByDay.value = { ...savedAssignmentsByDay.value, [key]: assignedIds }
  persistSavedAssignments()
}

function persistViewedWords() {
  localStorage.setItem(viewedStorageKey(), JSON.stringify(viewedByDay.value))
}

function loadPlan() {
  plan.value = null
  try {
    const stored = JSON.parse(localStorage.getItem(planStorageKey()) || 'null') as StudyPlan | null
    if (stored && Number.isInteger(stored.totalDays) && stored.totalDays > 0 && stored.startDate) {
      plan.value = stored
      draftDays.value = stored.totalDays
    }
  } catch {
    localStorage.removeItem(planStorageKey())
  }
  if (!plan.value) {
    draftDays.value = apiLevel.value === 'cet6' ? 90 : 100
    settingsOpen.value = true
  } else {
    settingsOpen.value = false
  }
  activeDay.value = currentPlanDay.value
  studyMode.value = 'today'
}

function dayRange(day: number) {
  if (!plan.value || !bookTotal.value) return { start: 0, end: 0, count: 0 }
  const totalDays = plan.value.totalDays
  const base = Math.floor(bookTotal.value / totalDays)
  const extra = bookTotal.value % totalDays
  const count = base + (day <= extra ? 1 : 0)
  const start = (day - 1) * base + Math.min(day - 1, extra)
  return { start, end: start + count, count }
}

let dayRequest = 0
async function loadDayWords(day: number) {
  if (!plan.value || !bookLists.value.length) {
    bookWords.value = []
    return
  }
  loadingBook.value = true
  message.value = ''
  selectedWordKey.value = ''
  const range = dayRange(day)
  const ticket = ++dayRequest
  try {
    let listStart = 0
    const requests: Promise<WordDto[]>[] = []
    for (const list of bookLists.value) {
      const listEnd = listStart + list.size
      if (range.end > listStart && range.start < listEnd) {
        const sliceStart = Math.max(0, range.start - listStart)
        const sliceEnd = Math.min(list.size, range.end - listStart)
        requests.push(fetchList(apiLevel.value, list.list_no).then((items) => items.slice(sliceStart, sliceEnd)))
      }
      listStart = listEnd
    }
    const rows = (await Promise.all(requests)).flat()
    if (ticket !== dayRequest) return
    bookWords.value = rows.filter(
      (item) => !masteredWordIds.value.has(item.id),
    )
    revealedWordIds.value = new Set(viewedByDay.value[String(day)] || [])
    revealedSavedWordIds.value = new Set(viewedSavedByDay.value[String(day)] || [])
    const mergedMarks = new Set(markedWordIds.value)
    bookWords.value.forEach((item) => {
      if (item.review?.flag === -1) mergedMarks.add(item.id)
    })
    markedWordIds.value = mergedMarks
    ensureDailySavedAssignment(day)
  } catch (reason: any) {
    if (ticket !== dayRequest) return
    bookWords.value = []
    message.value = reason?.message || '当天词汇加载失败'
  } finally {
    if (ticket === dayRequest) loadingBook.value = false
  }
}

async function loadBookData() {
  loadingBook.value = true
  message.value = ''
  bookWords.value = []
  try {
    bookLists.value = await fetchLists(apiLevel.value)
    loadMarkedWords()
    resetViewedStateIfNeeded()
    loadViewedWords()
    loadMasteredWords()
    loadViewedSavedWords()
    loadSavedAssignments()
    loadPlan()
    if (plan.value) await loadDayWords(currentPlanDay.value)
  } catch (reason: any) {
    bookLists.value = []
    message.value = reason?.message || '四六级词表加载失败'
  } finally {
    loadingBook.value = false
  }
}

async function savePlan() {
  const totalDays = Math.max(1, Math.min(bookTotal.value || 1, Math.floor(Number(draftDays.value) || 1)))
  plan.value = { totalDays, startDate: localDateString(), currentDay: 1, lastAdvancedAt: localDateString() }
  viewedByDay.value = {}
  persistViewedWords()
  masteredWordIds.value = new Set()
  persistMasteredWords()
  viewedSavedByDay.value = {}
  persistViewedSavedWords()
  localStorage.setItem(viewedSessionStorageKey(), learningSessionKey())
  savedAssignmentsByDay.value = {}
  persistSavedAssignments()
  draftDays.value = totalDays
  localStorage.setItem(planStorageKey(), JSON.stringify(plan.value))
  settingsOpen.value = false
  studyMode.value = 'today'
  activeDay.value = 1
  message.value = `学习计划已创建：每天约 ${dailyWordCount.value} 个单词`
  await loadDayWords(1)
}

function pickReviewDays(currentDay: number) {
  if (currentDay <= 1) return []
  const days = Array.from({ length: currentDay - 1 }, (_, index) => index + 1)
  let seed = Number(localDateString().replace(/-/g, '')) + (apiLevel.value === 'cet6' ? 6 : 4)
  for (let index = days.length - 1; index > 0; index -= 1) {
    seed = (seed * 9301 + 49297) % 233280
    const swapIndex = Math.floor(seed / 233280 * (index + 1))
    ;[days[index], days[swapIndex]] = [days[swapIndex], days[index]]
  }
  return days.slice(0, 3).sort((a, b) => a - b)
}

async function showToday() {
  studyMode.value = 'today'
  activeDay.value = currentPlanDay.value
  await loadDayWords(activeDay.value)
}

async function showReviewDay(day: number) {
  studyMode.value = 'review'
  activeDay.value = day
  await loadDayWords(day)
}

function openPlanDayPicker() {
  if (!plan.value) return
  planDayPickerOpen.value = true
}

function choosePlanDay(day: number) {
  if (day > currentPlanDay.value) return
  planDayPickerOpen.value = false
  if (day === currentPlanDay.value) {
    void showToday()
    return
  }
  void showReviewDay(day)
}

async function startNextDay() {
  if (!plan.value || currentPlanDay.value >= plan.value.totalDays || loadingBook.value) return
  if (viewedTodayCount.value < dailyStudyWordCount.value) {
    message.value = `请先查看当天全部 ${dailyStudyWordCount.value} 个单词的意思`
    return
  }
  const nextDay = currentPlanDay.value + 1
  plan.value = {
    ...plan.value,
    currentDay: nextDay,
    lastAdvancedAt: localDateString(),
  }
  localStorage.setItem(planStorageKey(), JSON.stringify(plan.value))
  studyMode.value = 'today'
  activeDay.value = nextDay
  search.value = ''
  message.value = `已完成第 ${nextDay - 1} 天，开始第 ${nextDay} 天学习`
  await loadDayWords(nextDay)
  const toolbar = document.querySelector('.daily-toolbar')
  if (toolbar instanceof HTMLElement && typeof toolbar.scrollIntoView === 'function') {
    toolbar.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
}

function chooseCollection(next: Collection) {
  collection.value = next
  search.value = ''
  message.value = ''
}

async function createStoryFromSavedWords() {
  if (storyGenerating.value || !words.value.length) return
  storyGenerating.value = true
  storyError.value = ''
  try {
    generatedStory.value = await generateSavedWordStory({
      level: apiLevel.value,
      word_ids: [],
    })
  } catch (reason: any) {
    storyError.value = reason?.message || '生词短文生成失败，请稍后重试'
  } finally {
    storyGenerating.value = false
  }
}

function openAddWordDialog() {
  addWordError.value = ''
  addWordOpen.value = true
}

function closeAddWordDialog() {
  if (addWordSaving.value) return
  addWordOpen.value = false
  addWordError.value = ''
}

async function addManualWord() {
  const word = manualWord.value.trim().toLowerCase().replace(/’/g, "'")
  const meaning = manualMeaning.value.trim()
  const example = manualExample.value.trim()
  if (!/^[a-z][a-z'-]{0,79}$/i.test(word)) {
    addWordError.value = '请输入一个有效的英文单词'
    return
  }
  if (!meaning) {
    addWordError.value = '请填写这个单词的中文释义'
    return
  }
  addWordSaving.value = true
  addWordError.value = ''
  try {
    const saved = await saveSharedWord({
      level: apiLevel.value,
      word,
      meaning,
      example,
      source_module: 'manual',
      source_type: 'manual',
      source_id: 0,
    })
    words.value = [...words.value.filter((item) => item.id !== saved.id), saved]
      .sort((left, right) => left.word.localeCompare(right.word))
    ensureDailySavedAssignment(activeDay.value)
    message.value = saved.already_saved
      ? `“${saved.word}”已经在当前生词库中`
      : `“${saved.word}”已加入 ${props.level} 生词库`
    manualWord.value = ''
    manualMeaning.value = ''
    manualExample.value = ''
    addWordOpen.value = false
  } catch (reason: any) {
    addWordError.value = reason?.message || '添加生词失败，请稍后重试'
  } finally {
    addWordSaving.value = false
  }
}

function savedSourceLabel(module: SharedSavedWord['source_module']) {
  if (module === 'listening') return '听力'
  if (module === 'reading') return '阅读'
  return '手动添加'
}

onDeactivated(() => {
  cancelLongPress()
  if ('speechSynthesis' in window) window.speechSynthesis.cancel()
})

function requestBookMastery(item: WordDto) {
  pendingMasteryWord.value = { kind: 'book', item }
}

function requestSavedMastery(item: SharedSavedWord) {
  pendingMasteryWord.value = { kind: 'saved', item }
}

async function clearMarkedWordAfterMastery(wordId: number) {
  if (!markedWordIds.value.has(wordId)) return
  const updated = new Set(markedWordIds.value)
  updated.delete(wordId)
  markedWordIds.value = updated
  localStorage.setItem(markedStorageKey(), JSON.stringify([...updated]))
  try {
    await setReviewFlag({ word_id: wordId, flag: 0 })
  } catch {
    // Mastery remains authoritative locally even when review-flag sync is temporarily unavailable.
  }
}

async function confirmMastery() {
  const pending = pendingMasteryWord.value
  if (!pending || masteryBusy.value) return
  masteryBusy.value = true
  message.value = ''
  try {
    if (pending.kind === 'saved') {
      await deleteSavedWord(pending.item.id)
      words.value = words.value.filter((word) => word.id !== pending.item.id)
      if (pending.item.word_id) {
        await clearMarkedWordAfterMastery(pending.item.word_id)
        masteredWordIds.value = new Set(masteredWordIds.value).add(pending.item.word_id)
        persistMasteredWords()
        bookWords.value = bookWords.value.filter((word) => word.id !== pending.item.word_id)
      }
      message.value = `“${pending.item.word}”已掌握，已同时从每日背词和生词库移除`
    } else {
      const linkedSavedWord = words.value.find((word) => (
        word.word_id === pending.item.id
        || word.word.toLowerCase() === pending.item.en.toLowerCase()
      ))
      if (linkedSavedWord) {
        await deleteSavedWord(linkedSavedWord.id)
        words.value = words.value.filter((word) => word.id !== linkedSavedWord.id)
      }
      await clearMarkedWordAfterMastery(pending.item.id)
      masteredWordIds.value = new Set(masteredWordIds.value).add(pending.item.id)
      persistMasteredWords()
      bookWords.value = bookWords.value.filter((word) => word.id !== pending.item.id)
      if (definitionWord.value?.id === pending.item.id) definitionWord.value = null
      message.value = `“${pending.item.en}”已掌握，已从本轮每日背词中移除`
    }
    const wordId = pending.kind === 'saved' ? pending.item.word_id : pending.item.id
    if (wordId != null) trackLearning('wordbook', 'mark', apiLevel.value, { material_id: wordId, mode: 'manual' })
    pendingMasteryWord.value = null
  } catch (reason: any) {
    message.value = reason?.message || '已掌握状态保存失败'
  } finally {
    masteryBusy.value = false
  }
}

function wordState(item: WordDto): WordState {
  if (markedWordIds.value.has(item.id)) return 'marked'
  if (revealedWordIds.value.has(item.id)) return 'revealed'
  return 'hidden'
}

function isMeaningVisible(item: WordDto) {
  return revealedWordIds.value.has(item.id)
}

function wordActionLabel(item: WordDto) {
  if (!isMeaningVisible(item)) return '查看意思'
  return markedWordIds.value.has(item.id) ? '取消标记' : '标记单词'
}

function recordViewed(item: WordDto) {
  recordWordbookStudy(apiLevel.value, item.id)
  trackLearning('wordbook', 'view', apiLevel.value, { material_id: item.id, mode: 'book' })
  const revealed = new Set(revealedWordIds.value).add(item.id)
  revealedWordIds.value = revealed
  viewedByDay.value = {
    ...viewedByDay.value,
    [String(activeDay.value)]: [...revealed],
  }
  persistViewedWords()
  localStorage.setItem(viewedSessionStorageKey(), learningSessionKey())
}

function recordSavedViewed(item: SharedSavedWord) {
  if (item.word_id != null) {
    recordWordbookStudy(apiLevel.value, item.word_id)
    trackLearning('wordbook', 'view', apiLevel.value, { material_id: item.word_id, mode: 'saved' })
  }
  const revealed = new Set(revealedSavedWordIds.value).add(item.id)
  revealedSavedWordIds.value = revealed
  viewedSavedByDay.value = {
    ...viewedSavedByDay.value,
    [String(activeDay.value)]: [...revealed],
  }
  persistViewedSavedWords()
  localStorage.setItem(viewedSessionStorageKey(), learningSessionKey())
}

function handleSavedStudyWordClick(item: SharedSavedWord) {
  selectedWordKey.value = 'saved-' + item.id
  if (!revealedSavedWordIds.value.has(item.id)) recordSavedViewed(item)
}

function handleBookWordRowClick(item: WordDto) {
  if (suppressClickId === item.id) {
    suppressClickId = null
    return
  }
  selectedWordKey.value = 'book-' + item.id
  if (!isMeaningVisible(item)) recordViewed(item)
}

async function handleBookWordAction(item: WordDto) {
  selectedWordKey.value = 'book-' + item.id
  if (!isMeaningVisible(item)) {
    recordViewed(item)
    return
  }
  if (!markedWordIds.value.has(item.id)) {
    const updated = new Set(markedWordIds.value)
    updated.add(item.id)
    markedWordIds.value = updated
    localStorage.setItem(markedStorageKey(), JSON.stringify([...updated]))
    message.value = `“${item.en}”已标记为重点词`
    try {
      await setReviewFlag({ word_id: item.id, flag: -1 })
    } catch {
      message.value = `“${item.en}”已在本机标记，服务器同步暂时失败`
    }
    return
  }
  const updated = new Set(markedWordIds.value)
  updated.delete(item.id)
  markedWordIds.value = updated
  localStorage.setItem(markedStorageKey(), JSON.stringify([...updated]))
  message.value = `已取消“${item.en}”的重点标记`
  try {
    await setReviewFlag({ word_id: item.id, flag: 0 })
  } catch {
    message.value = `“${item.en}”已在本机取消标记，服务器同步暂时失败`
  }
}

function openDefinition(item: WordDto) {
  selectedWordKey.value = 'book-' + item.id
  recordViewed(item)
  definitionWord.value = item
}

function startLongPress(item: WordDto) {
  cancelLongPress()
  longPressTimer = setTimeout(() => {
    suppressClickId = item.id
    openDefinition(item)
  }, 650)
}

function cancelLongPress() {
  if (longPressTimer) clearTimeout(longPressTimer)
  longPressTimer = null
}

function pronounceWord(item: WordDto) {
  if (!('speechSynthesis' in window)) return
  window.speechSynthesis.cancel()
  const utterance = new SpeechSynthesisUtterance(item.en)
  utterance.lang = 'en-US'
  utterance.rate = props.level === 'CET-6' ? 0.92 : 0.86
  window.speechSynthesis.speak(utterance)
}

async function review(item: SharedSavedWord, remembered: boolean) {
  if (busyId.value != null) return
  busyId.value = item.id
  message.value = ''
  try {
    const updated = await reviewSavedWord(item.id, remembered)
    words.value = words.value.map((word) => word.id === item.id ? updated : word)
    message.value = remembered ? `“${item.word}”已安排下一阶段复习` : `“${item.word}”已加入近期复习`
  } catch (reason: any) {
    message.value = reason?.message || '复习记录保存失败'
  } finally {
    busyId.value = null
  }
}

onMounted(() => {
  scheduleViewedReset()
  void Promise.all([loadBookData(), loadWords()])
})

onBeforeUnmount(() => {
  cancelLongPress()
  if (viewedResetTimer) clearTimeout(viewedResetTimer)
  viewedResetTimer = null
})
</script>

<template>
  <VocabTabs active="wordbook" />
  <div class="library-shell">
    <main class="library-page">
      <header class="library-head">
        <div class="library-title">
          <img :src="lexicon" alt="" width="76" height="76">
          <h1>背单词</h1>
        </div>
        <div class="summary">
          <template v-if="collection === 'book'">
            <div><strong>{{ bookTotal }}</strong><span>{{ level }} 词表总量</span></div>
            <div><strong>{{ plan ? dailyWordCount : '—' }}</strong><span>计划每日词量</span></div>
          </template>
          <template v-else>
            <div><strong>{{ words.length }}</strong><span>全部生词</span></div>
            <div><strong>{{ dueCount }}</strong><span>今日待复习</span></div>
          </template>
        </div>
      </header>

      <div class="collection-switch" role="tablist" aria-label="背单词数据来源">
        <button type="button" :class="{ active: collection === 'book' }" @click="chooseCollection('book')">
          <span>词表</span><div><strong>{{ level }} 系统词表</strong></div>
        </button>
        <button type="button" :class="{ active: collection === 'saved' }" @click="chooseCollection('saved')">
          <span>生词</span><div><strong>我的生词</strong></div>
        </button>
      </div>

      <section v-if="collection === 'book'" class="plan-panel">
        <div class="plan-heading">
          <div>
            <h2>{{ plan ? `${level} · 第 ${currentPlanDay} 天` : `制定 ${level} 背词计划` }}</h2>
            <p v-if="plan">从 {{ plan.startDate }} 开始，共 {{ plan.totalDays }} 天，每天约 {{ dailyWordCount }} 词。</p>
          </div>
          <button v-if="plan && !settingsOpen" class="plan-edit" type="button" @click="settingsOpen = true">计划设置</button>
        </div>

        <div v-if="plan && !settingsOpen" class="plan-progress">
          <div class="progress-track"><span :style="{ width: `${planProgress}%` }"></span></div>
          <small>计划进度 {{ currentPlanDay }}/{{ plan.totalDays }} 天 · {{ planProgress }}%</small>
        </div>

        <form v-if="settingsOpen || !plan" class="plan-settings" @submit.prevent="savePlan">
          <label>
            <span>计划完成天数</span>
            <input v-model.number="draftDays" type="number" min="1" :max="Math.max(1, bookTotal)" required>
          </label>
          <div class="plan-result">
            <strong>约 {{ draftDailyWordCount }} 词 / 天</strong>
          </div>
          <div class="plan-actions">
            <button v-if="plan" type="button" @click="settingsOpen = false; draftDays = plan.totalDays">取消</button>
            <button class="primary" type="submit">{{ plan ? '保存并重新开始' : '保存并从今天开始' }}</button>
          </div>
          <p v-if="plan" class="plan-reset-note">重新开始会恢复已移除的单词。</p>
        </form>
      </section>

      <section v-if="collection === 'book' && plan && !settingsOpen" class="day-navigation">
        <button type="button" :class="{ active: studyMode === 'today' }" @click="showToday">
          <span>今日学习</span><strong>第 {{ currentPlanDay }} 天 · {{ dayRange(currentPlanDay).count }} 词</strong>
        </button>
        <div class="review-picker">
          <div><span>随机复习</span></div>
          <button
            v-for="day in reviewDays"
            :key="day"
            type="button"
            :class="{ active: studyMode === 'review' && activeDay === day }"
            @click="showReviewDay(day)"
          >第 {{ day }} 天</button>
          <button
            type="button"
            class="plan-days-trigger"
            :class="{ active: studyMode === 'review' }"
            aria-label="查看学习计划并选择复习天数"
            @click="openPlanDayPicker"
          >
            <span>计划</span>{{ studyMode === 'review' ? `第 ${activeDay} 天` : `全部 ${plan.totalDays} 天` }}
          </button>
          <em v-if="!reviewDays.length">完成第 1 天后开始复习</em>
        </div>
      </section>

      <section v-if="collection === 'book' && plan && !settingsOpen" class="daily-toolbar">
        <div>
          <strong>
            {{ studyMode === 'today' ? '今日新词' : `复习第 ${activeDay} 天` }}
            <b v-if="dailySavedWords.length">· 含 {{ dailySavedWords.length }} 个生词</b>
          </strong>
        </div>
        <input v-model="search" type="search" placeholder="搜索当天单词" aria-label="搜索当天单词">
      </section>

      <section v-if="collection === 'saved'" class="toolbar">
        <div class="unified-note"><span>词</span><div><strong>我的生词</strong></div></div>
        <input v-model="search" type="search" placeholder="搜索英文或中文释义" aria-label="搜索单词">
      </section>

      <section v-if="collection === 'saved'" class="story-builder">
        <header>
          <div class="story-builder-title">
            <span>文</span>
            <div>
              <h2>生词成文</h2>
            </div>
          </div>
          <div class="story-controls">
            <button class="story-add" type="button" @click="openAddWordDialog">＋ 添加生词</button>
            <button class="story-generate" type="button" :disabled="storyGenerating || !words.length" @click="createStoryFromSavedWords">
              {{ storyGenerating ? '正在生成…' : generatedStory ? '随机换词再生成' : '生成生词短文' }}
            </button>
          </div>
        </header>

        <p v-if="storyError" class="story-error" role="alert">{{ storyError }}</p>
        <article v-if="generatedStory" class="story-result">
          <header>
            <div>
              <small>{{ generatedStory.theme_label }} · {{ generatedStory.word_count }} 词</small>
              <h3>{{ generatedStory.title }}</h3>
            </div>
            <span>{{ generatedStory.generation_source === 'ai' ? 'AI 生成' : '快速生成' }}</span>
          </header>
          <div class="story-targets">
            <span>本篇生词</span>
            <div>
              <button v-for="item in generatedStoryWords" :key="item.id" type="button" :title="item.meaning">
                {{ item.word }}<small>{{ item.meaning }}</small>
              </button>
            </div>
          </div>
          <div class="story-copy">
            <p v-for="(paragraph, paragraphIndex) in storyParagraphs" :key="paragraphIndex">
              <template v-for="(segment, segmentIndex) in paragraph" :key="`${paragraphIndex}-${segmentIndex}`">
                <mark v-if="segment.target">{{ segment.text }}</mark><span v-else>{{ segment.text }}</span>
              </template>
            </p>
          </div>
        </article>
      </section>

      <p v-if="message" class="message" role="status">{{ message }}</p>
      <div v-if="loading" class="empty">正在加载{{ collection === 'book' ? `${level} 词表` : '生词库' }}…</div>

      <div v-if="!loading && collection === 'book' && plan && !settingsOpen && filteredStudyItems.length" class="daily-word-list">
        <template v-for="(entry, index) in filteredStudyItems" :key="entry.key">
          <article
            v-if="entry.kind === 'book'"
            class="daily-word-row"
            :class="wordState(entry.item)"
            @click="handleBookWordRowClick(entry.item)"
          >
            <span class="word-number">{{ String(index + 1).padStart(2, '0') }}</span>
            <div
              class="daily-word-main"
              title="长按查看完整释义"
              @pointerdown="startLongPress(entry.item)"
              @pointerup="cancelLongPress"
              @pointerleave="cancelLongPress"
              @pointercancel="cancelLongPress"
              @contextmenu.prevent="openDefinition(entry.item)"
            >
              <div class="word-title-line">
                <h2>{{ entry.item.en }}</h2>
                <span v-if="wordState(entry.item) === 'marked'">重点标记</span>
              </div>
              <p v-if="isMeaningVisible(entry.item)">{{ entry.item.zh_full || entry.item.zh }}</p>
              <small v-if="studyCue?.key === entry.key" class="word-cue">{{ studyCue.text }}</small>
            </div>
            <div class="word-row-actions">
              <button class="word-action" type="button" @click.stop="handleBookWordAction(entry.item)">
                {{ wordActionLabel(entry.item) }}
              </button>
              <button
                class="mastery-action"
                type="button"
                :aria-label="`将 ${entry.item.en} 标记为已掌握`"
                @click.stop="requestBookMastery(entry.item)"
              ><span>✓</span>已掌握</button>
            </div>
          </article>

          <article
            v-else
            class="daily-word-row saved-study-row"
            :class="{ revealed: revealedSavedWordIds.has(entry.item.id) }"
            @click="handleSavedStudyWordClick(entry.item)"
          >
            <span class="word-number">{{ String(index + 1).padStart(2, '0') }}</span>
            <div class="daily-word-main">
              <div class="word-title-line">
                <h2>{{ entry.item.word }}</h2>
                <span class="saved-source-tag">{{ savedSourceLabel(entry.item.source_module) }}生词</span>
              </div>
              <p v-if="revealedSavedWordIds.has(entry.item.id)">{{ entry.item.meaning }}</p>
              <small v-if="studyCue?.key === entry.key" class="word-cue">{{ studyCue.text }}</small>
            </div>
            <div class="word-row-actions">
              <button class="word-action" type="button" @click.stop="handleSavedStudyWordClick(entry.item)">
                {{ revealedSavedWordIds.has(entry.item.id) ? '已显示释义' : '查看意思' }}
              </button>
              <button
                class="mastery-action"
                type="button"
                :aria-label="`将生词 ${entry.item.word} 标记为已掌握`"
                @click.stop="requestSavedMastery(entry.item)"
              ><span>✓</span>已掌握</button>
            </div>
          </article>
        </template>
      </div>

      <section
        v-if="collection === 'book' && plan && !settingsOpen && !loading && studyMode === 'today'"
        class="day-complete-panel"
      >
        <div>
          <strong v-if="currentPlanDay < plan.totalDays">
            {{ viewedTodayCount === dailyStudyWordCount ? '今日学习完成' : '还有单词未查看释义' }}
          </strong>
          <strong v-else>已经到达计划最后一天</strong>
          <small>已查看 {{ viewedTodayCount }}/{{ dailyStudyWordCount }} 词</small>
        </div>
        <button
          v-if="currentPlanDay < plan.totalDays"
          type="button"
          :disabled="loadingBook || viewedTodayCount < dailyStudyWordCount"
          @click="startNextDay"
        >完成第 {{ currentPlanDay }} 天，开始第 {{ currentPlanDay + 1 }} 天</button>
        <span v-else class="plan-finished">完成全部计划</span>
      </section>

      <div v-if="!loading && collection === 'saved' && filteredWords.length" class="word-grid">
        <article v-for="(item, index) in filteredWords" :key="item.id" class="word-card">
          <header>
            <span class="level-tag">{{ item.level.toUpperCase() }}</span>
            <small>阶段 {{ item.stage }}</small>
          </header>
          <h2>{{ item.word }}</h2>
          <p class="meaning">{{ item.meaning }}</p>
          <div v-if="item.example || item.example_translation || savedCues[index]" class="example">
            <p v-if="item.example">{{ item.example }}</p>
            <small v-if="item.example_translation">{{ item.example_translation }}</small>
            <small v-if="savedCues[index]" class="word-cue">{{ savedCues[index] }}</small>
          </div>
          <footer>
            <button :disabled="busyId != null" @click="review(item, false)">还没记住</button>
            <button class="remembered" :disabled="busyId != null" @click="requestSavedMastery(item)">已经掌握</button>
          </footer>
        </article>
      </div>
      <div
        v-if="!loading && ((collection === 'book' && (!plan || (!settingsOpen && !filteredStudyItems.length))) || (collection === 'saved' && !filteredWords.length))"
        class="empty"
      >
        <span>词</span>
        <h2>{{ collection === 'book' ? (plan ? (dailyStudyItems.length ? '当天没有匹配单词' : '当天单词已全部掌握') : '先设置背词计划') : '这里还没有生词' }}</h2>
        <p v-if="search">清空搜索条件后重试。</p>
      </div>
    </main>

    <div v-if="addWordOpen" class="definition-backdrop" @click.self="closeAddWordDialog">
      <form class="add-word-dialog" role="dialog" aria-modal="true" aria-labelledby="add-word-title" @submit.prevent="addManualWord">
        <button class="dialog-close" type="button" aria-label="关闭添加生词" @click="closeAddWordDialog">×</button>
        <h2 id="add-word-title">添加 {{ level }} 生词</h2>
        <label>
          <span>英文单词</span>
          <input v-model="manualWord" type="text" maxlength="80" autocomplete="off" placeholder="例如：sustainable" required>
        </label>
        <label>
          <span>中文释义</span>
          <input v-model="manualMeaning" type="text" maxlength="400" autocomplete="off" placeholder="例如：可持续的" required>
        </label>
        <label>
          <span>英文例句 <small>选填</small></span>
          <textarea v-model="manualExample" maxlength="4000" rows="3" placeholder="例如：A sustainable plan can reduce waste."></textarea>
        </label>
        <p v-if="addWordError" class="add-word-error" role="alert">{{ addWordError }}</p>
        <div class="add-word-actions">
          <button type="button" :disabled="addWordSaving" @click="closeAddWordDialog">取消</button>
          <button class="confirm" type="submit" :disabled="addWordSaving">{{ addWordSaving ? '正在添加…' : '加入生词库' }}</button>
        </div>
      </form>
    </div>

    <div v-if="definitionWord" class="definition-backdrop" @click.self="definitionWord = null">
      <section class="definition-dialog" role="dialog" aria-modal="true" aria-labelledby="definition-title">
        <button class="dialog-close" type="button" aria-label="关闭" @click="definitionWord = null">×</button>
        <h2 id="definition-title">{{ definitionWord.en }}</h2>
        <p>{{ definitionWord.zh_full || definitionWord.zh }}</p>
        <p v-if="definitionCue" class="word-cue">{{ definitionCue }}</p>
        <div class="dialog-meta">{{ level }} 系统词表 · List {{ definitionWord.list_no }}</div>
        <button class="pronounce-button" type="button" @click="pronounceWord(definitionWord)">播放英文发音</button>
      </section>
    </div>

    <div v-if="pendingMasteryWord" class="definition-backdrop" @click.self="pendingMasteryWord = null">
      <section class="mastery-dialog" role="dialog" aria-modal="true" aria-labelledby="mastery-dialog-title">
        <button class="dialog-close" type="button" aria-label="关闭" @click="pendingMasteryWord = null">×</button>
        <div class="mastery-check">✓</div>
        <h2 id="mastery-dialog-title">{{ pendingMasteryLabel }}</h2>
        <p>确定已经记住这个单词吗？</p>
        <small v-if="pendingMasteryWord.kind === 'saved'">确认后将从每日背词和生词库中删除。</small>
        <small v-else>将从本轮学习和复习中移除，重新开始计划后恢复。</small>
        <div class="mastery-dialog-actions">
          <button type="button" @click="pendingMasteryWord = null">再想想</button>
          <button class="confirm" type="button" :disabled="masteryBusy" @click="confirmMastery">{{ masteryBusy ? '正在移除…' : '确认已掌握' }}</button>
        </div>
      </section>
    </div>

    <div v-if="planDayPickerOpen" class="definition-backdrop" @click.self="planDayPickerOpen = false">
      <section class="plan-day-picker-dialog" role="dialog" aria-modal="true" aria-labelledby="plan-day-picker-title">
        <header>
          <div>
            <h2 id="plan-day-picker-title">选择计划天数</h2>
          </div>
          <button type="button" aria-label="关闭计划天数选择" @click="planDayPickerOpen = false">×</button>
        </header>

        <div class="plan-day-summary">
          <div><strong>{{ Math.max(0, currentPlanDay - 1) }}</strong><span>已完成</span></div>
          <div><strong>{{ currentPlanDay }}</strong><span>当前学习</span></div>
          <div><strong>{{ Math.max(0, (plan?.totalDays || 0) - currentPlanDay) }}</strong><span>未开始</span></div>
        </div>

        <div class="plan-day-grid">
          <button
            v-for="day in planStudyDays"
            :key="day"
            type="button"
            class="plan-day"
            :class="{
              completed: day < currentPlanDay,
              current: day === currentPlanDay,
              future: day > currentPlanDay,
              selected: studyMode === 'review' && activeDay === day,
            }"
            :disabled="day > currentPlanDay"
            :aria-label="day < currentPlanDay ? `复习第 ${day} 天` : day === currentPlanDay ? `返回第 ${day} 天当前学习` : `第 ${day} 天尚未开始`"
            @click="choosePlanDay(day)"
          >
            <strong>{{ day }}</strong>
            <small v-if="day === currentPlanDay">今日</small>
          </button>
        </div>
        <footer class="plan-day-legend">
          <span><i class="completed"></i>已完成，可复习</span>
          <span><i class="current"></i>当前学习</span>
          <span><i class="future"></i>未开始</span>
        </footer>
      </section>
    </div>
  </div>
</template>

<style scoped>
.library-shell { min-height: calc(100vh - var(--cet-nav-h, 52px)); padding: 34px 24px 72px; background: var(--cet-body-bg); color: var(--cet-text); font-family: var(--cet-font); }
.library-page { max-width: 1180px; margin: 0 auto; }
.library-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 28px; }
.eyebrow { margin: 0 0 7px; color: var(--cet-brand); font-size: 12px; font-weight: 750; letter-spacing: .14em; }
h1 { margin: 0; color: var(--cet-ink); font-size: 30px; font-weight: 680; }
.library-head p:last-child { margin: 8px 0 0; color: var(--cet-muted); font-size: 14px; }
.summary { display: flex; overflow: hidden; border: 1px solid var(--cet-card-border); border-radius: 13px; background: var(--cet-card-bg); }
.summary div { min-width: 104px; padding: 12px 17px; text-align: center; border-left: 1px solid var(--cet-line); }
.summary div:first-child { border-left: 0; }
.summary strong, .summary span { display: block; }
.summary strong { color: var(--cet-ink); font-size: 20px; }
.summary span { color: var(--cet-muted); font-size: 11px; }
.collection-switch { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-top: 26px; }
.collection-switch button { display: flex; align-items: center; gap: 12px; min-width: 0; padding: 14px 16px; border: 1px solid var(--cet-card-border); border-radius: 12px; background: var(--cet-card-bg); color: var(--cet-text); text-align: left; cursor: pointer; transition: border-color .16s ease, background-color .16s ease, box-shadow .16s ease; }
.collection-switch button:hover { border-color: var(--cet-brand); }
.collection-switch button.active { border-color: var(--cet-brand); background: var(--cet-brand-tint); box-shadow: 0 0 0 1px var(--cet-brand); }
.collection-switch button > span { display: grid; flex: 0 0 auto; place-items: center; width: 36px; height: 36px; border-radius: 10px; background: var(--cet-surface-2); color: var(--cet-muted); font-size: 12px; font-weight: 750; }
.collection-switch button.active > span { background: var(--cet-brand); color: var(--cet-brand-fg); }
.collection-switch button div { min-width: 0; }
.collection-switch strong, .collection-switch small { display: block; }
.collection-switch strong { color: var(--cet-ink); font: 650 14px/1.3 var(--cet-font); }
.collection-switch small { overflow: hidden; margin-top: 4px; color: var(--cet-muted); font: 11px/1.3 var(--cet-font); text-overflow: ellipsis; white-space: nowrap; }
.plan-panel { margin-top: 16px; padding: 20px; border: 1px solid var(--cet-card-border); border-radius: 14px; background: var(--cet-card-bg); }
.plan-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; }
.plan-kicker { color: var(--cet-brand); font-size: 10px; font-weight: 750; letter-spacing: .13em; }
.plan-heading h2 { margin: 6px 0 0; color: var(--cet-ink); font-size: 19px; }
.plan-heading p { margin: 6px 0 0; color: var(--cet-muted); font-size: 12px; }
.plan-edit { flex: 0 0 auto; padding: 8px 13px; border: 1px solid var(--cet-brand); border-radius: 8px; background: transparent; color: var(--cet-brand-deep); font: 600 12px var(--cet-font); cursor: pointer; }
.plan-progress { margin-top: 18px; }
.progress-track { overflow: hidden; height: 7px; border-radius: 99px; background: var(--cet-surface-2); }
.progress-track span { display: block; height: 100%; border-radius: inherit; background: var(--cet-brand); transition: width .3s ease; }
.plan-progress small { display: block; margin-top: 7px; color: var(--cet-muted); font-size: 11px; text-align: right; }
.plan-settings { display: grid; grid-template-columns: minmax(190px, .7fr) minmax(230px, 1fr) auto; align-items: end; gap: 14px; margin-top: 18px; padding-top: 18px; border-top: 1px solid var(--cet-line); }
.plan-settings label > span, .plan-result > span { display: block; margin-bottom: 7px; color: var(--cet-muted); font-size: 11px; }
.plan-settings input { width: 100%; height: 42px; padding: 0 12px; border: 1px solid var(--cet-input-border); border-radius: 9px; outline: none; background: var(--cet-input-bg); color: var(--cet-input-text); font: 600 14px var(--cet-font); box-sizing: border-box; }
.plan-settings input:focus { border-color: var(--cet-brand); box-shadow: 0 0 0 2px var(--cet-brand-tint); }
.plan-result { min-height: 42px; }
.plan-result strong, .plan-result small { display: block; }
.plan-result strong { color: var(--cet-brand-deep); font-size: 16px; }
.plan-result small { margin-top: 3px; color: var(--cet-muted); font-size: 10px; }
.plan-actions { display: flex; justify-content: flex-end; gap: 8px; }
.plan-actions button { height: 42px; padding: 0 14px; border: 1px solid var(--cet-line); border-radius: 9px; background: var(--cet-surface); color: var(--cet-text); font: 600 12px var(--cet-font); cursor: pointer; }
.plan-actions .primary { border-color: var(--cet-brand); background: var(--cet-brand); color: var(--cet-brand-fg); }
.plan-settings .plan-reset-note { grid-column: 1 / -1; margin: -2px 0 0; color: var(--cet-muted); font-size: 10px; }
.day-navigation { display: grid; grid-template-columns: minmax(210px, .55fr) minmax(0, 1.45fr); gap: 12px; margin-top: 16px; }
.day-navigation > button { display: flex; flex-direction: column; align-items: flex-start; justify-content: center; padding: 15px 17px; border: 1px solid var(--cet-card-border); border-radius: 12px; background: var(--cet-card-bg); color: var(--cet-text); text-align: left; cursor: pointer; }
.day-navigation > button span { color: var(--cet-muted); font-size: 10px; }
.day-navigation > button strong { margin-top: 4px; color: var(--cet-ink); font-size: 14px; }
.day-navigation > button.active { border-color: var(--cet-brand); background: var(--cet-brand-tint); }
.review-picker { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 12px 14px; border: 1px solid var(--cet-card-border); border-radius: 12px; background: var(--cet-card-bg); }
.review-picker > div { min-width: 150px; margin-right: auto; }
.review-picker span, .review-picker small { display: block; }
.review-picker span { color: var(--cet-ink); font-size: 12px; font-weight: 650; }
.review-picker small { margin-top: 3px; color: var(--cet-muted); font-size: 10px; }
.review-picker button { flex: 0 0 auto; padding: 8px 11px; border: 1px solid var(--cet-line); border-radius: 8px; background: var(--cet-surface); color: var(--cet-text); font: 600 11px var(--cet-font); cursor: pointer; }
.review-picker button.active { border-color: var(--cet-brand); background: var(--cet-brand); color: var(--cet-brand-fg); }
.review-picker .plan-days-trigger { display: flex; align-items: center; gap: 6px; min-width: 112px; }
.review-picker .plan-days-trigger span { display: inline-grid; place-items: center; padding: 3px 5px; border-radius: 5px; background: var(--cet-brand-tint); color: var(--cet-brand-deep); font-size: 9px; }
.review-picker .plan-days-trigger.active span { background: rgba(255, 255, 255, .2); color: inherit; }
.review-picker em { color: var(--cet-muted); font-size: 11px; font-style: normal; }
.daily-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 18px; margin-top: 16px; padding: 13px 16px; border-bottom: 1px solid var(--cet-line); }
.daily-toolbar > div > span, .daily-toolbar strong, .daily-toolbar small { display: block; }
.daily-toolbar > div > span { color: var(--cet-brand); font-size: 9px; font-weight: 750; letter-spacing: .12em; }
.daily-toolbar strong { margin-top: 3px; color: var(--cet-ink); font-size: 14px; }
.daily-toolbar strong b { color: var(--cet-brand-deep); font-size: 10px; font-weight: 650; }
.daily-toolbar small { margin-top: 3px; color: var(--cet-muted); font-size: 10px; }
.daily-toolbar input { width: min(280px, 40vw); height: 36px; padding: 0 11px; border: 1px solid var(--cet-input-border); border-radius: 8px; outline: none; background: var(--cet-input-bg); color: var(--cet-input-text); font: 12px var(--cet-font); }
.daily-toolbar input:focus { border-color: var(--cet-brand); box-shadow: 0 0 0 2px var(--cet-brand-tint); }
.toolbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-top: 26px; padding: 14px; border: 1px solid var(--cet-card-border); border-radius: 12px; background: var(--cet-card-bg); }
.unified-note { display: flex; align-items: center; gap: 10px; }
.unified-note > span { display: grid; place-items: center; width: 34px; height: 34px; border-radius: 9px; background: var(--cet-brand-tint); color: var(--cet-brand-deep); font-size: 12px; font-weight: 750; }
.unified-note strong, .unified-note small { display: block; }
.unified-note strong { color: var(--cet-ink); font-size: 13px; }
.unified-note small { margin-top: 2px; color: var(--cet-muted); font-size: 11px; }
.unified-note select { min-width: 122px; height: 36px; margin-left: 8px; padding: 0 30px 0 11px; border: 1px solid var(--cet-input-border); border-radius: 8px; outline: none; background: var(--cet-input-bg); color: var(--cet-input-text); font: 12px var(--cet-font); cursor: pointer; }
.unified-note select:focus { border-color: var(--cet-brand); box-shadow: 0 0 0 2px var(--cet-brand-tint); }
.unified-note select:disabled { cursor: wait; opacity: .55; }
.word-card footer button { border: 1px solid var(--cet-line); border-radius: 8px; background: var(--cet-surface); color: var(--cet-text); padding: 8px 13px; font: inherit; font-size: 12px; cursor: pointer; }
.toolbar input { width: min(320px, 48vw); height: 38px; padding: 0 12px; border: 1px solid var(--cet-input-border); border-radius: 8px; outline: none; background: var(--cet-input-bg); color: var(--cet-input-text); font: inherit; }
.toolbar input:focus { border-color: var(--cet-brand); box-shadow: 0 0 0 2px var(--cet-brand-tint); }
.story-builder { margin-top: 14px; padding: 20px; border: 1px solid var(--cet-card-border); border-radius: 14px; background: var(--cet-card-bg); }
.story-builder > header { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; }
.story-builder-title { display: flex; align-items: flex-start; gap: 13px; min-width: 0; }
.story-builder-title > span { display: grid; flex: 0 0 auto; place-items: center; width: 42px; height: 42px; border-radius: 11px; background: var(--cet-brand); color: var(--cet-brand-fg); font-size: 15px; font-weight: 750; }
.story-builder-title small { color: var(--cet-brand); font-size: 9px; font-weight: 750; letter-spacing: .12em; }
.story-builder-title h2 { margin: 4px 0 0; color: var(--cet-ink); font-size: 18px; }
.story-builder-title p { margin: 5px 0 0; color: var(--cet-muted); font-size: 11px; line-height: 1.55; }
.story-controls { display: flex; flex: 0 0 auto; align-items: flex-end; gap: 8px; }
.story-add { height: 38px; padding: 0 14px; border: 1px solid var(--cet-brand); border-radius: 8px; background: var(--cet-card-bg); color: var(--cet-brand-deep); font: 650 11px var(--cet-font); cursor: pointer; }
.story-add:hover { background: var(--cet-brand-tint); }
.story-generate { height: 38px; padding: 0 14px; border: 1px solid var(--cet-brand); border-radius: 8px; background: var(--cet-brand); color: var(--cet-brand-fg); font: 650 11px var(--cet-font); cursor: pointer; }
.story-generate:disabled { cursor: not-allowed; opacity: .55; }
.story-error { margin: 14px 0 0; padding: 10px 12px; border-radius: 8px; background: var(--cet-verdict-bad-bg, #fff0f0); color: var(--cet-verdict-bad-fg, #a23b3b); font-size: 11px; }
.story-result { margin-top: 18px; padding-top: 17px; border-top: 1px solid var(--cet-line); }
.story-result > header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.story-result > header small { color: var(--cet-brand); font-size: 9px; font-weight: 700; letter-spacing: .08em; }
.story-result > header h3 { margin: 5px 0 0; color: var(--cet-ink); font: 700 23px/1.25 Georgia, 'Times New Roman', serif; }
.story-result > header > span { flex: 0 0 auto; padding: 5px 8px; border-radius: 99px; background: var(--cet-brand-tint); color: var(--cet-brand-deep); font-size: 9px; font-weight: 700; }
.story-targets { display: grid; grid-template-columns: 70px minmax(0, 1fr); align-items: start; gap: 10px; margin-top: 15px; }
.story-targets > span { padding-top: 7px; color: var(--cet-muted); font-size: 10px; }
.story-targets > div { display: flex; flex-wrap: wrap; gap: 6px; }
.story-targets button { padding: 7px 10px; border: 1px solid color-mix(in srgb, var(--cet-brand) 35%, var(--cet-line)); border-radius: 8px; background: var(--cet-brand-tint); color: var(--cet-brand-deep); font: 650 11px var(--cet-font); text-align: left; cursor: default; }
.story-targets button small { display: block; max-width: 210px; margin-top: 3px; overflow: hidden; color: var(--cet-muted); font-size: 9px; font-weight: 500; line-height: 1.35; text-overflow: ellipsis; white-space: nowrap; }
.story-copy { margin-top: 16px; padding: 18px 20px; border-radius: 11px; background: var(--cet-surface-2); }
.story-copy p { margin: 0 0 10px; color: var(--cet-text); font: 15px/1.85 Georgia, 'Times New Roman', serif; }
.story-copy p:last-child { margin-bottom: 0; }
.story-copy mark { padding: 1px 3px; border-radius: 4px; background: var(--cet-brand-tint); color: var(--cet-brand-deep); font-weight: 700; }
.daily-word-list { display: flex; flex-direction: column; gap: 9px; margin-top: 12px; }
.daily-word-row { position: relative; display: grid; grid-template-columns: 44px minmax(0, 1fr) auto; align-items: center; gap: 14px; min-height: 76px; overflow: hidden; padding: 11px 14px 11px 10px; border: 1px solid var(--cet-card-border); border-radius: 11px; background: var(--cet-card-bg); cursor: pointer; transition: border-color .16s ease, background-color .16s ease, transform .16s ease; }
.daily-word-row:hover { border-color: var(--cet-brand); transform: translateY(-1px); }
.daily-word-row.revealed { border-color: color-mix(in srgb, var(--cet-brand) 55%, var(--cet-card-border)); }
.daily-word-row.marked { border-color: var(--cet-brand); background: linear-gradient(90deg, var(--cet-brand-tint), var(--cet-card-bg) 46%); box-shadow: inset 3px 0 0 var(--cet-brand); }
.daily-word-row.saved-study-row { border-left: 3px solid var(--cet-brand); background: linear-gradient(90deg, var(--cet-brand-tint), var(--cet-card-bg) 28%); }
.word-number { position: relative; z-index: 1; color: var(--cet-muted); font: 600 11px/1 var(--cet-font); text-align: center; }
.daily-word-main { position: relative; z-index: 1; min-width: 0; padding: 4px 0; user-select: none; -webkit-user-select: none; }
.word-title-line { display: flex; align-items: center; gap: 9px; }
.word-title-line h2 { margin: 0; color: var(--cet-ink); font: 680 22px/1.2 Georgia, 'Times New Roman', serif; }
.word-title-line span { padding: 3px 7px; border-radius: 99px; background: var(--cet-brand); color: var(--cet-brand-fg); font-size: 9px; font-weight: 700; }
.word-title-line .saved-source-tag { border: 1px solid color-mix(in srgb, var(--cet-brand) 35%, var(--cet-line)); background: var(--cet-brand-tint); color: var(--cet-brand-deep); }
.daily-word-main p { margin: 7px 0 0; color: var(--cet-text); font-size: 13px; line-height: 1.5; }
.daily-word-main > small { display: block; margin-top: 6px; color: var(--cet-muted); font-size: 10px; }
.word-row-actions { position: relative; z-index: 1; display: flex; align-items: center; gap: 7px; }
.word-action { min-width: 86px; padding: 9px 11px; border: 1px solid var(--cet-brand); border-radius: 8px; background: transparent; color: var(--cet-brand-deep); font: 650 11px var(--cet-font); cursor: pointer; }
.daily-word-row.revealed .word-action { background: var(--cet-brand); color: var(--cet-brand-fg); }
.daily-word-row.marked .word-action { border-color: var(--cet-line); background: var(--cet-surface-2); color: var(--cet-muted); }
.mastery-action { display: flex; align-items: center; gap: 5px; padding: 9px 10px; border: 1px solid var(--cet-line); border-radius: 8px; background: var(--cet-surface); color: var(--cet-muted); font: 600 11px var(--cet-font); cursor: pointer; transition: border-color .16s ease, background-color .16s ease, color .16s ease; }
.mastery-action span { display: grid; place-items: center; width: 15px; height: 15px; border: 1px solid currentColor; border-radius: 50%; font-size: 9px; }
.mastery-action:hover { border-color: var(--cet-brand); background: var(--cet-brand-tint); color: var(--cet-brand-deep); }
.day-complete-panel { display: flex; align-items: center; justify-content: space-between; gap: 22px; margin-top: 16px; padding: 18px 20px; border: 1px solid var(--cet-brand); border-radius: 13px; background: var(--cet-brand-tint); }
.day-complete-panel > div > span, .day-complete-panel strong, .day-complete-panel small { display: block; }
.day-complete-panel > div > span { color: var(--cet-brand); font-size: 9px; font-weight: 750; letter-spacing: .12em; }
.day-complete-panel strong { margin-top: 4px; color: var(--cet-ink); font-size: 14px; }
.day-complete-panel small { margin-top: 5px; color: var(--cet-muted); font-size: 11px; }
.day-complete-panel > button { flex: 0 0 auto; padding: 11px 16px; border: 1px solid var(--cet-brand); border-radius: 9px; background: var(--cet-brand); color: var(--cet-brand-fg); font: 650 12px var(--cet-font); cursor: pointer; }
.day-complete-panel > button:disabled { cursor: wait; opacity: .55; }
.plan-finished { flex: 0 0 auto; padding: 9px 13px; border-radius: 9px; background: var(--cet-card-bg); color: var(--cet-brand-deep); font-size: 12px; font-weight: 700; }
.word-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin-top: 16px; }
.word-card { min-width: 0; padding: 18px; border: 1px solid var(--cet-card-border); border-radius: 13px; background: var(--cet-card-bg); }
.word-card header, .word-card footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.word-card header small { color: var(--cet-muted); font-size: 11px; }
.level-tag { display: inline-block; border-radius: 999px; padding: 4px 8px; font-size: 10px; font-weight: 700; }
.level-tag { background: var(--cet-surface-2); color: var(--cet-muted); }
.word-card h2 { margin: 17px 0 6px; color: var(--cet-ink); font: 680 25px/1.2 Georgia, 'Times New Roman', serif; }
.meaning { min-height: 42px; margin: 0; color: var(--cet-text); font-size: 13px; line-height: 1.65; }
.example { min-height: 104px; margin-top: 15px; padding: 12px; border-radius: 8px; background: var(--cet-surface-2); }
.example > span { color: var(--cet-brand); font-size: 9px; font-weight: 750; letter-spacing: .12em; }
.example p { margin: 7px 0 0; color: var(--cet-text); font: 13px/1.55 Georgia, 'Times New Roman', serif; }
.example small { display: block; margin-top: 5px; color: var(--cet-muted); line-height: 1.5; }
.dictionary-definition p { font-family: var(--cet-font); }
.word-card footer { justify-content: flex-end; margin-top: 15px; padding-top: 13px; border-top: 1px solid var(--cet-line); }
.word-card footer button:disabled { cursor: wait; opacity: .5; }
.word-card footer .remembered { border-color: var(--cet-brand); background: var(--cet-brand); color: var(--cet-brand-fg); }
.message { margin: 14px 0 0; color: var(--cet-brand-deep); font-size: 12px; }
.empty { margin-top: 18px; padding: 64px 24px; border: 1px solid var(--cet-card-border); border-radius: 13px; background: var(--cet-card-bg); color: var(--cet-muted); text-align: center; }
.empty > span { display: grid; place-items: center; width: 46px; height: 46px; margin: 0 auto 10px; border-radius: 12px; background: var(--cet-brand-tint); color: var(--cet-brand-deep); font-weight: 700; }
.empty h2 { margin: 0; color: var(--cet-ink); font-size: 18px; }
.empty p { margin: 7px 0 0; font-size: 13px; }
.definition-backdrop { position: fixed; z-index: 1000; inset: 0; display: grid; place-items: center; padding: 22px; background: rgba(9, 16, 24, .52); backdrop-filter: blur(5px); }
.definition-dialog { position: relative; width: min(430px, 100%); padding: 30px; border: 1px solid var(--cet-card-border); border-radius: 17px; background: var(--cet-card-bg); box-shadow: 0 24px 70px rgba(0, 0, 0, .24); text-align: center; }
.definition-dialog > span { color: var(--cet-brand); font-size: 10px; font-weight: 750; letter-spacing: .13em; }
.definition-dialog h2 { margin: 12px 0 0; color: var(--cet-ink); font: 700 34px/1.2 Georgia, 'Times New Roman', serif; }
.definition-dialog p { margin: 17px 0 0; padding: 16px; border-radius: 10px; background: var(--cet-surface-2); color: var(--cet-text); font-size: 15px; line-height: 1.7; }
.dialog-meta { margin-top: 12px; color: var(--cet-muted); font-size: 11px; }
.dialog-close { position: absolute; top: 11px; right: 12px; width: 30px; height: 30px; border: 0; border-radius: 8px; background: var(--cet-surface-2); color: var(--cet-muted); font-size: 20px; cursor: pointer; }
.pronounce-button { margin-top: 17px; padding: 10px 15px; border: 1px solid var(--cet-brand); border-radius: 9px; background: var(--cet-brand); color: var(--cet-brand-fg); font: 650 12px var(--cet-font); cursor: pointer; }
.add-word-dialog { position: relative; width: min(480px, 100%); padding: 28px; border: 1px solid var(--cet-card-border); border-radius: 17px; background: var(--cet-card-bg); box-shadow: 0 24px 70px rgba(0, 0, 0, .24); }
.add-word-dialog > span { color: var(--cet-brand); font-size: 9px; font-weight: 750; letter-spacing: .13em; }
.add-word-dialog h2 { margin: 6px 0 0; color: var(--cet-ink); font-size: 23px; }
.add-word-dialog > p { margin: 7px 0 18px; color: var(--cet-muted); font-size: 11px; line-height: 1.6; }
.add-word-dialog label { display: block; margin-top: 12px; }
.add-word-dialog label > span { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; color: var(--cet-text); font-size: 11px; font-weight: 650; }
.add-word-dialog label small { color: var(--cet-muted); font-size: 9px; font-weight: 500; }
.add-word-dialog input, .add-word-dialog textarea { box-sizing: border-box; width: 100%; padding: 10px 11px; border: 1px solid var(--cet-input-border); border-radius: 9px; outline: none; background: var(--cet-input-bg); color: var(--cet-input-text); font: 12px/1.5 var(--cet-font); resize: vertical; }
.add-word-dialog input:focus, .add-word-dialog textarea:focus { border-color: var(--cet-brand); box-shadow: 0 0 0 2px var(--cet-brand-tint); }
.add-word-dialog .add-word-error { margin: 12px 0 0; color: var(--cet-verdict-bad-fg, #a23b3b); font-size: 11px; }
.add-word-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; margin-top: 20px; }
.add-word-actions button { min-height: 40px; border: 1px solid var(--cet-line); border-radius: 9px; background: var(--cet-surface); color: var(--cet-text); font: 650 12px var(--cet-font); cursor: pointer; }
.add-word-actions .confirm { border-color: var(--cet-brand); background: var(--cet-brand); color: var(--cet-brand-fg); }
.add-word-actions button:disabled { cursor: wait; opacity: .55; }
.mastery-dialog { position: relative; width: min(420px, 100%); padding: 30px; border: 1px solid var(--cet-card-border); border-radius: 17px; background: var(--cet-card-bg); box-shadow: 0 24px 70px rgba(0, 0, 0, .24); text-align: center; }
.mastery-dialog > span { color: var(--cet-brand); font-size: 9px; font-weight: 750; letter-spacing: .13em; }
.mastery-check { display: grid; place-items: center; width: 48px; height: 48px; margin: 16px auto 0; border-radius: 50%; background: var(--cet-brand-tint); color: var(--cet-brand-deep); font-size: 23px; }
.mastery-dialog h2 { margin: 12px 0 0; color: var(--cet-ink); font: 700 29px/1.2 Georgia, 'Times New Roman', serif; }
.mastery-dialog p { margin: 10px 0 0; color: var(--cet-text); font-size: 14px; }
.mastery-dialog > small { display: block; margin-top: 10px; color: var(--cet-muted); font-size: 11px; line-height: 1.65; }
.mastery-dialog-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; margin-top: 20px; }
.mastery-dialog-actions button { min-height: 40px; border: 1px solid var(--cet-line); border-radius: 9px; background: var(--cet-surface); color: var(--cet-text); font: 650 12px var(--cet-font); cursor: pointer; }
.mastery-dialog-actions .confirm { border-color: var(--cet-brand); background: var(--cet-brand); color: var(--cet-brand-fg); }
.plan-day-picker-dialog { width: min(570px, 100%); padding: 24px; border: 1px solid var(--cet-card-border); border-radius: 18px; background: var(--cet-card-bg); box-shadow: 0 24px 70px rgba(0, 0, 0, .26); }
.plan-day-picker-dialog > header { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; }
.plan-day-picker-dialog > header span { color: var(--cet-brand); font-size: 9px; font-weight: 750; letter-spacing: .13em; }
.plan-day-picker-dialog > header h2 { margin: 5px 0 0; color: var(--cet-ink); font-size: 21px; }
.plan-day-picker-dialog > header p { margin: 5px 0 0; color: var(--cet-muted); font-size: 11px; }
.plan-day-picker-dialog > header button { flex: 0 0 auto; width: 31px; height: 31px; border: 0; border-radius: 8px; background: var(--cet-surface-2); color: var(--cet-muted); font-size: 20px; cursor: pointer; }
.plan-day-summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1px; overflow: hidden; margin-top: 18px; border: 1px solid var(--cet-line); border-radius: 11px; background: var(--cet-line); }
.plan-day-summary div { padding: 9px 12px; background: var(--cet-surface-2); text-align: center; }
.plan-day-summary strong, .plan-day-summary span { display: block; }
.plan-day-summary strong { color: var(--cet-ink); font-size: 15px; }
.plan-day-summary span { margin-top: 2px; color: var(--cet-muted); font-size: 9px; }
.plan-day-grid { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 7px; max-height: min(390px, 50vh); overflow-y: auto; margin-top: 16px; padding: 2px 4px 2px 2px; }
.plan-day { display: flex; min-width: 0; min-height: 49px; flex-direction: column; align-items: center; justify-content: center; gap: 1px; border: 1px solid var(--cet-line); border-radius: 9px; background: var(--cet-surface-2); color: var(--cet-muted); cursor: pointer; font-family: var(--cet-font); transition: border-color .16s ease, background-color .16s ease, transform .16s ease; }
.plan-day strong { font-size: 13px; }
.plan-day small { font-size: 8px; }
.plan-day.completed { border-color: color-mix(in srgb, var(--cet-brand) 38%, var(--cet-line)); background: var(--cet-brand-tint); color: var(--cet-brand-deep); }
.plan-day.completed:hover { border-color: var(--cet-brand); box-shadow: 0 0 0 2px color-mix(in srgb, var(--cet-brand-tint) 70%, transparent); transform: translateY(-1px); }
.plan-day.current { border-color: var(--cet-brand); background: var(--cet-brand); color: var(--cet-brand-fg); }
.plan-day.selected { box-shadow: inset 0 0 0 2px var(--cet-brand); }
.plan-day.future { cursor: not-allowed; opacity: .42; }
.plan-day-legend { display: flex; flex-wrap: wrap; gap: 12px 18px; margin-top: 15px; color: var(--cet-muted); font-size: 10px; }
.plan-day-legend span { display: flex; align-items: center; gap: 6px; }
.plan-day-legend i { width: 9px; height: 9px; border: 1px solid var(--cet-line); border-radius: 3px; background: var(--cet-surface-2); }
.plan-day-legend i.completed { border-color: var(--cet-brand); background: var(--cet-brand-tint); }
.plan-day-legend i.current { border-color: var(--cet-brand); background: var(--cet-brand); }
.plan-day-legend i.future { opacity: .42; }
@media (max-width: 900px) { .word-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 900px) { .plan-settings { grid-template-columns: 1fr 1fr; } .plan-actions { grid-column: 1 / -1; } .day-navigation { grid-template-columns: 1fr; } }
@media (max-width: 620px) { .library-shell { padding: 24px 14px 60px; } .library-head, .toolbar, .daily-toolbar, .day-complete-panel, .story-builder > header { align-items: stretch; flex-direction: column; } .summary { width: 100%; } .summary div { flex: 1; min-width: 0; } .collection-switch, .plan-settings { grid-template-columns: 1fr; } .plan-actions { grid-column: auto; } .plan-heading { flex-direction: column; } .review-picker { align-items: stretch; flex-wrap: wrap; } .review-picker > div { flex-basis: 100%; } .daily-toolbar input, .toolbar input { width: 100%; } .story-controls { width: 100%; } .story-add, .story-generate { flex: 1; } .daily-word-row { grid-template-columns: 32px minmax(0, 1fr); gap: 9px; } .word-row-actions { grid-column: 2; justify-self: start; flex-wrap: wrap; } .day-complete-panel > button { width: 100%; } .word-grid { grid-template-columns: 1fr; } .story-targets { grid-template-columns: 1fr; } .definition-dialog, .add-word-dialog, .mastery-dialog, .plan-day-picker-dialog { padding: 22px 16px; } .plan-day-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 5px; } }
.library-shell .word-cue { color: var(--cet-brand-deep); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
</style>
