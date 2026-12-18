<script setup lang="ts">
import RetrievalSources from '@/components/RetrievalSources.vue'
import type { RetrievalSource } from '@/utils/retrieval'
import TeachingExplanation from '@/components/TeachingExplanation.vue'
import { methodFor } from '@/composables/teaching'
import { readingReview, type ReadingObservation } from '@/utils/readingMethod'
import { bookFromLevel, type CetLevel as Level, type Book as ApiLevel } from '@/composables/vocabSession'
import { computed, nextTick, onActivated, onDeactivated, onMounted, ref, watch } from 'vue'
import { activityKey, freshMaterial, trainingQuery } from '@/utils/trainingTarget'
import { trackLearning } from '@/utils/learningTrail'
import LearningModel from '@/components/LearningModel.vue'
import CampusScene from '@/components/CampusScene.vue'
import { DictionaryService } from '@/api/api'
import { saveSharedWord } from '@/api/savedWords'
const readerSize = ref(20)
const roomyLines = ref(false)

type Source = 'exam' | 'ai'
type ReadingType = 'banked_cloze' | 'paragraph_matching' | 'careful_reading'
type ExerciseSummary = {
  id: number
  source: Source
  level: ApiLevel
  exercise_type: ReadingType
  title: string
  exam_year: number | null
  exam_month: number | null
  set_no: number | null
}
type ExerciseQuestion = {
  id: number
  q_no: number
  passage_index: number
  stem: string
  options: Record<string, string> | null
}
type TopicOption = {
  id: string
  label: string
  en: string
  description: string
  prompt: string
}
type ExerciseDto = ExerciseSummary & {
  instruction: string
  content: { references?: RetrievalSource[]; passages: Array<{ label: string; title: string; text: string }>; word_bank: string[] }
  questions: ExerciseQuestion[]
  is_original: boolean
  pool_hit?: boolean
}
type AttemptResult = {
  id: string
  revealed?: boolean
  diagnosis_note?: string
  exercise_id: number
  correct: number
  total: number
  score: number
  questions: Array<{
    q_no: number
    user_answer: string
    answer: string
    is_correct: boolean
    explanation_zh: string
    evidence: string
    ability_tags: string[]
  }>
}
type AttemptQuestionResult = AttemptResult['questions'][number]
type WordLookupResult = {
  word: string
  meaning: string
  example: string
  exampleTranslation: string
}

type Catalog = {
  years: number[]
  total_questions: number
  time_limit_minutes: number
  score_percent: number
}

const props = defineProps<{ level: Level }>()
const target = trainingQuery()
const targetMessage = ref('')
const workspace = ref<HTMLElement>()
const exposed = new Set<number>()
let pending: { signature: string; body: string } | undefined
let lastSubmitted = ''
const readingKey = 'cet-reading-last-v1:' + props.level
function rememberedId() {
  if (target.has('exercise') || target.has('fresh') || target.has('attempt')) return 0
  try { return Number(localStorage.getItem(readingKey)) || 0 } catch { return 0 }
}
const resumeId = rememberedId()
const source = ref<Source>(resumeId ? 'ai' : 'exam')
const savedAi = ref<ExerciseSummary[]>([])
const libraryFailed = ref(false)
let libraryVersion = 0
async function loadAiLibrary() {
  const version = ++libraryVersion
  try {
    const res = await fetch('/api/reading/exercises?source=ai&level=' + apiLevel.value)
    if (!res.ok) throw new Error()
    const items: ExerciseSummary[] = await res.json()
    if (version !== libraryVersion) return
    savedAi.value = items.filter(e => e.source === 'ai' && e.level === apiLevel.value)
    libraryFailed.value = false
  } catch {
    if (version === libraryVersion) libraryFailed.value = true
  }
}
function rememberReading(id: number) {
  try {
    if (id) localStorage.setItem(readingKey, String(id))
    else localStorage.removeItem(readingKey)
  } catch { /* history remains available on the server */ }
}
async function openSaved(id: number) {
  const item = savedAi.value.find(e => e.id === id)
  if (!item) return
  selectedTopic.value = null
  await selectExamExercise(item)
  if (activeExamExercise.value?.id === id) previewOpen.value = false
}
const readingType = ref<ReadingType>('banked_cloze')
const years = ref<number[]>([])
const selectedYear = ref<number | null>(null)
const selectedMonth = ref<number | null>(null)
const selectedSet = ref<number | null>(null)
const loadingCatalog = ref(false)
const catalogError = ref('')
const previewOpen = ref(true)
const examExercises = ref<ExerciseSummary[]>([])
const activeExamExercise = ref<ExerciseDto | null>(null)
const loadingExercises = ref(false)
const generatingAi = ref(false)
const exerciseError = ref('')
const answers = ref<Record<number, string>>({})
const attemptResult = ref<AttemptResult | null>(null)
const submitting = ref(false)
const startedAt = ref(Date.now())
const selectedTopic = ref<string | null>(null)
const highlightedEvidenceLabel = ref<string | null>(null)
const wordDialogOpen = ref(false)
const wordQuery = ref('')
const wordLookupResult = ref<WordLookupResult | null>(null)
const wordLookupError = ref('')
const wordLookupMessage = ref('')
const lookingUpWord = ref(false)
const savingWord = ref(false)

const typeCards: Array<{
  id: ReadingType
  number: string
  title: string
  en: string
  count: string
  percent: string
  focus: string
  time: string
}> = [
  {
    id: 'banked_cloze',
    number: '01',
    title: '选词填空',
    en: 'Banked Cloze',
    count: '1 篇 · 10 空 · 15 选 10',
    percent: '5%',
    focus: '词性、搭配、上下文逻辑',
    time: '建议 8 分钟'
  },
  {
    id: 'paragraph_matching',
    number: '02',
    title: '段落匹配',
    en: 'Paragraph Matching',
    count: '1 篇 · 15 段 · 10 题',
    percent: '10%',
    focus: '快速定位、同义转述、信息匹配',
    time: '建议 10 分钟'
  },
  {
    id: 'careful_reading',
    number: '03',
    title: '仔细阅读',
    en: 'Careful Reading',
    count: '2 篇 · 每篇 5 题',
    percent: '20%',
    focus: '细节、推理、主旨、态度与词义',
    time: '建议 22 分钟'
  }
]

const topicProfiles: Record<ApiLevel, Record<ReadingType, TopicOption[]>> = {
  cet4: {
    banked_cloze: [
      {
        id: 'healthy_living',
        label: '健康生活',
        en: 'Healthy living',
        description: '睡眠、饮食与运动等生活科普。',
        prompt: 'healthy living, including sleep, diet and exercise'
      },
      {
        id: 'family_education',
        label: '家庭教育',
        en: 'Family education',
        description: '亲子沟通、育儿方式与成长。',
        prompt: 'family education, parent-child communication and parenting practices'
      },
      {
        id: 'everyday_technology',
        label: '科技小常识',
        en: 'Everyday technology',
        description: '手机使用、社交媒体与数字生活。',
        prompt: 'everyday technology, phone use and social media effects'
      },
      {
        id: 'environment_basics',
        label: '环保小知识',
        en: 'Environmental basics',
        description: '垃圾分类、节能减排与绿色生活。',
        prompt: 'environmental basics such as recycling, energy saving and emission reduction'
      }
    ],
    paragraph_matching: [
      {
        id: 'campus_life',
        label: '大学生活指南',
        en: 'Campus life',
        description: '时间管理、选课技巧与实习建议。',
        prompt:
          'practical university life advice about time management, course selection and internships'
      },
      {
        id: 'entry_careers',
        label: '职场入门',
        en: 'Entry-level careers',
        description: '简历、面试与职场沟通。',
        prompt: 'entry-level career advice about resumes, interviews and workplace communication'
      },
      {
        id: 'accessible_social_trends',
        label: '社会热点',
        en: 'Accessible social trends',
        description: '远程办公、在线教育与老龄化。',
        prompt: 'accessible social trends such as remote work, online education and ageing'
      },
      {
        id: 'digital_decluttering',
        label: '生活方式',
        en: 'Lifestyle choices',
        description: '极简生活与数字断舍离。',
        prompt: 'lifestyle choices such as minimalism and digital decluttering'
      }
    ],
    careful_reading: [
      {
        id: 'human_stories',
        label: '人物故事',
        en: 'Human-interest stories',
        description: '普通人的成长、转折与选择。',
        prompt: 'human-interest stories about ordinary people, personal growth and turning points'
      },
      {
        id: 'education_topics',
        label: '教育话题',
        en: 'Education',
        description: '教育方式、师生关系与学业压力。',
        prompt: 'education, teaching methods, student-teacher relationships and academic pressure'
      },
      {
        id: 'consumer_psychology',
        label: '消费与心理',
        en: 'Consumer psychology',
        description: '冲动消费、幸福感与社交压力。',
        prompt: 'consumer psychology, impulse buying, happiness and social pressure'
      },
      {
        id: 'basic_science',
        label: '基础科普',
        en: 'Basic science',
        description: '气候变化、城市交通与健康常识。',
        prompt: 'accessible science about climate, urban transport and everyday health'
      }
    ]
  },
  cet6: {
    banked_cloze: [
      {
        id: 'environment_science',
        label: '环境科学',
        en: 'Environmental science',
        description: '气候变化、可持续发展与环境治理。',
        prompt: 'academic environmental science, climate change and sustainable development'
      },
      {
        id: 'psychology_behavior',
        label: '心理与行为',
        en: 'Psychology and behaviour',
        description: '决策偏差、行为机制与幸福感研究。',
        prompt:
          'psychology and behaviour, decision bias, behavioural mechanisms and well-being research'
      },
      {
        id: 'economy_society',
        label: '经济与社会',
        en: 'Economy and society',
        description: '消费行为、城市化与社会结构。',
        prompt: 'economy and society, consumption behaviour, urbanisation and social change'
      },
      {
        id: 'technology_ethics',
        label: '科技伦理',
        en: 'Technology ethics',
        description: 'AI 影响、自动化与就业转型。',
        prompt: 'technology ethics, artificial intelligence, automation and employment'
      }
    ],
    paragraph_matching: [
      {
        id: 'business_trends',
        label: '商业趋势',
        en: 'Business trends',
        description: '共享经济、数字化转型与企业管理。',
        prompt: 'business trends, the sharing economy, digital transformation and management'
      },
      {
        id: 'frontier_technology',
        label: '科技前沿',
        en: 'Frontier technology',
        description: '人工智能、大数据与自动化。',
        prompt: 'frontier technology, artificial intelligence, big data and automation'
      },
      {
        id: 'social_issues',
        label: '社会议题',
        en: 'Social issues',
        description: '教育公平、医疗资源与移民文化。',
        prompt: 'social issues, education equity, healthcare access and migration culture'
      },
      {
        id: 'media_information',
        label: '媒体与信息',
        en: 'Media and information',
        description: '假新闻、算法推荐与注意力经济。',
        prompt:
          'media and information, misinformation, recommendation algorithms and the attention economy'
      }
    ],
    careful_reading: [
      {
        id: 'tech_ethics',
        label: '科技与伦理',
        en: 'Technology and ethics',
        description: '基因编辑、AI 治理与隐私保护。',
        prompt: 'technology and ethics, gene editing, AI governance and privacy protection'
      },
      {
        id: 'globalisation',
        label: '经济与全球化',
        en: 'Economy and globalisation',
        description: '贸易摩擦、贫富差距与职场变革。',
        prompt: 'economy and globalisation, trade tensions, inequality and workplace change'
      },
      {
        id: 'humanities_criticism',
        label: '人文批评',
        en: 'Humanities and criticism',
        description: '文化认同、历史反思与艺术价值。',
        prompt:
          'humanities and criticism, cultural identity, historical reflection and artistic value'
      },
      {
        id: 'psychology_philosophy',
        label: '心理与哲学',
        en: 'Psychology and philosophy',
        description: '幸福感、自由责任与消费主义。',
        prompt: 'psychology and philosophy, well-being, freedom, responsibility and consumerism'
      }
    ]
  }
}

const activeType = computed(() => typeCards.find((item) => item.id === readingType.value)!)
const apiLevel = computed(() => bookFromLevel(props.level))
const topicOptions = computed(() => topicProfiles[apiLevel.value][readingType.value])
const activeTopic = computed(
  () => topicOptions.value.find((topic) => topic.id === selectedTopic.value) ?? null
)
const wrongEvidenceLabels = computed(
  () =>
    new Set(
      activeExamExercise.value?.exercise_type === 'paragraph_matching'
        ? (attemptResult.value?.questions || [])
            .filter((row) => !row.is_correct)
            .map((row) => normalizeParagraphLabel(row.answer))
        : []
    )
)
const availableMonths = computed(() =>
  [
    ...new Set(
      examExercises.value
        .map((item) => item.exam_month)
        .filter((month): month is number => month != null)
    )
  ].sort((a, b) => a - b)
)
const availableSets = computed(() =>
  [
    ...new Set(
      examExercises.value
        .filter((item) => item.exam_month === selectedMonth.value)
        .map((item) => item.set_no)
        .filter((setNo): setNo is number => setNo != null)
    )
  ].sort((a, b) => a - b)
)
const selectedSetExercises = computed(() =>
  examExercises.value
    .filter((item) => item.exam_month === selectedMonth.value && item.set_no === selectedSet.value)
    .sort(
      (a, b) =>
        typeCards.findIndex((card) => card.id === a.exercise_type) -
        typeCards.findIndex((card) => card.id === b.exercise_type)
    )
)
const lengthGuide = computed(() => {
  const cet6 = props.level === 'CET-6'
  if (readingType.value === 'banked_cloze') return cet6 ? '约 250–300 词' : '约 200–250 词'
  if (readingType.value === 'paragraph_matching') return cet6 ? '约 1100–1300 词' : '约 900–1100 词'
  return cet6 ? '每篇约 400–460 词' : '每篇约 300–350 词'
})

// Keep an unfinished exercise and its requests attached to this level.
let pausedAt = 0
onDeactivated(() => {
  wordDialogOpen.value = false
  pausedAt = Date.now()
})
onActivated(() => {
  if (pausedAt) startedAt.value += Math.max(0, Date.now() - Math.max(pausedAt, startedAt.value))
  pausedAt = 0
})

let selection = 0
function resetExercise() {
  selection++
  clearProbe()
  pending = undefined
  lastSubmitted = ''
  targetMessage.value = ''
  activeExamExercise.value = null
  attemptResult.value = null
  answers.value = {}
  exerciseError.value = ''
  submitting.value = generatingAi.value = loadingExercises.value = false
}

function chooseSource(next: Source) {
  if (source.value === next) return
  source.value = next
  previewOpen.value = next === 'ai'
  resetExercise()
  selectedMonth.value = null
  selectedSet.value = null
  selectedTopic.value = null
  if (next === 'exam') {
    rememberReading(0)
    void loadExamExercises()
  } else void loadAiLibrary()
}

function chooseType(next: ReadingType) {
  readingType.value = next
  previewOpen.value = true
  selectedTopic.value = null
  resetExercise()
}

function chooseTopic(topic: TopicOption) {
  selectedTopic.value = topic.id
  previewOpen.value = true
  resetExercise()
}

async function generateAiExercise() {
  if (!activeTopic.value || generatingAi.value) return
  resetExercise()
  const ticket = selection
  generatingAi.value = true
  try {
    const response = await fetch('/api/reading/exercises', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        level: apiLevel.value,
        exercise_type: readingType.value,
        topic_hint: activeTopic.value.prompt
      })
    })
    if (!response.ok)
      throw new Error(
        (await response.json().catch(() => null))?.detail || `HTTP ${response.status}`
      )
    const exercise = (await response.json()) as ExerciseDto
    if (exercise.level !== apiLevel.value) throw new Error('题目等级不匹配，请重试')
    ++libraryVersion
    savedAi.value = [exercise, ...savedAi.value.filter(row => row.id !== exercise.id)]
    if (ticket !== selection) return
    activeExamExercise.value = exercise
    previewOpen.value = false
    startedAt.value = Date.now()
  } catch (reason: any) {
    if (ticket !== selection) return
    exerciseError.value = reason?.message || 'AI 题目生成失败'
  } finally {
    if (ticket === selection) generatingAi.value = false
  }
}

async function loadCatalog() {
  loadingCatalog.value = true
  catalogError.value = ''
  try {
    const response = await fetch(`/api/reading/catalog?level=${apiLevel.value}`)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const data = (await response.json()) as Catalog
    years.value = data.years || []
    if (!target.has('exercise') && target.get('fresh') !== '1') selectedYear.value = years.value[0] ?? null
  } catch (reason: any) {
    years.value = []
    selectedYear.value = null
    catalogError.value = reason?.message || '目录加载失败'
  } finally {
    loadingCatalog.value = false
  }
}

async function loadExamExercises() {
  if (source.value !== 'exam' || selectedYear.value == null) {
    examExercises.value = []
    return
  }
  resetExercise()
  const ticket = selection
  loadingExercises.value = true
  examExercises.value = []
  try {
    const query = new URLSearchParams({
      source: 'exam',
      level: apiLevel.value,
      year: String(selectedYear.value)
    })
    const response = await fetch(`/api/reading/exercises?${query}`)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const items = (await response.json()) as ExerciseSummary[]
    if (ticket !== selection) return
    examExercises.value = items.filter(item => item.level === apiLevel.value)
    selectedMonth.value = availableMonths.value[0] ?? null
    selectedSet.value = availableSets.value[0] ?? null
  } catch (reason: any) {
    if (ticket !== selection) return
    examExercises.value = []
    exerciseError.value = reason?.message || '题目列表加载失败'
  } finally {
    if (ticket === selection) loadingExercises.value = false
  }
}

function selectMonth(month: number | null) {
  selectedMonth.value = month
  selectedSet.value = availableSets.value[0] ?? null
  resetExercise()
}

function onMonthChange(event: Event) {
  selectMonth(Number((event.target as HTMLSelectElement).value) || null)
}

function selectSet(setNo: number | null) {
  selectedSet.value = setNo
  resetExercise()
}

function onSetChange(event: Event) {
  selectSet(Number((event.target as HTMLSelectElement).value) || null)
}

async function selectExamExercise(item: ExerciseSummary) {
  readingType.value = item.exercise_type
  resetExercise()
  const ticket = selection
  loadingExercises.value = true
  try {
    const response = await fetch(`/api/reading/exercises/${item.id}`)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const exercise = (await response.json()) as ExerciseDto
    if (ticket !== selection) return
    if (exercise.level !== apiLevel.value) throw new Error('题目等级不匹配，请重新选择')
    activeExamExercise.value = exercise
    startedAt.value = Date.now()
  } catch (reason: any) {
    if (ticket !== selection) return
    exerciseError.value = reason?.message || '题目加载失败'
  } finally {
    if (ticket === selection) loadingExercises.value = false
  }
}

function wordBankEntries() {
  return (activeExamExercise.value?.content.word_bank || []).map((word, index) => ({
    letter: String.fromCharCode(65 + index),
    word
  }))
}

function questionsForPassage(index: number) {
  return (activeExamExercise.value?.questions || []).filter(
    (question) => question.passage_index === index
  )
}

function normalizeParagraphLabel(label: string) {
  return label
    .replace(/[[\]]/g, '')
    .trim()
    .toUpperCase()
}

function matchingEvidenceParagraph(row: AttemptQuestionResult) {
  if (activeExamExercise.value?.exercise_type !== 'paragraph_matching') return null
  const correctLabel = normalizeParagraphLabel(row.answer)
  return (
    activeExamExercise.value.content.passages.find(
      (paragraph) => normalizeParagraphLabel(paragraph.label) === correctLabel
    ) || null
  )
}

function paragraphDomId(label: string) {
  return `reading-paragraph-${activeExamExercise.value?.id || 'current'}-${normalizeParagraphLabel(label)}`
}

function locateParagraph(row: AttemptQuestionResult) {
  const paragraph = matchingEvidenceParagraph(row)
  if (!paragraph) return
  highlightedEvidenceLabel.value = normalizeParagraphLabel(paragraph.label)
  document.getElementById(paragraphDomId(paragraph.label))?.scrollIntoView({
    behavior: 'smooth',
    block: 'center'
  })
}

function cleanDictionaryText(value: unknown) {
  return String(value || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function completedPassageTexts() {
  const exercise = activeExamExercise.value
  if (!exercise) return []
  if (exercise.exercise_type !== 'banked_cloze' || !attemptResult.value) {
    return exercise.content.passages.map((passage) => passage.text)
  }
  const words = wordBankEntries()
  const correctAnswers = new Map(attemptResult.value.questions.map((row) => [row.q_no, row.answer]))
  return exercise.content.passages.map((passage) =>
    passage.text.replace(
      /\[(\d+)]/g,
      (marker, number) =>
        words.find((item) => item.letter === correctAnswers.get(Number(number)))?.word || marker
    )
  )
}

function contextExample(word: string) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`\\b${escaped}\\b`, 'i')
  for (const text of completedPassageTexts()) {
    const sentences = text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/)
    const sentence = sentences.find((item) => pattern.test(item))
    if (sentence) return sentence.trim()
  }
  return ''
}

function openWordLookup() {
  wordDialogOpen.value = true
  wordQuery.value = ''
  wordLookupResult.value = null
  wordLookupError.value = ''
  wordLookupMessage.value = ''
}

function closeWordLookup() {
  if (lookingUpWord.value || savingWord.value) return
  wordDialogOpen.value = false
}

function clearWordLookupResult() {
  wordLookupResult.value = null
  wordLookupError.value = ''
  wordLookupMessage.value = ''
}

async function lookupWord() {
  const normalized = wordQuery.value.trim().toLowerCase().replace('’', "'")
  clearWordLookupResult()
  if (!/^[a-z][a-z'’-]{0,79}$/i.test(normalized)) {
    wordLookupError.value = '请输入一个英文单词，不要输入空格或中文。'
    return
  }
  lookingUpWord.value = true
  try {
    const response: any = await DictionaryService.getWordMean(normalized, apiLevel.value)
    const data = response?.data || {}
    const meaning = cleanDictionaryText(data.mean_cn || data.mean_en)
    const example = cleanDictionaryText(data.sentence) || contextExample(normalized)
    if (!meaning) throw new Error('暂未查到这个单词的可靠释义')
    if (!example) throw new Error('已找到释义，但暂未找到可靠例句；可尝试查询原文中的单词')
    wordLookupResult.value = {
      word: normalized,
      meaning,
      example,
      exampleTranslation: cleanDictionaryText(data.sentence_trans)
    }
  } catch (reason: any) {
    wordLookupError.value = reason?.message || '词汇查询失败，请稍后重试'
  } finally {
    lookingUpWord.value = false
  }
}

async function addLookupWord() {
  const exercise = activeExamExercise.value
  const result = wordLookupResult.value
  const attempt = attemptResult.value
  if (!exercise || !result || !attempt || savingWord.value) return
  savingWord.value = true
  wordLookupError.value = ''
  wordLookupMessage.value = ''
  try {
    const saved = await saveSharedWord({
      level: exercise.level,
      word: result.word,
      meaning: result.meaning,
      example: result.example,
      example_translation: result.exampleTranslation,
      source_module: 'reading',
      source_type: exercise.source,
      source_id: exercise.id,
      attempt_id: attempt.id
    })
    wordLookupMessage.value = saved.already_saved ? '这个单词已经在生词库中' : '已加入统一生词库'
  } catch (reason: any) {
    wordLookupError.value = reason?.message || '加入生词库失败'
  } finally {
    savingWord.value = false
  }
}

function answerOptions(type: ReadingType) {
  if (type === 'paragraph_matching' && activeExamExercise.value?.content.passages.length)
    return activeExamExercise.value.content.passages.map(p => normalizeParagraphLabel(p.label))
  return type === 'banked_cloze' || type === 'paragraph_matching'
    ? 'ABCDEFGHIJKLMNO'.split('')
    : 'ABCD'.split('')
}

function allAnswered() {
  return (
    !!activeExamExercise.value &&
    activeExamExercise.value.questions.every((question) => !!answers.value[question.q_no])
  )
}


type ProbeStep = 'start' | 'locate' | 'interpret' | 'skip'
type ReadingProbe = ReadingObservation & {
  attempt_id: string
  version: number
  stage: 'offered' | 'locate' | 'interpret' | 'completed'
  revealed: boolean
  stem: string
  options: Record<string, string>
  evidence: string | null
  observation: string
}
const diagnose = ref(false)
const pendingProbe = ref('')
const probe = ref<ReadingProbe | null>(null)
const checking = ref(false)
const checkError = ref('')
const probeQuote = ref('')
const probeAnswer = ref('')
const probeWords = ref('')
const observation = ref('')
const checkPanel = ref<HTMLElement>()
const reviewedProbe = ref<ReadingObservation>()
const readingMethod = computed(() => methodFor('阅读'))
const readingFeedback = computed(() => {
  const method = readingMethod.value
  const exercise = activeExamExercise.value
  const result = attemptResult.value
  if (!method || !exercise || !result || result.revealed === false || pendingProbe.value || result.exercise_id !== exercise.id) return
  return new Map(result.questions.map(row => [row.q_no, readingReview(method, exercise, row, reviewedProbe.value)]))
})

function clearProbe() {
  pendingProbe.value = checkError.value = observation.value = ''
  probeQuote.value = probeAnswer.value = probeWords.value = ''
  probe.value = null
  reviewedProbe.value = undefined
  checking.value = false
}

async function checkReading(action?: ProbeStep, missing = false) {
  const id = pendingProbe.value
  const ticket = selection
  const exercise = activeExamExercise.value
  if (checking.value || !id || !exercise || (action && !probe.value)) return
  const current = () => ticket === selection && id === pendingProbe.value
  checkError.value = ''
  checking.value = true
  const url = '/api/reading/attempts/' + encodeURIComponent(id)
  try {
    let response: Response
    if (action) {
      const body = {
        version: probe.value!.version, action,
        ...(action === 'locate' ? {quote:missing ? '' : probeQuote.value.trim()} : {}),
        ...(action === 'interpret' ? {
          answer:probeAnswer.value,
          unknown_words:probeWords.value.trim().split(/[\s,，、]+/).filter(Boolean),
        } : {}),
      }
      response = await fetch(url + '/diagnosis/step', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
      })
      if (!current()) return
      // Another tab may have advanced, or the previous response may have been lost.
      if (response.status === 409) response = await fetch(url + '/diagnosis')
    } else {
      response = await fetch(url + '/diagnosis')
    }
    const state = await response.json()
    if (!current()) return
    if (!response.ok) {
      throw new Error(typeof state.detail === 'string' ? state.detail : '请核对填写的原句或生词，稍后重试。')
    }
    if (state.attempt_id !== id) throw new Error('检查记录与本次作答不匹配，请刷新。')
    probe.value = state
    if (state.revealed !== true) return
    // Only a newly fetched, explicitly revealed attempt may expose results.
    const saved = await fetch(url)
    const row: AttemptResult = saved.ok && await saved.json()
    if (!current()) return
    if (!row || row.id !== id || row.exercise_id !== exercise.id || row.revealed !== true) {
      throw new Error('检查已结束，未能读取解析，请重试。')
    }
    showResult(exercise, row)
    reviewedProbe.value = state
    observation.value = state.observation
  } catch (error) {
    if (current()) checkError.value = error instanceof Error ? error.message : '读取错因检查失败，请重试。'
  } finally {
    if (current()) checking.value = false
  }
}

function showResult(exercise: ExerciseDto, result: AttemptResult) {
  clearProbe()
  if (result.revealed === false) {
    attemptResult.value = null
    pendingProbe.value = result.id
    void checkReading()
    return
  }
  attemptResult.value = result
  observation.value = result.diagnosis_note || ''
  if (exposed.has(exercise.id)) return
  exposed.add(exercise.id)
  trackLearning('reading', 'hint', exercise.level, {
    activity_id: result.id, source: exercise.source, material_id: exercise.id, step: 'revealed', assisted: true,
  })
}

async function openTarget() {
  const fresh = target.get('fresh') === '1'
  const ticket = selection
  if (!fresh && !target.has('exercise')) return
  try {
    const id = fresh ? (await freshMaterial(apiLevel.value, 'reading', target.get('type'))).material_id
      : Number(target.get('exercise'))
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('材料编号无效，请重新选题。')
    const response = await fetch('/api/reading/exercises/' + id)
    const exercise: ExerciseDto = response.ok && await response.json()
    if (ticket !== selection) return
    if (!exercise || exercise.id !== id || exercise.level !== apiLevel.value) throw new Error('材料已失效或级别不匹配，请重新选题。')
    const attempt = fresh ? null : target.get('attempt')
    let prior: AttemptResult | undefined
    if (attempt) {
      const saved = await fetch('/api/reading/attempts/' + encodeURIComponent(attempt))
      const row: AttemptResult = saved.ok && await saved.json()
      if (ticket !== selection) return
      if (!row || row.exercise_id !== id || row.id !== attempt) throw new Error('未找到该作答，请重新选题。')
      prior = row
    }
    source.value = exercise.source
    readingType.value = exercise.exercise_type
    if (exercise.source === 'exam' && exercise.exam_year) {
      // Set the catalogue filters without letting the ordinary year watcher clear the target.
      loadingTarget = true
      selectedYear.value = exercise.exam_year
      await nextTick()
      loadingTarget = false
      const items = fetch('/api/reading/exercises?source=exam&level=' + apiLevel.value + '&year=' + exercise.exam_year)
      const list: ExerciseSummary[] = await items.then(r => r.ok ? r.json() : []).catch(() => [])
      if (ticket !== selection) return
      examExercises.value = list.length ? list.filter(row => row.level === apiLevel.value) : [exercise]
      selectedMonth.value = exercise.exam_month
      selectedSet.value = exercise.set_no
    }
    activeExamExercise.value = exercise
    previewOpen.value = false
    startedAt.value = Date.now()
    if (prior) {
      answers.value = Object.fromEntries(prior.questions.map(q => [q.q_no, q.user_answer]))
      lastSubmitted = JSON.stringify(answers.value)
      showResult(exercise, prior)
    }
    await nextTick()
    if (!pausedAt && ticket === selection) (checkPanel.value ?? workspace.value)?.scrollIntoView?.({ block:'start' })
  } catch (error) {
    if (ticket !== selection) return
    const message = error instanceof Error ? error.message : '打开任务失败，请手动选择。'
    selectedYear.value = years.value[0] ?? null
    await nextTick()
    targetMessage.value = message
  }
}

const alreadySubmitted = computed(() => !!attemptResult.value && JSON.stringify(answers.value) === lastSubmitted)

async function submitExam() {
  if (!activeExamExercise.value || !allAnswered() || submitting.value || pendingProbe.value || alreadySubmitted.value) return
  const ticket = selection
  submitting.value = true
  exerciseError.value = ''
  try {
    const exercise = activeExamExercise.value
    const signature = JSON.stringify(answers.value)
    if (pending?.signature !== signature) {
      pending = {signature, body: JSON.stringify({
        id: 'reading-' + activityKey(), exercise_id: exercise.id, answers: answers.value,
        diagnose: diagnose.value,
        assistance: exposed.has(exercise.id) ? 'answer' : 'none',
        duration_ms: Math.max(0, Math.min(7200000, Date.now() - startedAt.value)),
      })}
    }
    const response = await fetch('/api/reading/attempts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: pending.body
    })
    if (!response.ok)
      throw new Error(
        (await response.json().catch(() => null))?.detail || `HTTP ${response.status}`
      )
    const result = (await response.json()) as AttemptResult
    if (ticket === selection) {
      pending = undefined
      lastSubmitted = signature
      showResult(exercise, result)
    }
  } catch (reason: any) {
    if (ticket !== selection) return
    exerciseError.value = reason?.message || '提交失败'
  } finally {
    if (ticket === selection) submitting.value = false
  }
}

let loadingTarget = false
watch(selectedYear, () => {
  if (!loadingTarget && source.value === 'exam') void loadExamExercises()
})
watch(activeExamExercise, exercise => {
  if (exercise) rememberReading(exercise.source === 'ai' ? exercise.id : 0)
  highlightedEvidenceLabel.value = null
})
onMounted(async () => {
  await Promise.all([loadCatalog(), loadAiLibrary()])
  if (selection !== 0) return
  if (resumeId) {
    if (savedAi.value.some(item => item.id === resumeId)) await openSaved(resumeId)
    else if (!libraryFailed.value) rememberReading(0)
  } else await openTarget()
})
</script>

<template>
  <div class="reading-shell">
    <main
      class="reading-page"
      :style="{
        '--reader-size': `${readerSize}px`,
        '--reader-leading': roomyLines ? '2.3' : '1.95'
      }"
    >
      <CampusScene scene="reading">
        <h1>阅读题库</h1>
        <div class="exam-summary" aria-label="阅读考试信息">
          <div><strong>30</strong><span>题目</span></div>
          <div><strong>40</strong><span>分钟</span></div>
          <div><strong>35%</strong><span>卷面占比</span></div>
        </div>
      </CampusScene>
      <p v-if="targetMessage" role="status" class="status">{{ targetMessage }}</p>

      <section class="config-card">
        <div class="section-heading">
          <div>
            <div>
              <LearningModel class="reading-book-model" model="reading-book" alt="正在翻页的蓝白书本" interactive compact :energy="source === 'ai' ? .55 : 0" />
              <h2>选择题目来源</h2>
            </div>
          </div>
          <span class="level-badge">{{ level }}</span>
        </div>

        <div class="source-switch" role="group" aria-label="题目来源">
          <button
            type="button"
            :class="{ active: source === 'exam' }"
            :aria-pressed="source === 'exam'"
            @click="chooseSource('exam')"
          >
            <span class="source-icon">卷</span>
            <span><b>历年真题</b></span>
          </button>
          <button type="button" :class="{ active: source === 'ai' }" :aria-pressed="source === 'ai'" @click="chooseSource('ai')">
            <span class="source-icon">AI</span>
            <span><b>AI 仿真训练</b></span>
          </button>
        </div>

        <div v-if="source === 'ai' && (libraryFailed || savedAi.length)" class="source-panel ai-archive">
          <label v-if="savedAi.length">已生成的题目（{{ savedAi.length }}）
            <select aria-label="已生成的阅读题" :value="activeExamExercise?.id || ''" :disabled="generatingAi || submitting" @change="openSaved(Number(($event.target as HTMLSelectElement).value))">
              <option value="" disabled>选择历史题目</option>
              <option v-for="entry in savedAi" :key="entry.id" :value="entry.id">
                {{ typeCards.find(t => t.id === entry.exercise_type)?.title }} · {{ entry.title }} #{{ entry.id }}
              </option>
            </select>
          </label>
          <button v-if="libraryFailed" type="button" @click="loadAiLibrary">重新加载历史题目</button>
        </div>
        <div v-if="source === 'exam'" class="source-panel">
          <div class="exam-filters" aria-label="真题筛选">
            <label>
              <span>考试年份</span>
              <select
                id="exam-year"
                v-model="selectedYear"
                :disabled="loadingCatalog || !years.length"
              >
                <option v-if="!years.length" :value="null">暂无真题</option>
                <option v-for="year in years" :key="year" :value="year">{{ year }} 年</option>
              </select>
            </label>
            <label>
              <span>考试月份</span>
              <select
                :value="selectedMonth ?? ''"
                :disabled="loadingExercises || !availableMonths.length"
                @change="onMonthChange"
              >
                <option v-if="!availableMonths.length" value="">暂无月份</option>
                <option v-for="month in availableMonths" :key="month" :value="month">
                  {{ month }} 月
                </option>
              </select>
            </label>
            <label>
              <span>试卷套别</span>
              <select
                :value="selectedSet ?? ''"
                :disabled="loadingExercises || !availableSets.length"
                @change="onSetChange"
              >
                <option v-if="!availableSets.length" value="">暂无套别</option>
                <option v-for="setNo in availableSets" :key="setNo" :value="setNo">
                  第 {{ setNo }} 套
                </option>
              </select>
            </label>
          </div>
          <p v-if="catalogError" class="status error">目录加载失败：{{ catalogError }}</p>
          <p v-else-if="!loadingCatalog && !years.length" class="status">暂无真题。</p>
          <p v-if="exerciseError" class="status error">{{ exerciseError }}</p>
          <div v-if="loadingExercises" class="exam-loading">正在加载该年份的阅读题目…</div>
          <div v-else-if="selectedSetExercises.length" class="exam-modules">
            <button
              v-for="item in selectedSetExercises"
              :key="item.exercise_type"
              type="button"
              class="exam-module"
              :class="{ active: activeExamExercise?.id === item.id }"
              @click="selectExamExercise(item)"
            >
              <span class="exam-module-number">{{
                typeCards.find((card) => card.id === item.exercise_type)?.number
              }}</span>
              <span
                ><b>{{ typeCards.find((card) => card.id === item.exercise_type)?.title }}</b
                ><small>{{
                  typeCards.find((card) => card.id === item.exercise_type)?.en
                }}</small></span
              >
              <span class="exam-item-arrow">→</span>
            </button>
          </div>
        </div>
      </section>

      <section v-if="activeExamExercise" ref="workspace" class="real-workspace" style="scroll-margin-top: calc(var(--cet-nav-h) + 12px)">
        <div class="reader-toolbar" aria-label="阅读排版">
          <span>阅读排版</span>
          <div>
            <button
              type="button"
              :disabled="readerSize <= 16"
              @click="readerSize -= 1"
              aria-label="缩小文章字号"
            >
              A−</button
            ><output aria-label="文章字号">{{ readerSize }}</output
            ><button
              type="button"
              :disabled="readerSize >= 24"
              @click="readerSize += 1"
              aria-label="放大文章字号"
            >
              A+</button
            ><button type="button" :aria-pressed="roomyLines" @click="roomyLines = !roomyLines">
              {{ roomyLines ? '标准行距' : '舒展行距' }}
            </button>
          </div>
        </div>
        <header class="workspace-head">
          <div>
            <span class="original-tag">{{
              source === 'exam'
                ? `${activeExamExercise.exam_year ?? '—'} 年 ${activeExamExercise.exam_month ?? '—'} 月 · 第 ${activeExamExercise.set_no} 套真题`
                : `AI 原创 · ${activeTopic?.label || '主题练习'}`
            }}</span>
            <h2>
              {{ typeCards.find((card) => card.id === activeExamExercise?.exercise_type)?.title }}
            </h2>
            <p>{{ activeExamExercise.title }}</p>
          </div>
          <div class="timer-preview"><span>阅读限时</span><strong>40:00</strong></div>
        </header>
        <p class="exam-instruction">
          {{ activeExamExercise.instruction }}
          <template v-if="!attemptResult && !pendingProbe && readingMethod?.profile?.before">
            <br><strong>{{ readingMethod.title }}</strong>　{{ readingMethod.profile.before }}
          </template>
        </p>
        <RetrievalSources v-if="attemptResult" :items="activeExamExercise.content.references" />

        <div v-if="activeExamExercise.exercise_type === 'banked_cloze'" class="real-grid">
          <article class="real-paper">
            <div class="paper-label">PASSAGE · 选词填空</div>
            <h3>{{ activeExamExercise.content.passages[0]?.title }}</h3>
            <p class="real-passage">{{ activeExamExercise.content.passages[0]?.text }}</p>
          </article>
          <aside class="real-paper">
            <div class="paper-label">WORD BANK · 15 OPTIONS</div>
            <div class="word-bank actual">
              <span v-for="item in wordBankEntries()" :key="item.letter"
                ><b>{{ item.letter }}</b
                >{{ item.word }}</span
              >
            </div>
            <div class="answer-grid">
              <label v-for="question in activeExamExercise.questions" :key="question.q_no"
                ><b>{{ question.q_no }}</b
                ><select v-model="answers[question.q_no]" :disabled="submitting || !!pendingProbe">
                  <option value="">选择</option>
                  <option
                    v-for="letter in answerOptions('banked_cloze')"
                    :key="letter"
                    :value="letter"
                  >
                    {{ letter }}
                  </option>
                </select></label
              >
            </div>
          </aside>
        </div>

        <div
          v-else-if="activeExamExercise.exercise_type === 'paragraph_matching'"
          class="real-grid matching-real"
        >
          <article class="real-paper">
            <div class="paper-label">LONG PASSAGE · 段落匹配</div>
            <section
              v-for="paragraph in activeExamExercise.content.passages"
              :id="paragraphDomId(paragraph.label)"
              :key="paragraph.label"
              class="real-paragraph"
              :class="{
                'wrong-evidence-paragraph': wrongEvidenceLabels.has(
                  normalizeParagraphLabel(paragraph.label)
                ),
                'focused-evidence-paragraph':
                  highlightedEvidenceLabel === normalizeParagraphLabel(paragraph.label)
              }"
            >
              <b>[{{ paragraph.label }}]</b>
              <p>{{ paragraph.text }}</p>
            </section>
          </article>
          <aside class="real-paper">
            <div class="paper-label">STATEMENTS · 36–45</div>
            <label
              v-for="question in activeExamExercise.questions"
              :key="question.q_no"
              class="matching-answer"
              ><b>{{ question.q_no }}</b
              ><span>{{ question.stem }}</span
              ><select v-model="answers[question.q_no]" :disabled="submitting || !!pendingProbe">
                <option value="">选择段落</option>
                <option
                  v-for="letter in answerOptions('paragraph_matching')"
                  :key="letter"
                  :value="letter"
                >
                  {{ letter }}
                </option>
              </select></label
            >
          </aside>
        </div>

        <div v-else class="real-careful">
          <section
            v-for="(passage, index) in activeExamExercise.content.passages"
            :key="passage.label"
            class="careful-real-unit"
          >
            <article class="real-paper">
              <div class="paper-label">{{ passage.label.toUpperCase() }}</div>
              <p class="real-passage">{{ passage.text }}</p>
            </article>
            <aside class="real-paper real-questions">
              <div class="paper-label">QUESTIONS</div>
              <div
                v-for="question in questionsForPassage(index + 1)"
                :key="question.q_no"
                class="real-question"
              >
                <b>{{ question.q_no }}. {{ question.stem }}</b
                ><label v-for="(option, letter) in question.options || {}" :key="letter"
                  ><input
                    v-model="answers[question.q_no]"
                    :disabled="submitting || !!pendingProbe"
                    type="radio"
                    :name="`q-${question.q_no}`"
                    :value="letter"
                  />
                  <span>{{ letter }}) {{ option }}</span></label
                >
              </div>
            </aside>
          </section>
        </div>

        <footer v-if="!pendingProbe" class="workspace-foot">
          <label v-if="!attemptResult" class="diagnose-toggle">
            <input v-model="diagnose" type="checkbox" :disabled="submitting || !!pending">
            提交后先检查错因（可跳过）
          </label>
          <button
            type="button"
            class="submit-reading"
            :disabled="!allAnswered() || submitting || alreadySubmitted"
            @click="submitExam"
          >
            {{ submitting ? '提交中…' : alreadySubmitted ? '已提交' : '提交答案' }}
          </button>
        </footer>

        <section v-if="pendingProbe" ref="checkPanel" class="result-card reading-probe" aria-label="错因检查" :aria-busy="checking">
          <div class="result-card-head">
            <strong>错因检查{{ probe ? ' · 第 ' + probe.q_no + ' 题' : '' }}</strong>
            <button v-if="probe && !probe.revealed" type="button" :disabled="checking" @click="checkReading('skip')">跳过检查，查看解析</button>
          </div>
          <p v-if="probe?.stem" lang="en">{{ probe.stem }}</p>
          <template v-if="probe?.stage==='offered'">
            <p>重答不影响首次得分。</p>
            <button type="button" class="lookup-word-button" :disabled="checking" @click="checkReading('start')">开始定位原文</button>
          </template>
          <template v-else-if="probe?.stage==='locate'">
            <label>从上文复制一处支持答案的英文原句（至少 12 个字符）
              <textarea v-model="probeQuote" rows="3" maxlength="4000" :disabled="checking"></textarea>
            </label>
            <div class="probe-actions">
              <button type="button" class="lookup-word-button" :disabled="checking || probeQuote.trim().length < 12" @click="checkReading('locate')">核对原句</button>
              <button type="button" :disabled="checking" @click="checkReading('locate',true)">暂时找不到</button>
            </div>
          </template>
          <template v-else-if="probe?.stage==='interpret'">
            <blockquote lang="en">{{ probe.evidence }}</blockquote>
            <fieldset :disabled="checking">
              <legend>结合这段依据，再选一次</legend>
              <label v-for="(text, letter) in probe.options" :key="letter">
                <input v-model="probeAnswer" type="radio" name="probe-answer" :value="letter">
                <span lang="en">{{ letter }}. {{ text }}</span>
              </label>
            </fieldset>
            <label>原文中不熟悉的单词（选填，最多 20 个，空格分隔）
              <input v-model="probeWords" type="text" maxlength="400" :disabled="checking">
            </label>
            <button type="button" class="lookup-word-button" :disabled="checking || !probeAnswer" @click="checkReading('interpret')">完成检查，查看解析</button>
          </template>
          <p v-if="checking" role="status">正在核对作答…</p>
          <p v-else-if="checkError" role="alert">{{ checkError }} <button type="button" @click="checkReading()">重新读取</button></p>
        </section>
        <div v-else-if="attemptResult" class="result-card">
          <p v-if="observation" role="status">{{ observation }}</p>
          <div class="result-card-head">
            <strong
              >得分 {{ attemptResult.correct }} / {{ attemptResult.total }}（{{
                attemptResult.score
              }}
              分）</strong
            >
            <button type="button" class="lookup-word-button" @click="openWordLookup">
              查询词汇
            </button>
          </div>
          <p v-if="readingFeedback && readingMethod?.profile?.after">
            <strong>{{ readingMethod.title }}</strong>　{{ readingMethod.profile.after }}
          </p>
          <div
            v-for="row in attemptResult.questions"
            :key="row.q_no"
            class="result-row"
            :class="{ wrong: !row.is_correct }"
          >
            <b>{{ row.q_no }}</b>
            <span>{{
              row.is_correct ? '正确' : `你的答案 ${row.user_answer} · 正确答案 ${row.answer}`
            }}</span>
            <small class="result-explanation">
              <TeachingExplanation category="阅读" phase="after" :show-method="false"
                :text="readingFeedback?.get(row.q_no)?.text ?? row.explanation_zh"
                :question="readingFeedback?.get(row.q_no)?.question ?? '题干里的哪个限定词能排除干扰项？'" />
            </small>
            <div
              v-if="
                activeExamExercise.exercise_type === 'paragraph_matching' &&
                !row.is_correct &&
                matchingEvidenceParagraph(row)
              "
              class="matching-evidence"
            >
              <div class="matching-evidence-head">
                <strong>原文位置 [{{ matchingEvidenceParagraph(row)?.label }}]</strong>
                <button type="button" @click="locateParagraph(row)">回到原文位置</button>
              </div>
              <p>{{ matchingEvidenceParagraph(row)?.text }}</p>
            </div>
          </div>
        </div>
      </section>

      <section v-if="source === 'ai'" class="type-section">
        <div class="section-heading simple">
          <div>
            <div>
              <h2>选择练习题型</h2>
            </div>
          </div>
        </div>
        <div class="type-grid">
          <button
            v-for="item in typeCards"
            :key="item.id"
            type="button"
            class="type-card"
            :class="{ active: readingType === item.id }"
            @click="chooseType(item.id)"
          >
            <span class="card-number">{{ item.number }}</span>
            <span class="type-title"
              ><b>{{ item.title }}</b
              ><small>{{ item.en }}</small></span
            >
            <span class="type-count">{{ item.count }}</span>
            <span class="type-focus">{{ item.focus }}</span>
            <span class="type-bottom"
              ><em>{{ item.percent }} 占比</em><small>{{ item.time }}</small></span
            >
          </button>
        </div>
      </section>

      <section v-if="source === 'ai'" class="topic-section">
        <div class="section-heading simple">
          <div>
            <div>
              <h2>选择文章主题</h2>
              <p>{{ level }} · {{ activeType.title }}</p>
            </div>
          </div>
          <span v-if="activeTopic" class="topic-selected">已选：{{ activeTopic.label }}</span>
        </div>
        <div class="topic-grid">
          <button
            v-for="topic in topicOptions"
            :key="topic.id"
            type="button"
            class="topic-card"
            :class="{ active: selectedTopic === topic.id }"
            @click="chooseTopic(topic)"
          >
            <span class="topic-label">{{ topic.label }}</span>
            <strong>{{ topic.en }}</strong>
            <small>{{ topic.description }}</small>
          </button>
        </div>
        <p v-if="exerciseError" class="status error topic-error">{{ exerciseError }}</p>
        <button
          type="button"
          class="ai-generate"
          :disabled="!activeTopic || generatingAi"
          @click="generateAiExercise"
        >
          {{ generatingAi ? '正在生成题目…' : '按此主题生成题目' }}
        </button>
      </section>

      <section v-if="source === 'ai' && previewOpen" class="workspace">
        <header class="workspace-head">
          <div>
            <span class="original-tag">结构预览</span>
            <h2>
              {{ activeType.title }} <small>{{ activeType.en }}</small>
            </h2>
            <p>{{ lengthGuide }}</p>
          </div>
          <div class="timer-preview"><span>全套限时</span><strong>40:00</strong></div>
        </header>

        <div v-if="readingType === 'banked_cloze'" class="blueprint banked-layout">
          <article class="paper-card passage-card">
            <div class="paper-label">PASSAGE · {{ lengthGuide }}</div>
            <div class="skeleton title-line"></div>
            <div
              v-for="row in 7"
              :key="row"
              class="skeleton text-line"
              :style="{ width: `${96 - (row % 3) * 8}%` }"
            ></div>
            <div class="blank-strip">
              <span v-for="n in 10" :key="n">[{{ n + 25 }}] ▾</span>
            </div>
          </article>
          <aside class="paper-card answer-card">
            <div class="paper-label">WORD BANK · 15 OPTIONS</div>
            <div class="word-bank">
              <span v-for="letter in 'ABCDEFGHIJKLMNO'.split('')" :key="letter"
                ><b>{{ letter }}</b> word</span
              >
            </div>
            <div class="answer-progress">已作答 0 / 10</div>
          </aside>
        </div>

        <div v-else-if="readingType === 'paragraph_matching'" class="blueprint matching-layout">
          <article class="paper-card passage-card long-paper">
            <div class="paper-label">LONG PASSAGE · {{ lengthGuide }}</div>
            <div class="skeleton title-line"></div>
            <div v-for="letter in 'ABCDEFGHIJKLMNO'.split('')" :key="letter" class="paragraph-row">
              <b>[{{ letter }}]</b><span><i></i><i></i></span>
            </div>
          </article>
          <aside class="paper-card questions-card">
            <div class="paper-label">STATEMENTS · 36–45</div>
            <div v-for="n in 10" :key="n" class="compact-question">
              <b>{{ n + 35 }}</b
              ><span class="skeleton"></span><button type="button" disabled>选段落 ▾</button>
            </div>
          </aside>
        </div>

        <div v-else class="blueprint careful-layout">
          <section v-for="passage in 2" :key="passage" class="careful-unit">
            <article class="paper-card passage-card">
              <div class="paper-label">
                PASSAGE {{ passage === 1 ? 'ONE' : 'TWO' }} · {{ lengthGuide }}
              </div>
              <div class="skeleton title-line"></div>
              <div
                v-for="row in 6"
                :key="row"
                class="skeleton text-line"
                :style="{ width: `${96 - (row % 4) * 6}%` }"
              ></div>
            </article>
            <div class="paper-card questions-card">
              <div class="paper-label">QUESTIONS {{ passage === 1 ? '46–50' : '51–55' }}</div>
              <div v-for="n in 5" :key="n" class="mcq-preview">
                <div>
                  <b>{{ n + (passage === 1 ? 45 : 50) }}</b
                  ><span class="skeleton"></span>
                </div>
                <span v-for="letter in 'ABCD'.split('')" :key="letter"
                  ><i>{{ letter }}</i
                  ><em></em
                ></span>
              </div>
            </div>
          </section>
        </div>

        <footer class="workspace-foot">
          <button
            type="button"
            :disabled="!activeTopic || generatingAi"
            @click="generateAiExercise"
          >
            {{ generatingAi ? '生成中…' : '生成此主题题目' }}
          </button>
        </footer>
      </section>

      <section v-if="source === 'exam' && !years.length" class="empty-state">
        <span>卷</span>
        <h2>暂无真题</h2>
      </section>
    </main>
  </div>

  <Teleport to="body">
    <div v-if="wordDialogOpen" class="word-dialog-backdrop" @click.self="closeWordLookup">
      <section
        class="word-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="word-dialog-title"
      >
        <header>
          <div>
            <h2 id="word-dialog-title">查询词汇</h2>
          </div>
          <button
            type="button"
            class="dialog-close"
            aria-label="关闭查词窗口"
            @click="closeWordLookup"
          >
            ×
          </button>
        </header>
        <form class="word-search" @submit.prevent="lookupWord">
          <input
            v-model="wordQuery"
            autofocus
            maxlength="80"
            autocomplete="off"
            placeholder="例如：sustainable"
            aria-label="要查询的英文单词"
            @input="clearWordLookupResult"
          />
          <button type="submit" :disabled="lookingUpWord">
            {{ lookingUpWord ? '查询中…' : '查询' }}
          </button>
        </form>
        <p v-if="wordLookupError" class="lookup-feedback error" role="alert">
          {{ wordLookupError }}
        </p>
        <div v-if="wordLookupResult" class="lookup-result">
          <h3>{{ wordLookupResult.word }}</h3>
          <div class="lookup-detail">
            <span>中文释义</span>
            <p>{{ wordLookupResult.meaning }}</p>
          </div>
          <div class="lookup-detail example-detail">
            <span>例句</span>
            <p lang="en">{{ wordLookupResult.example }}</p>
            <small v-if="wordLookupResult.exampleTranslation">{{
              wordLookupResult.exampleTranslation
            }}</small>
          </div>
          <p v-if="wordLookupMessage" class="lookup-feedback success" role="status">
            {{ wordLookupMessage }}
          </p>
          <footer>
            <button type="button" class="secondary" :disabled="savingWord" @click="closeWordLookup">
              关闭
            </button>
            <button
              type="button"
              class="save-word-button"
              :disabled="savingWord || !!wordLookupMessage"
              @click="addLookupWord"
            >
              {{ savingWord ? '正在加入…' : wordLookupMessage ? '已加入词库' : '加入词库' }}
            </button>
          </footer>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.reading-shell {
  min-height: calc(100vh - var(--cet-nav-h, 52px));
  background: var(--cet-body-bg);
  color: var(--cet-text);
  font-family: var(--cet-font);
  padding: 34px 24px 72px;
}
.reading-page {
  max-width: 1180px;
  margin: 0 auto;
}
.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 32px;
  margin-bottom: 26px;
}
.eyebrow {
  margin: 0 0 7px;
  color: var(--cet-brand);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.14em;
}
h1 {
  color: var(--cet-ink);
  font-size: 30px;
  line-height: 1.25;
  font-weight: 680;
  margin: 0;
}
.lead {
  max-width: 650px;
  margin: 8px 0 0;
  color: var(--cet-muted);
  font-size: 14px;
}
.exam-summary {
  display: flex;
  background: var(--cet-card-bg);
  border: 1px solid var(--cet-card-border);
  border-radius: 13px;
  overflow: hidden;
}
.exam-summary div {
  min-width: 92px;
  padding: 12px 17px;
  text-align: center;
  border-left: 1px solid var(--cet-line);
}
.exam-summary div:first-child {
  border-left: 0;
}
.exam-summary strong {
  display: block;
  color: var(--cet-ink);
  font-size: 20px;
  font-weight: 680;
  line-height: 1.1;
}
.exam-summary span {
  color: var(--cet-muted);
  font-size: 11px;
}
.config-card,
.workspace,
.empty-state {
  background: var(--cet-card-bg);
  border: 1px solid var(--cet-card-border);
  border-radius: 14px;
}
.config-card {
  padding: 22px;
}
.section-heading,
.section-heading > div {
  display: flex;
  align-items: center;
}
.section-heading {
  justify-content: space-between;
  gap: 18px;
}
.section-heading > div {
  gap: 13px;
}
.step {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--cet-brand-tint);
  color: var(--cet-brand-deep);
  font-size: 12px;
  font-weight: 700;
}
.section-heading h2 {
  margin: 0;
  color: var(--cet-ink);
  font-size: 17px;
  font-weight: 650;
}
.section-heading p {
  margin: 1px 0 0;
  color: var(--cet-muted);
  font-size: 12px;
}
.level-badge,
.original-tag {
  border-radius: 999px;
  background: var(--cet-brand-tint);
  color: var(--cet-brand-deep);
  font-size: 12px;
  font-weight: 650;
  padding: 5px 10px;
}
.source-switch {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-top: 18px;
}
.source-switch button {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 68px;
  padding: 12px 15px;
  border: 1px solid var(--cet-line);
  border-radius: 10px;
  color: var(--cet-text);
  background: var(--cet-surface);
  text-align: left;
  cursor: pointer;
  font: inherit;
  transition: 0.18s ease;
}
.source-switch button:hover {
  border-color: var(--cet-brand);
}
.source-switch button.active {
  border-color: var(--cet-brand);
  box-shadow: 0 0 0 2px var(--cet-brand-tint);
  background: var(--cet-brand-tint);
}
.source-icon {
  display: grid;
  place-items: center;
  flex: 0 0 38px;
  height: 38px;
  border-radius: 9px;
  background: var(--cet-surface-2);
  color: var(--cet-brand-deep);
  font-size: 12px;
  font-weight: 750;
}
.source-switch b {
  color: var(--cet-ink);
  font-size: 14px;
  font-weight: 620;
}
.ai-archive label,.ai-archive select {width:100%;min-width:0;max-width:100%}
.source-panel {
  margin-top: 16px;
  padding: 15px;
  border-radius: 10px;
  background: var(--cet-surface-2);
}
.exam-filters {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 11px;
}
.exam-filters label {
  display: block;
  margin: 0;
  color: var(--cet-muted);
  font-size: 12px;
}
.exam-filters label > span {
  display: block;
  margin-bottom: 6px;
}
.source-panel select {
  width: min(320px, 100%);
  height: 40px;
  padding: 0 11px;
  border: 1px solid var(--cet-input-border);
  border-radius: 8px;
  background: var(--cet-input-bg);
  color: var(--cet-input-text);
  font: inherit;
}
.exam-filters select {
  width: 100%;
}
.status {
  display: inline-block;
  margin: 0 0 0 12px;
  color: var(--cet-muted);
  font-size: 12px;
}
.status.error {
  color: var(--cet-verdict-bad-fg);
}
.type-section {
  margin-top: 28px;
}
.section-heading.simple {
  margin-bottom: 14px;
}
.topic-section {
  margin-top: 24px;
  padding: 20px;
  border: 1px solid var(--cet-card-border);
  border-radius: 14px;
  background: var(--cet-card-bg);
}
.topic-selected {
  border-radius: 999px;
  padding: 5px 10px;
  background: var(--cet-brand-tint);
  color: var(--cet-brand-deep);
  font-size: 12px;
  font-weight: 650;
}
.topic-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.topic-card {
  min-height: 126px;
  padding: 15px;
  border: 1px solid var(--cet-line);
  border-radius: 10px;
  background: var(--cet-surface);
  color: var(--cet-text);
  text-align: left;
  cursor: pointer;
  font: inherit;
  transition: 0.18s ease;
}
.topic-card:hover,
.topic-card.active {
  border-color: var(--cet-brand);
  background: var(--cet-brand-tint);
  box-shadow: 0 4px 14px color-mix(in srgb, var(--cet-brand) 10%, transparent);
}
.topic-label,
.topic-card strong,
.topic-card small {
  display: block;
}
.topic-label {
  color: var(--cet-brand);
  font-size: 11px;
  font-weight: 750;
  letter-spacing: 0.08em;
}
.topic-card strong {
  margin-top: 8px;
  color: var(--cet-ink);
  font-size: 14px;
  font-weight: 650;
}
.topic-card small {
  margin-top: 7px;
  color: var(--cet-muted);
  font-size: 12px;
  line-height: 1.5;
}
.topic-error {
  margin: 12px 0 0;
}
.ai-generate {
  display: block;
  margin: 16px 0 0 auto;
  border: 0;
  border-radius: 8px;
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
  padding: 10px 18px;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.ai-generate:hover:not(:disabled) {
  background: var(--cet-brand-deep);
}
.ai-generate:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}
.type-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 13px;
}
.type-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-height: 188px;
  padding: 19px;
  overflow: hidden;
  border: 1px solid var(--cet-card-border);
  border-radius: 13px;
  background: var(--cet-card-bg);
  color: var(--cet-text);
  text-align: left;
  cursor: pointer;
  font: inherit;
  transition:
    transform 0.18s ease,
    border-color 0.18s ease,
    box-shadow 0.18s ease;
}
.type-card:hover {
  transform: translateY(-2px);
  border-color: var(--cet-brand);
}
.type-card.active {
  border-color: var(--cet-brand);
  box-shadow: 0 5px 20px color-mix(in srgb, var(--cet-brand) 12%, transparent);
}
.type-card.active::after {
  content: '✓';
  position: absolute;
  top: 15px;
  right: 15px;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
  font-size: 12px;
}
.card-number {
  color: var(--cet-brand);
  font-size: 11px;
  font-weight: 750;
  letter-spacing: 0.1em;
}
.type-title {
  margin-top: 9px;
}
.type-title b,
.type-title small {
  display: block;
}
.type-title b {
  color: var(--cet-ink);
  font-size: 19px;
  font-weight: 650;
}
.type-title small {
  color: var(--cet-muted);
  font-size: 11px;
}
.type-count {
  margin-top: 12px;
  color: var(--cet-text);
  font-size: 13px;
}
.type-focus {
  margin-top: 3px;
  color: var(--cet-muted);
  font-size: 12px;
}
.type-bottom {
  display: flex;
  justify-content: space-between;
  width: 100%;
  margin-top: auto;
  padding-top: 13px;
  border-top: 1px solid var(--cet-line);
}
.type-bottom em {
  color: var(--cet-brand-deep);
  font-size: 12px;
  font-style: normal;
  font-weight: 650;
}
.type-bottom small {
  color: var(--cet-muted);
  font-size: 11px;
}
.workspace {
  margin-top: 24px;
  padding: 22px;
}
.real-workspace {
  margin-top: 24px;
  padding: 22px;
  background: var(--cet-card-bg);
  border: 1px solid var(--cet-card-border);
  border-radius: 14px;
}
.exam-loading {
  margin-top: 13px;
  color: var(--cet-muted);
  font-size: 12px;
}
.exam-list {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 9px;
  margin-top: 13px;
}
.exam-modules {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin-top: 13px;
}
.exam-module {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 66px;
  padding: 10px 12px;
  border: 1px solid var(--cet-line);
  border-radius: 10px;
  background: var(--cet-surface);
  color: var(--cet-text);
  text-align: left;
  cursor: pointer;
  font: inherit;
  transition: 0.18s ease;
}
.exam-module:hover,
.exam-module.active {
  border-color: var(--cet-brand);
  background: var(--cet-brand-tint);
}
.exam-module-number {
  display: grid;
  place-items: center;
  flex: 0 0 34px;
  height: 34px;
  border-radius: 8px;
  background: var(--cet-surface-2);
  color: var(--cet-brand-deep);
  font-size: 11px;
  font-weight: 750;
}
.exam-module b,
.exam-module small {
  display: block;
}
.exam-module b {
  color: var(--cet-ink);
  font-size: 13px;
  font-weight: 650;
}
.exam-module small {
  margin-top: 2px;
  color: var(--cet-muted);
  font-size: 10px;
}
.exam-item {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 54px;
  padding: 9px 11px;
  border: 1px solid var(--cet-line);
  border-radius: 9px;
  background: var(--cet-surface);
  color: var(--cet-text);
  text-align: left;
  cursor: pointer;
  font: inherit;
}
.exam-item:hover,
.exam-item.active {
  border-color: var(--cet-brand);
  background: var(--cet-brand-tint);
}
.exam-item-set {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  background: var(--cet-surface-2);
  color: var(--cet-brand-deep);
  font-size: 10px;
  font-weight: 700;
}
.exam-item b,
.exam-item small {
  display: block;
}
.exam-item b {
  color: var(--cet-ink);
  font-size: 12px;
  font-weight: 650;
}
.exam-item small {
  max-width: 145px;
  overflow: hidden;
  color: var(--cet-muted);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.exam-item-arrow {
  margin-left: auto;
  color: var(--cet-brand);
  font-size: 17px;
}
.exam-instruction {
  margin: 17px 0 0;
  padding: 11px 13px;
  border-radius: 8px;
  background: var(--cet-surface-2);
  color: var(--cet-muted);
  font-size: 12px;
  line-height: 1.65;
}
.real-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(315px, 0.75fr);
  gap: 14px;
  margin-top: 15px;
  align-items: start;
}
.real-paper {
  min-width: 0;
  padding: 17px;
  border: 1px solid var(--cet-line);
  border-radius: 10px;
  background: var(--cet-surface);
}
.real-paper h3 {
  margin: 0 0 13px;
  color: var(--cet-ink);
  font-size: 17px;
  font-weight: 650;
}
.real-passage {
  margin: 0;
  color: var(--cet-text);
  font:
    15px/1.9 Georgia,
    'Times New Roman',
    serif;
  white-space: pre-wrap;
}
.word-bank.actual {
  grid-template-columns: repeat(2, 1fr);
}
.word-bank.actual span {
  color: var(--cet-text);
}
.answer-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  margin-top: 16px;
  padding-top: 13px;
  border-top: 1px solid var(--cet-line);
}
.answer-grid label {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--cet-text);
  font-size: 12px;
}
.answer-grid select,
.matching-answer select {
  min-width: 70px;
  padding: 5px 7px;
  border: 1px solid var(--cet-input-border);
  border-radius: 6px;
  background: var(--cet-input-bg);
  color: var(--cet-input-text);
  font: inherit;
}
.matching-real {
  grid-template-columns: minmax(0, 1.35fr) minmax(350px, 0.8fr);
}
.real-paragraph {
  display: grid;
  grid-template-columns: 27px 1fr;
  gap: 9px;
  padding: 10px 0;
  border-top: 1px solid var(--cet-line);
}
.real-paragraph:first-of-type {
  border-top: 0;
  padding-top: 0;
}
.real-paragraph > b {
  color: var(--cet-brand-deep);
  font-size: 13px;
}
.real-paragraph p {
  margin: 0;
  color: var(--cet-text);
  font:
    14px/1.75 Georgia,
    'Times New Roman',
    serif;
}
.real-paragraph.wrong-evidence-paragraph {
  margin: 6px -10px;
  padding: 12px 10px;
  border-left: 3px solid var(--cet-brand);
  border-radius: 7px;
  background: var(--cet-brand-tint);
}
.real-paragraph.focused-evidence-paragraph {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--cet-brand) 34%, transparent);
}
.matching-answer {
  display: grid;
  grid-template-columns: 28px 1fr 90px;
  gap: 8px;
  align-items: start;
  padding: 11px 0;
  border-top: 1px solid var(--cet-line);
  color: var(--cet-text);
  font-size: 12px;
  line-height: 1.5;
}
.matching-answer:first-of-type {
  border-top: 0;
  padding-top: 0;
}
.matching-answer > b {
  color: var(--cet-brand-deep);
}
.real-careful {
  display: grid;
  gap: 15px;
  margin-top: 15px;
}
.careful-real-unit {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(370px, 1fr);
  gap: 14px;
  align-items: start;
}
.real-question {
  padding: 10px 0;
  border-top: 1px solid var(--cet-line);
}
.real-question:first-of-type {
  border-top: 0;
  padding-top: 0;
}
.real-question > b {
  display: block;
  color: var(--cet-ink);
  font-size: 12px;
  line-height: 1.55;
}
.real-question label {
  display: block;
  margin-top: 7px;
  color: var(--cet-text);
  font-size: 12px;
  line-height: 1.45;
}
.real-question input {
  accent-color: var(--cet-brand);
}
.submit-reading {
  border: 0;
  border-radius: 8px;
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
  padding: 9px 17px;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.submit-reading:hover:not(:disabled) {
  background: var(--cet-brand-deep);
}
.submit-reading:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}
.reading-probe { font-size: 15px; line-height: 1.7; overflow-wrap: anywhere; }
.reading-probe :is(textarea,input[type="text"],fieldset) {
  display: block; margin: 6px 0 12px; padding: 10px 12px; width: 100%; min-width: 0;
  box-sizing: border-box; border: 1px solid var(--cet-line); background: var(--cet-surface-2);
  color: var(--cet-ink); font: inherit;
}
.reading-probe :is(blockquote,fieldset label) { margin: 8px 0; padding: 5px 10px; }
.reading-probe blockquote { border-left: 3px solid var(--rl-orange, var(--cet-brand)); }
.diagnose-toggle, .reading-probe fieldset label, .probe-actions { display: flex; gap: 10px; align-items: baseline; }
.reading-probe button:not(.lookup-word-button) {
  background: transparent; color: var(--cet-brand-deep); border: 1px solid var(--cet-line);
  padding: 7px 12px; font: inherit; cursor: pointer;
}
.reading-probe button:disabled { opacity: .55; cursor: default; }
.probe-actions { flex-wrap: wrap; }
.result-card {
  margin-top: 18px;
  padding: 15px;
  border: 1px solid var(--cet-line);
  border-radius: 10px;
  background: var(--cet-surface-2);
}
.result-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}
.result-card-head > strong {
  color: var(--cet-brand-deep);
  font-size: 16px;
}
.lookup-word-button {
  border: 1px solid var(--cet-brand);
  border-radius: 8px;
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
  padding: 8px 14px;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.lookup-word-button:hover {
  background: var(--cet-brand-deep);
}
.result-row {
  display: grid;
  grid-template-columns: 30px 180px 1fr;
  gap: 9px;
  align-items: start;
  padding: 10px 0;
  border-top: 1px solid var(--cet-line);
  font-size: 12px;
}
.result-row b {
  color: var(--cet-ink);
}
.result-row small {
  color: var(--cet-muted);
}
.result-explanation { overflow-wrap: anywhere; }
.result-row.wrong > span {
  color: var(--cet-verdict-bad-fg);
}
.matching-evidence {
  grid-column: 2 / -1;
  margin-top: 3px;
  padding: 11px 12px;
  border: 1px solid color-mix(in srgb, var(--cet-brand) 28%, var(--cet-line));
  border-radius: 8px;
  background: var(--cet-card-bg);
}
.matching-evidence-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.matching-evidence-head strong {
  color: var(--cet-brand-deep);
  font-size: 12px;
}
.matching-evidence-head button {
  border: 1px solid var(--cet-brand);
  border-radius: 7px;
  background: transparent;
  color: var(--cet-brand-deep);
  padding: 5px 9px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.matching-evidence p {
  margin: 8px 0 0;
  color: var(--cet-text);
  font:
    13px/1.65 Georgia,
    'Times New Roman',
    serif;
}
.workspace-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 20px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--cet-line);
}
.workspace-head h2 {
  margin: 8px 0 2px;
  color: var(--cet-ink);
  font-size: 21px;
  font-weight: 650;
}
.workspace-head h2 small {
  color: var(--cet-muted);
  font-size: 12px;
  font-weight: 450;
}
.workspace-head p {
  margin: 0;
  color: var(--cet-muted);
  font-size: 12px;
}
.timer-preview {
  min-width: 88px;
  text-align: right;
}
.timer-preview span,
.timer-preview strong {
  display: block;
}
.timer-preview span {
  color: var(--cet-muted);
  font-size: 11px;
}
.timer-preview strong {
  color: var(--cet-ink);
  font:
    650 22px/1.3 ui-monospace,
    SFMono-Regular,
    Menlo,
    monospace;
}
.blueprint {
  margin-top: 18px;
}
.banked-layout,
.matching-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(320px, 0.75fr);
  gap: 14px;
  align-items: start;
}
.paper-card {
  border: 1px solid var(--cet-line);
  border-radius: 10px;
  background: var(--cet-surface);
  padding: 17px;
}
.paper-label {
  margin-bottom: 15px;
  color: var(--cet-brand);
  font-size: 10px;
  font-weight: 750;
  letter-spacing: 0.1em;
}
.skeleton {
  display: block;
  border-radius: 5px;
  background: var(--cet-surface-2);
}
.title-line {
  width: 44%;
  height: 17px;
  margin-bottom: 18px;
}
.text-line {
  height: 9px;
  margin: 10px 0;
}
.blank-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 18px;
}
.blank-strip span {
  border: 1px dashed var(--cet-brand);
  border-radius: 6px;
  color: var(--cet-brand-deep);
  padding: 4px 7px;
  font-size: 11px;
}
.word-bank {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 7px;
}
.word-bank span {
  padding: 7px;
  border-radius: 6px;
  background: var(--cet-surface-2);
  color: var(--cet-muted);
  font-size: 11px;
}
.word-bank b {
  color: var(--cet-brand-deep);
  margin-right: 4px;
  font-weight: 700;
}
.answer-progress {
  margin-top: 15px;
  padding-top: 12px;
  border-top: 1px solid var(--cet-line);
  color: var(--cet-muted);
  font-size: 11px;
}
.long-paper {
  max-height: 570px;
  overflow: hidden;
}
.paragraph-row {
  display: grid;
  grid-template-columns: 27px 1fr;
  gap: 7px;
  margin: 10px 0;
}
.paragraph-row b {
  color: var(--cet-brand-deep);
  font-size: 11px;
}
.paragraph-row span {
  display: grid;
  gap: 5px;
}
.paragraph-row i {
  display: block;
  width: 96%;
  height: 7px;
  border-radius: 4px;
  background: var(--cet-surface-2);
}
.paragraph-row i:last-child {
  width: 72%;
}
.questions-card {
  display: grid;
  gap: 9px;
}
.compact-question {
  display: grid;
  grid-template-columns: 25px 1fr auto;
  align-items: center;
  gap: 8px;
}
.compact-question b {
  color: var(--cet-ink);
  font-size: 11px;
}
.compact-question .skeleton {
  height: 8px;
}
.compact-question button {
  border: 1px solid var(--cet-line);
  border-radius: 5px;
  background: var(--cet-surface-2);
  color: var(--cet-muted);
  font-size: 10px;
  padding: 5px 7px;
}
.careful-layout {
  display: grid;
  gap: 15px;
}
.careful-unit {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(360px, 1fr);
  gap: 14px;
  align-items: start;
}
.mcq-preview {
  padding: 10px 0;
  border-top: 1px solid var(--cet-line);
}
.mcq-preview:first-of-type {
  border-top: 0;
}
.mcq-preview > div {
  display: grid;
  grid-template-columns: 24px 1fr;
  align-items: center;
  gap: 7px;
}
.mcq-preview > div b {
  color: var(--cet-ink);
  font-size: 11px;
}
.mcq-preview > div .skeleton {
  height: 8px;
}
.mcq-preview > span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: 25%;
  margin-top: 7px;
}
.mcq-preview i {
  color: var(--cet-brand-deep);
  font-size: 10px;
  font-style: normal;
}
.mcq-preview em {
  width: 60%;
  height: 6px;
  border-radius: 4px;
  background: var(--cet-surface-2);
}
.workspace-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 16px;
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--cet-line);
}
.workspace-foot p {
  margin: 0;
  color: var(--cet-muted);
  font-size: 12px;
}
.workspace-foot b {
  color: var(--cet-text);
  font-weight: 650;
}
.workspace-foot button {
  border: 0;
  border-radius: 8px;
  background: var(--cet-surface-2);
  color: var(--cet-muted);
  padding: 9px 15px;
  font: inherit;
  font-size: 12px;
}
.empty-state {
  margin-top: 24px;
  padding: 58px 24px;
  text-align: center;
}
.empty-state > span {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  margin: 0 auto 12px;
  border-radius: 12px;
  background: var(--cet-brand-tint);
  color: var(--cet-brand-deep);
  font-weight: 700;
}
.empty-state h2 {
  color: var(--cet-ink);
  font-size: 18px;
  font-weight: 650;
}
.empty-state p {
  max-width: 500px;
  margin: 7px auto 0;
  color: var(--cet-muted);
  font-size: 13px;
}
.word-dialog-backdrop {
  position: fixed;
  z-index: 3000;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(17, 29, 35, 0.48);
  backdrop-filter: blur(3px);
}
.word-dialog {
  width: min(560px, 100%);
  max-height: min(760px, calc(100vh - 40px));
  overflow-y: auto;
  padding: 22px;
  border: 1px solid var(--cet-card-border);
  border-radius: 15px;
  background: var(--cet-card-bg);
  color: var(--cet-text);
  box-shadow: 0 24px 70px rgba(9, 28, 24, 0.24);
  font-family: var(--cet-font);
}
.word-dialog > header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}
.word-dialog > header span {
  color: var(--cet-brand);
  font-size: 10px;
  font-weight: 750;
  letter-spacing: 0.13em;
}
.word-dialog > header h2 {
  margin: 4px 0 0;
  color: var(--cet-ink);
  font-size: 21px;
}
.dialog-close {
  width: 32px;
  height: 32px;
  border: 1px solid var(--cet-line);
  border-radius: 8px;
  background: var(--cet-surface);
  color: var(--cet-muted);
  font: 22px/1 var(--cet-font);
  cursor: pointer;
}
.word-search {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 9px;
  margin-top: 16px;
}
.word-search input {
  min-width: 0;
  height: 42px;
  padding: 0 12px;
  border: 1px solid var(--cet-input-border);
  border-radius: 8px;
  outline: 0;
  background: var(--cet-input-bg);
  color: var(--cet-input-text);
  font: inherit;
}
.word-search input:focus {
  border-color: var(--cet-brand);
  box-shadow: 0 0 0 2px var(--cet-brand-tint);
}
.word-search button,
.save-word-button {
  border: 0;
  border-radius: 8px;
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
  padding: 0 17px;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.word-search button:disabled,
.save-word-button:disabled {
  cursor: wait;
  opacity: 0.55;
}
.lookup-result {
  margin-top: 18px;
  padding-top: 17px;
  border-top: 1px solid var(--cet-line);
}
.lookup-result > h3 {
  margin: 0 0 15px;
  color: var(--cet-ink);
  text-align: center;
  font:
    680 31px/1.2 Georgia,
    'Times New Roman',
    serif;
}
.lookup-detail {
  padding: 12px;
  border-radius: 9px;
  background: var(--cet-surface-2);
}
.lookup-detail + .lookup-detail {
  margin-top: 9px;
}
.lookup-detail > span {
  color: var(--cet-brand);
  font-size: 10px;
  font-weight: 750;
  letter-spacing: 0.1em;
}
.lookup-detail p {
  margin: 6px 0 0;
  color: var(--cet-text);
  font-size: 13px;
  line-height: 1.65;
}
.example-detail p {
  font:
    14px/1.65 Georgia,
    'Times New Roman',
    serif;
}
.lookup-detail small {
  display: block;
  margin-top: 5px;
  color: var(--cet-muted);
  line-height: 1.55;
}
.lookup-result footer {
  display: flex;
  justify-content: flex-end;
  gap: 9px;
  margin-top: 16px;
}
.lookup-result footer button {
  min-height: 38px;
  padding: 0 15px;
}
.lookup-result footer .secondary {
  border: 1px solid var(--cet-line);
  border-radius: 8px;
  background: var(--cet-surface);
  color: var(--cet-text);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.lookup-feedback {
  margin: 12px 0 0;
  font-size: 12px;
}
.lookup-feedback.error {
  color: var(--cet-verdict-bad-fg);
}
.lookup-feedback.success {
  color: var(--cet-brand-deep);
  text-align: right;
}
@media (max-width: 850px) {
  .page-head {
    align-items: flex-start;
    flex-direction: column;
  }
  .type-grid {
    grid-template-columns: 1fr;
  }
  .topic-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .exam-filters,
  .exam-modules {
    grid-template-columns: 1fr;
  }
  .banked-layout,
  .matching-layout,
  .careful-unit {
    grid-template-columns: 1fr;
  }
  .exam-list,
  .real-grid,
  .matching-real,
  .careful-real-unit {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 600px) {
  .reading-shell {
    padding: 24px 14px 60px;
  }
  .source-switch {
    grid-template-columns: 1fr;
  }
  .topic-grid {
    grid-template-columns: 1fr;
  }
  .exam-summary {
    width: 100%;
  }
  .exam-summary div {
    flex: 1;
    min-width: 0;
    padding: 10px;
  }
  .workspace-head,
  .workspace-foot {
    align-items: flex-start;
    flex-direction: column;
  }
  .result-row {
    grid-template-columns: 27px 1fr;
  }
  .result-row small {
    grid-column: 2;
  }
  .matching-evidence {
    grid-column: 1 / -1;
  }
  .timer-preview {
    text-align: left;
  }
  .status {
    display: block;
    margin: 8px 0 0;
  }
  .result-card-head {
    align-items: flex-start;
    flex-direction: column;
  }
  .word-search {
    grid-template-columns: 1fr;
  }
  .word-search button {
    min-height: 40px;
  }
}
</style>
<style scoped src="./readingDesk.css"></style>
<style scoped>
.reading-page .sky { margin-bottom: 20px; }
#app .reading-page .sky h1 { font: 700 clamp(24px,3vw,36px)/1.3 var(--cet-serif); margin: 0; color: inherit; }
.reading-page .config-card .section-heading > div > div { display: flex; align-items: center; gap: 12px; }
.reading-page .reading-book-model { width: 78px; height: 72px; margin: -14px 0 -14px -10px; }
#app .reading-page .sky .exam-summary { display: flex; gap: 24px; margin: 22px 0 0; padding: 0; text-align: left; }
#app .reading-page .sky .exam-summary div { padding: 0; min-width: auto; border: none; }
#app .reading-page .sky .exam-summary :is(strong,span) { color: inherit; }
@media (max-width: 660px) {
  #app .reading-page .sky .exam-summary { gap: 10px; margin-top: 12px; }
  #app .reading-page .sky .exam-summary strong { font-size: 18px; }
  #app .reading-page .sky .exam-summary span { font-size: 12px; }
  .reading-page .reading-book-model { width: 56px; height: 56px; margin: -8px; }
  .reading-page .sky :deep(.sky-print) { object-position: 28% 54%; }
}
</style>
