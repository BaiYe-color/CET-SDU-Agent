<script setup lang="ts">
import TeachingExplanation from '@/components/TeachingExplanation.vue'
import { vocabularyPrompt, vocabularyReview } from '@/utils/vocabularyTeaching'
import { trackLearning } from '@/utils/learningTrail'
import { activityKey } from '@/utils/trainingTarget'
import { DictionaryService } from '@/api/api';
import {
  fetchList as apiFetchList,
  fetchLists as apiFetchLists,
  fetchWord as apiFetchWord,
  submitReview as apiSubmitReview,
  fetchToday as apiFetchToday,
  submitListReview as apiSubmitListReview,
  setReviewFlag as apiSetReviewFlag,
  type ListSummaryDto,
  type WordDto,
} from '@/api/vocab';
import { onMounted, onUnmounted, reactive, computed, watch, ref } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import Message from '@/components/IMessage.vue'
import TopNav from '@/components/TopNav.vue'
import VocabTabs from '@/components/VocabTabs.vue'
import TypingEffects from '@/components/TypingEffects.vue'
import TypingFeedbackControls from '@/components/TypingFeedbackControls.vue'
import StudyCompanion from '@/components/StudyCompanion.vue'
import VocabularyMastery from '@/components/VocabularyMastery.vue'
import VocabQuickAssessment from '@/components/VocabQuickAssessment.vue'
import type { VocabularyMasteryStats } from '@/components/vocabularyMasteryMetrics'
import { getListNo, setListNo, bookFromLevel, currentBook, type Book } from '@/composables/vocabSession'
import { useTypingFeedback } from '@/composables/useTypingFeedback'
import { randomBlanks, shuffled } from '@/utils/spelling'
import type { TypingFeedbackKind } from '@/utils/typingSound'

import audioManager from '@/utils/audio';


const router = useRouter();
const route = useRoute();

const skillInputRef = ref<HTMLInputElement | null>(null);
const wordRowRef = ref<HTMLElement | null>(null)
const {
  typingEffects, effectsEnabled, soundEnabled, reducedMotion, motionActive, feedback,
  toggleTypingEffects, toggleTypingSound, showFeedback, clearTypingFeedback,
} = useTypingFeedback<{ index: number; key: string; kind: TypingFeedbackKind }>()
const needsRetry = ref(false)
let messageTimer: ReturnType<typeof setTimeout> | undefined

function showTypingFeedback(index: number, key: string, kind: TypingFeedbackKind, source?: HTMLElement) {
  const letter = motionActive.value ? wordRowRef.value?.querySelectorAll<HTMLElement>('.char')[index] : undefined
  showFeedback({ index, key, kind }, [letter, source === letter ? undefined : source], wordRowRef.value)
}

function handleVirtualKey(key: string, event: MouseEvent) {
  handleKeyPress({ key }, event.currentTarget as HTMLElement)
}

const handleSkillEnter=()=>{
  state.skillFocus = false
  skillInputRef.value?.blur()
}

type PracticeMode = '0' | '1'

interface WordExplanation {
  mean_en?: string
  mean_cn?: string
  word_etyma?: string
  sentence?: string
  sentence_trans?: string
}

const review: PracticeMode = route.query.review === '1' ? '1' : '0';
const initialBook = currentBook()
// URL ?list=X overrides the shared store; otherwise pick up where dictation/typing left off.
const linkedList = Number(route.query.list)
const initialListNo = Number.isSafeInteger(linkedList) && linkedList > 0 ? linkedList : getListNo(initialBook)

const state = reactive({
  list: [] as WordDto[],
  reviewType: review,
  current: 0,
  explainStatus: {} as Record<string, 'loading' | 'error' | undefined>,
  enterAudio: 'mean_en' as 'mean_en' | 'sentence',
  reviewSentence: false, // 复习状态展示词根和例句
  msg:{
    type:'error',
    text: ''
  },
  explain: {
    abandoned:{
      mean_en: 'forsaken by owner or keeper; free from constraint.',
      mean_cn: 'adj. 被抛弃的；废弃的，放纵的，不再考虑的; v. 放弃，逃离，中止（abandon 的过去式和过去分词）',
      word_etyma: '',
      sentence: `At the captain's order, they abandoned ship.`,
      sentence_trans: '在船长的命令下，他们弃船离开了。'
    },
    Christ: {
      mean_cn: '基督; 耶稣基督'
    },
    ninetheen:{
      mean_cn: '十九'
    },
  } as Record<string, WordExplanation | undefined>,
  skills: readSkills(initialBook),
  skillFocus: false,
  wordHadError: false,
  listNo: initialListNo,
  book: initialBook,
  lists: [] as ListSummaryDto[],
  markedCurrent: false,
})

const listLoading = ref(true)
let listRequest = 0
let listsIndexRequest = 0
const finalizingList = ref(false)
const masteryStats = ref<VocabularyMasteryStats | null>(null)
const masteryLoading = ref(false)
const masteryError = ref(false)
let masteryRequest: AbortController | undefined
let masteryDisposed = false

async function refreshMastery() {
  if (masteryDisposed) return
  masteryRequest?.abort()
  const request = new AbortController()
  masteryRequest = request
  masteryLoading.value = true
  masteryError.value = false
  try {
    const response = await fetch(`/api/vocab/syllabus-stats?book=${encodeURIComponent(state.book)}`, { signal: request.signal, headers: { Accept: 'application/json' } })
    if (!response.ok) throw new Error('Statistics unavailable')
    const stats = await response.json() as VocabularyMasteryStats
    if (!request.signal.aborted) masteryStats.value = stats
  } catch {
    if (!request.signal.aborted) masteryError.value = true
  } finally {
    if (!request.signal.aborted) masteryLoading.value = false
  }
}

watch(() => state.book, () => { masteryStats.value = null; void refreshMastery() }, { immediate: true })

async function refreshLearningData() {
  const book = state.book, list = state.listNo
  await Promise.all([loadListsIndex(book), loadCetList(book, list), refreshMastery()])
}

async function markCurrentMastered() {
  const wid = currentWordEntry.value?.id
  if (!wid || state.markedCurrent) return
  try {
    await apiSetReviewFlag({ word_id: wid, flag: 2 })
    if (currentWordEntry.value?.id === wid) state.markedCurrent = true
    void refreshMastery()
  } catch (e) {
    console.warn('[vocab] markCurrentMastered failed:', e)
  }
}

async function onLevelChange(lv: 'CET-4' | 'CET-6') {
  const nextBook: 'cet4' | 'cet6' = bookFromLevel(lv)
  if (nextBook === state.book) return
  // Pick up where the other book was last left, not always list 1.
  const targetList = getListNo(nextBook)
  audioManager.stopOnlineAudio?.()
  state.book = nextBook
  state.skills = readSkills(nextBook)
  state.listNo = targetList
  state.lists = []
  state.list = []
  state.current = 0
  await openBook(nextBook, targetList, 0, true)
}

function replaceListLink(listNo: number) {
  const query = { ...route.query }
  delete query.word
  delete query.index
  query.list = String(listNo)
  void router.replace({ query })
}

async function openBook(book: Book, requested: number, index: number, switched = false) {
  const request = ++listRequest
  listLoading.value = true
  const due = switched || route.query.list ? requested : apiFetchToday(book)
    .then(today => today.lists[0]?.list_no ?? requested)
    .catch(() => requested)
  const [, preferred] = await Promise.all([loadListsIndex(book), due])
  if (request !== listRequest || masteryDisposed) return
  const hasList = (n: number) => state.lists.some(item => item.list_no === n)
  const saved = getListNo(book)
  const target = !state.lists.length || hasList(preferred) ? preferred
    : hasList(saved) ? saved : state.lists[0]!.list_no
  const staleLink = !!route.query.list && Number(route.query.list) !== target
  state.listNo = target
  if (switched || staleLink) replaceListLink(target)
  await loadCetList(book, target, staleLink ? 0 : index)
}

const levelLabel = computed(() => (state.book === 'cet6' ? 'CET-6' : 'CET-4'))

async function loadListsIndex(book: 'cet4' | 'cet6') {
  const request = ++listsIndexRequest
  try {
    const lists = await apiFetchLists(book)
    if (request === listsIndexRequest && !masteryDisposed) state.lists = lists
  } catch (e) {
    if (request === listsIndexRequest && !masteryDisposed) state.lists = []
    console.warn('[vocab] fetchLists failed:', e)
  }
}

async function setList(n: number) {
  if (n === state.listNo || !Number.isInteger(n) || n <= 0) return
  if (await loadCetList(state.book, n)) {
    replaceListLink(n)
    wordRowRef.value?.focus({ preventScroll: true })
  }
}

async function loadCetList(book: 'cet4' | 'cet6', listNo: number, startIndex = 0) {
  const request = ++listRequest
  listLoading.value = true
  clearTimeout(messageTimer)
  messageTimer = undefined
  state.msg.text = ''
  try {
    const words = await apiFetchList(book, listNo)
    if (request !== listRequest || masteryDisposed) return false
    if (!words.length) throw new Error('该词表没有可练习的单词')
    state.list = shuffled(words)
    state.current = Math.min(startIndex, Math.max(state.list.length - 1, 0))
    state.book = book
    state.listNo = listNo
    setListNo(book, listNo)
    return true
  } catch (e: any) {
    if (request !== listRequest || masteryDisposed) return false
    console.warn('[vocab] fetchList failed:', e)
    state.list = []
    state.msg = { type: 'error', text: `加载 List ${listNo} 失败: ${e?.message || e}` }
    return false
  } finally {
    if (request === listRequest) listLoading.value = false
  }
}

async function saveCurrentReview() {
  const wid = (currentWordEntry.value ?? localWordLookup.value)?.id
  if (!wid) return
  const book = state.book
  const correct = spellingComplete.value && !state.wordHadError && !usedAnswerHint
  const step = {
    event_id:spellingId, activity_id:spellingId, material_id:wid,
    step:spellingComplete.value || state.wordHadError ? 'recall' : 'skip',
    correct:spellingComplete.value || state.wordHadError ? correct : undefined,
    assisted:usedAnswerHint || blankPositions.value.length < wordLetters.value.length,
    mode:'partial_spelling',skill:'spelling',
  }
  await apiSubmitReview(wid, correct)
  if (masteryDisposed) return
  trackLearning('typing','step',book,step)
  void refreshMastery()
}

async function finalizeCurrentList() {
  if (!state.list.length || finalizingList.value) return
  finalizingList.value = true
  const { book, listNo } = state
  try {
    if (!lastWordReviewSaved.value) {
      await saveCurrentReview()
      if (masteryDisposed || state.book !== book || state.listNo !== listNo || listLoading.value) return
      lastWordReviewSaved.value = true
    }
    const r = await apiSubmitListReview(book, listNo)
    if (masteryDisposed || state.book !== book || state.listNo !== listNo || listLoading.value) return
    void refreshMastery()
    const pct = Math.round(r.session_rate * 100)
    const msg = r.remembered
      ? `本轮记忆率 ${pct}%，进入阶段 ${r.ebbinghaus_stage}，下次复习 ${r.days_until_due} 天后 (${r.next_due_date})`
      : `本轮记忆率 ${pct}%，未达到 70%，明天再来一遍`
    // Default (confirm) = the action that makes sense for the outcome.
    // Cancel = the other reasonable choice. Either way we end up in a
    // usable state — no blank playground.
    const primaryIsNext = r.remembered
    const primaryLabel = primaryIsNext ? '下一个 list' : '再来一遍'
    const secondaryLabel = primaryIsNext ? '重刷本 list' : '跳过到下个'
    // Native confirm: OK = primary, Cancel = secondary. Simple and no modal
    // dependency. If we outgrow this, swap in a custom `.panel`-styled modal.
    const chosePrimary = window.confirm(`${msg}\n\n[确定] ${primaryLabel}\n[取消] ${secondaryLabel}`)
    const jumpNext = chosePrimary ? primaryIsNext : !primaryIsNext
    if (jumpNext) await jumpToNextDue()
    else await loadCetList(state.book, state.listNo)
  } catch (e: any) {
    if (masteryDisposed || state.book !== book || state.listNo !== listNo) return
    console.warn('[vocab] finalizeList failed:', e)
    state.msg = { type: 'error', text: `保存 list 进度失败：${e?.message || e}` }
  } finally {
    finalizingList.value = false
  }
}

async function jumpToNextDue() {
  try {
    const request = listRequest
    const today = await apiFetchToday(state.book)
    if (request !== listRequest || masteryDisposed) return
    const next = today.lists.find(l => l.list_no !== state.listNo) ?? today.lists[0]
    if (next) {
      if (await loadCetList(state.book, next.list_no)) {
        replaceListLink(next.list_no)
      }
    } else {
      state.msg = { type: 'info', text: '今日复习全部完成 🎉' }
    }
  } catch (e) {
    console.warn('[vocab] jumpToNextDue failed:', e)
  }
}

const requestedWord = computed(() => typeof route.query.word === 'string' ? route.query.word.trim() : '')
const currentWordEntry = computed(() => {
  if (!requestedWord.value) return state.list[state.current]
  const spelling = requestedWord.value.toLowerCase()
  return state.list.find(word => word.en.toLowerCase() === spelling)
})
const localWordLookup = ref<WordDto | null>(null)
const localWordLoading = ref(false)
watch([requestedWord, () => state.book], async ([word, book], _previous, onCleanup) => {
  localWordLookup.value = null
  localWordLoading.value = Boolean(word)
  if (!word) return
  let active = true
  onCleanup(() => { active = false })
  const entry = await apiFetchWord(book, word.toLowerCase())
  if (active) {
    localWordLookup.value = entry
    localWordLoading.value = false
  }
}, { immediate: true })

const currentWord = computed(() => currentWordEntry.value?.en || requestedWord.value)
const wordLetters = computed(() => Array.from(currentWord.value))
const blankPositions = ref<number[]>([])
const filledBlanks = ref(0)
const answerVisible = ref(false)
let usedAnswerHint = false
let firstMissed: number | undefined
let spellingId = activityKey()
const lastWordReviewSaved = ref(false)
const nextBlankIndex = computed<number | undefined>(() => blankPositions.value[filledBlanks.value])
const spellingComplete = computed(() => blankPositions.value.length > 0 && nextBlankIndex.value === undefined)
const visibleLetters = computed(() => {
  const unfilled = new Set(blankPositions.value.slice(filledBlanks.value))
  return wordLetters.value.map((letter, index) => unfilled.has(index) ? null : letter)
})

function toggleWordAnswer() {
  answerVisible.value = !answerVisible.value
  if (answerVisible.value && !spellingComplete.value) usedAnswerHint = true
}

function resetSpelling() {
  spellingId = activityKey()
  blankPositions.value = randomBlanks(wordLetters.value)
  filledBlanks.value = 0
  answerVisible.value = false
  usedAnswerHint = false
  firstMissed = undefined
  needsRetry.value = false
  lastWordReviewSaved.value = false
  state.wordHadError = false
  state.enterAudio = 'mean_en'
  state.reviewSentence = false
  clearTypingFeedback()
  if (messageTimer !== undefined) {
    clearTimeout(messageTimer)
    messageTimer = undefined
    state.msg.text = ''
  }
}

watch([
  currentWord,
  requestedWord,
  () => state.current,
  () => requestedWord.value ? null : state.list,
], resetSpelling, { immediate: true })
watch(currentWordEntry, () => { state.markedCurrent = false })

// Retain legacy notes as the starting point for each book. Subsequent edits
// belong only to the active book, even for the same spelling.
function readSkills(book: Book): Record<string, string> {
  try {
    const raw = localStorage.getItem('word_skills-' + book) ?? localStorage.getItem('word_skills')
    const notes = raw && JSON.parse(raw)
    if (notes && typeof notes === 'object' && !Array.isArray(notes)) return notes
  } catch { /* Ignore invalid legacy notes without removing them. */ }
  return {}
}

const currentSkill = computed({
  get: () => state.skills[currentWord.value],
  set: (value) => { state.skills[currentWord.value] = value },
})

const showErrorMessage=(text = '')=>{
  clearTimeout(messageTimer);
  state.msg = { type: 'error', text };
  messageTimer = setTimeout(() => {
    state.msg.text = '';
    messageTimer = undefined;
  }, 2000);
}

const explanationKey = (book: Book, word: string) => 'cet-agent-explanation-' + book + '-' + word
const currentKey = computed(() => explanationKey(state.book, currentWord.value))
const currentExplain = computed(() => state.explain[currentKey.value] ?? state.explain[currentWord.value])
const currentExplainStatus = computed(() => state.explainStatus[currentKey.value])
const localMeaning = computed(() => {
  const word = currentWordEntry.value ?? localWordLookup.value
  return word?.zh_full?.trim() || word?.zh?.trim() || ''
})
const currentMeaning = computed(() => localMeaning.value || currentExplain.value?.mean_cn?.trim() || '')
const showExamples = computed(() => state.reviewType === '0' || state.reviewSentence)
const spellingCue = computed(() => {
  const index = requestedWord.value ? undefined : state.current
  if (!spellingComplete.value) {
    return vocabularyPrompt({ text: currentMeaning.value, exercise: 'spelling', blank: nextBlankIndex.value, index })
  }
  return vocabularyReview({
    word: currentWord.value, meaning: currentMeaning.value, exercise: 'spelling', index,
    example: showExamples.value ? currentExplain.value?.sentence : undefined,
    missed: firstMissed, assisted: usedAnswerHint || blankPositions.value.length < wordLetters.value.length,
  })
})
const showWordDetails = computed(() => {
  const explanation = currentExplain.value
  return spellingComplete.value && explanation && Boolean(
    explanation.mean_en || (showExamples.value && (explanation.word_etyma || explanation.sentence || explanation.sentence_trans)),
  )
})

const handleClickSentence=(sentence: string)=>{
  audioManager.playOnlineAudio(sentence);
}

const playCurrentWord = () => {
  if (currentWord.value) audioManager.playOnlineAudio(String(currentWord.value));
}

const onSkillChange = () => {
  localStorage.setItem(
    'word_skills-' + state.book,
    JSON.stringify(state.skills),
  )
}

const handleKeyPress = (event: Partial<KeyboardEvent> & { key: string }, source?: HTMLElement) => {
  // Native controls handle their own Enter/Space keys; do not advance a word from a button.
  const control = event.target instanceof HTMLElement
    ? event.target.closest('input, textarea, select, button, a, summary, [data-practice-control], [contenteditable]:not([contenteditable="false"]), [role="textbox"]')
    : null;
  // Practice buttons keep native Enter/Space behavior and still accept physical letters.
  if (control && !(control.matches('[data-typing-key], .word-listen, .word-answer-toggle, .mode-btn, .key-action') && /^[a-z]$/i.test(event.key))) return;
  if (state.skillFocus || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || document.hidden || event.repeat) {
    return;
  }
  if (!currentWord.value || finalizingList.value || listLoading.value) return;
  if (event.key === 'ArrowRight' || event.key === 'Enter') {
    event.preventDefault?.();
    if (!requestedWord.value && state.current === state.list.length - 1) {
      void finalizeCurrentList();
      return;
    }
    void saveCurrentReview().catch(error => console.warn('[vocab] submitReview failed:', error));
    if (requestedWord.value) {
      const query = { ...route.query };
      delete query.word;
      void router.replace({ query });
    } else {
      state.current++;
    }
    return;
  }

  if (event.key === 'ArrowLeft') {
    event.preventDefault?.();
    if (state.current > 0 && !requestedWord.value) state.current--;
    else showErrorMessage('已经是第一个了');
    return;
  }

  if (event.key === ' ') {
    event.preventDefault?.();
    playCurrentWord();
    return;
  }

  if (['ArrowUp', 'ArrowDown', 'Shift'].includes(event.key) && spellingComplete.value) {
    event.preventDefault?.();
    if (!showExamples.value) {
      state.reviewSentence = true;
      return;
    }
    const text = currentExplain.value?.[state.enterAudio];
    if (text) audioManager.playOnlineAudio(text);
    state.enterAudio = state.enterAudio === 'mean_en' ? 'sentence' : 'mean_en';
    return;
  }

  const letter = event.key.toLowerCase();
  const index = nextBlankIndex.value;
  if (index === undefined || !/^[a-z]$/.test(letter)) return;
  if (letter !== wordLetters.value[index].toLowerCase()) {
    firstMissed ??= index
    needsRetry.value = true;
    state.wordHadError = true;
    showTypingFeedback(index, letter, 'wrong', source);
    return;
  }

  clearTimeout(messageTimer);
  messageTimer = undefined;
  state.msg.text = '';
  needsRetry.value = false;
  filledBlanks.value++;
  showTypingFeedback(index, letter, spellingComplete.value ? 'complete' : 'correct', source);
  audioManager.playLetter(letter);
};

function getWordExplain(word: string) {
  const book = state.book
  const key = explanationKey(book, word)
  if (!word || state.explain[key] || state.explain[word] || state.explainStatus[key] === 'loading') return
  try {
    const cached = localStorage.getItem(key)
    if (cached) {
      state.explain[key] = JSON.parse(cached)
      return
    }
  } catch { /* Fetch again if the cached explanation cannot be read. */ }

  state.explainStatus[key] = 'loading'
  DictionaryService.getWordMean(word, book).then(({ data }) => {
    state.explain[key] = data
    delete state.explainStatus[key]
    try { localStorage.setItem(key, JSON.stringify(data)) } catch { /* The in-memory result is still available. */ }
  }).catch(() => {
    state.explainStatus[key] = 'error'
  })
}

watch([currentWord, localMeaning, localWordLoading, spellingComplete, () => state.book], ([word, meaning, loading, complete]) => {
  if (complete || (!meaning && !loading)) getWordExplain(word)
}, { immediate: true })

watch(() => state.reviewType, () => { state.reviewSentence = false })

function setPracticeMode(mode: PracticeMode) {
  state.reviewType = mode
  const query = { ...route.query }
  if (mode === '1') query.review = mode
  else delete query.review
  void router.replace({ query })
}

watch(() => route.query.list, (list) => {
  const listNo = Number(list)
  if (Number.isSafeInteger(listNo) && listNo > 0 && listNo !== state.listNo) {
    if (state.lists.length && !state.lists.some(item => item.list_no === listNo)) {
      replaceListLink(state.listNo)
      return
    }
    void loadCetList(state.book, listNo)
  }
})

watch(() => route.query.review, (mode) => { state.reviewType = mode === '1' ? '1' : '0' })

watch(()=>state.current, (val:number)=>{
  localStorage.setItem('current_index-' + state.book,'' + val);
  localStorage.setItem('max_index-' + state.book, '' + Math.max(val, +(localStorage.getItem('max_index-' + state.book) || 0)));
})

watch(currentWord, (word) => {
  if (word) void audioManager.preloadAllOnlineAudios([word])
}, { immediate: true })


onMounted(() => {
  if (route.query.assessment === '1') {
    document.querySelector('.typing-assessment')?.scrollIntoView?.({block:'center'})
  }
  audioManager.preloadAllLetters()
  window.addEventListener('keydown', handleKeyPress);
  const requestedIndex = Number(route.query.index);
  const startIndex = Number.isInteger(requestedIndex) && requestedIndex > 0 ? requestedIndex : 0;
  void openBook(initialBook, initialListNo, startIndex)

});


onUnmounted(() => {
  masteryDisposed = true;
  masteryRequest?.abort();
  window.removeEventListener('keydown', handleKeyPress);
  clearTimeout(messageTimer);
});

</script>

<template>
  <TopNav active="vocab" @level-change="onLevelChange" />
  <VocabTabs active="typing" />
  <main class="typing" data-typing-theme="porcelain" :class="{ 'motion-paused': !motionActive }">
    <TypingEffects ref="typingEffects" :enabled="motionActive" />
    <div class="typing-subbar">
      <div class="typing-title"><span>打字</span><span>{{ levelLabel }}</span><span>L{{ state.listNo }}</span></div>
      <div class="typing-stats">
        <span class="stat"><span class="label">进度</span> {{ state.current }} / {{ state.list.length || '—' }}</span>
      </div>
    </div>

    <StudyCompanion class="typing-companion" :book="state.book" />

    <div class="typing-controls">
      <span class="control-label">List</span>
      <select
        class="list-select"
        :value="state.listNo"
        :disabled="!state.lists.length"
        @change="setList(Number(($event.target as HTMLSelectElement).value))"
      >
        <option v-for="l in state.lists" :key="l.list_no" :value="l.list_no">
          L{{ l.list_no }}{{ l.due ? ' · 到期' : '' }}
        </option>
      </select>

      <span class="control-label">模式</span>
      <div class="mode-btns">
        <button
          type="button"
          class="mode-btn"
          :class="{ active: state.reviewType === '0' }"
          @click="setPracticeMode('0')"
        >陪练</button>
        <button
          type="button"
          class="mode-btn"
          :class="{ active: state.reviewType === '1' }"
          @click="setPracticeMode('1')"
        >复习</button>
      </div>

      <div class="controls-spacer" />

      <TypingFeedbackControls
        :effects-enabled="effectsEnabled"
        :reduced-motion="reducedMotion"
        :sound-enabled="soundEnabled"
        @toggle-motion="toggleTypingEffects"
        @toggle-sound="toggleTypingSound"
      />

      <a class="link disabled-link" aria-disabled="true">模糊搜索</a>
    </div>

    <Message v-show="state.msg.text" :text="state.msg.text" :type="state.msg.type" />

    <section class="card playground" :class="{ 'spelling-complete': spellingComplete, 'spelling-wrong': needsRetry }">
      <div class="practice-caption"><span>补全单词</span><span>{{ state.reviewType === '0' ? '陪练模式' : '复习模式' }}</span></div>
      <div class="practice-progress" role="progressbar" aria-label="当前词表完成进度" :aria-valuenow="state.current" :aria-valuemax="state.list.length || 1" aria-valuemin="0"><span :style="{ transform: `scaleX(${state.list.length ? Math.min(state.current / state.list.length, 1) : 0})` }"></span></div>
      <div v-if="currentWord" class="word-stage">
        <div v-if="feedback?.kind === 'complete' && motionActive" :key="feedback.id" class="stage-sweep" aria-hidden="true" />
        <div v-if="feedback?.kind === 'complete' && motionActive" :key="`ripple-${feedback.id}`" class="stage-ripple" aria-hidden="true" />
        <div class="word-prompt">
          <div ref="wordRowRef" class="word-row" role="group" tabindex="-1" :aria-label="visibleLetters.map(letter => letter ?? '空格').join(' ')">
            <span
              v-for="(letter, index) in visibleLetters"
              :key="motionActive && feedback?.index === index ? `${index}-${feedback.id}` : index"
              class="char"
              :class="{
                'blank-char': letter === null,
                'current-char': nextBlankIndex === index,
                'filled-char': letter !== null && blankPositions.includes(index),
                'hit-correct': motionActive && feedback?.index === index && feedback?.kind !== 'wrong',
                'hit-wrong': motionActive && feedback?.index === index && feedback?.kind === 'wrong'
              }"
              aria-hidden="true"
            >{{ letter ?? '_' }}<span v-if="letter !== null" class="char-reflection">{{ letter }}</span></span>
          </div>
          <button type="button" class="word-listen" aria-label="朗读单词" title="朗读单词（空格）" @click="playCurrentWord"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z" stroke-linejoin="round"/><path d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" stroke-linecap="round"/></svg></button>
        </div>
        <p v-if="currentMeaning" class="word-meaning" lang="zh-CN">{{ currentMeaning }}</p>
        <button v-else-if="currentExplainStatus === 'error'" type="button" class="btn ghost sm" @click="getWordExplain(currentWord)">中文释义加载失败，点此重试</button>
        <p v-else class="word-meaning meaning-unavailable">
          {{ localWordLoading || currentExplainStatus === 'loading' ? '正在加载中文释义…' : '暂无中文释义' }}
        </p>
        <p v-if="spellingCue" class="spelling-cue">{{ spellingCue }}</p>
        <div class="word-answer">
          <button
            type="button"
            class="btn ghost sm word-answer-toggle"
            :aria-expanded="answerVisible"
            aria-controls="typing-word-answer"
            @click="toggleWordAnswer"
          >{{ answerVisible ? '收起答案' : '查看答案' }}</button>
          <p v-show="answerVisible" id="typing-word-answer" class="word-answer-text" lang="en">
            {{ answerVisible ? currentWord : '' }}
          </p>
        </div>
      </div>
      <p v-else-if="!state.msg.text" class="explain-hint">{{ listLoading ? '正在加载词表…' : '这个词表没有待练习的单词' }}</p>
      <p v-if="currentWord" class="practice-hint">
        <span class="practice-status" role="status" :class="{ 'status-wrong': needsRetry, 'status-complete': spellingComplete }">
          <svg v-if="needsRetry || spellingComplete" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path :d="spellingComplete ? 'm3 8 3 3 7-7' : 'm4 4 8 8m0-8-8 8'" />
          </svg>
          {{ spellingComplete ? '已补全' : needsRetry ? '字母不对，再试一次' : '从左到右补全空格' }}
        </span>
        <span><kbd>Space</kbd> 发音</span><span><kbd>Enter</kbd> 下一词</span>
      </p>
      <div class="skill-row">
        <input
          ref="skillInputRef"
          v-model="currentSkill"
          type="text"
          class="skill-input"
          :placeholder="state.skillFocus ? '速记方法（限 60 字）' : '备注·速记方法'"
          maxlength="60"
          @focus="state.skillFocus = true"
          @blur="state.skillFocus = false"
          @keyup.enter="handleSkillEnter"
          @change="onSkillChange"
        />
      </div>
    </section>

    <section v-if="showWordDetails || currentWordEntry?.id || (spellingComplete && currentExplainStatus)" class="card explain-card">
      <div v-if="showWordDetails || (spellingComplete && currentExplainStatus)" class="explain-heading">详细释义</div>
      <template v-if="showWordDetails && currentExplain">
        <div v-if="currentExplain.mean_en" class="explain-row clickable" @click="handleClickSentence(currentExplain.mean_en)">
          <span class="explain-label">英文</span>
          <span class="explain-value muted"><TeachingExplanation
            category="词汇" phase="after" :material="currentWord" :show-method="false"
            :text="currentExplain.mean_en" :question="`怎样用英文解释 ${currentWord}？`"
          /></span>
        </div>
        <div v-if="currentExplain.word_etyma && showExamples" class="explain-row">
          <span class="explain-label">词根</span>
          <span class="explain-value">{{ currentExplain.word_etyma }}</span>
        </div>
        <div v-if="currentExplain.sentence && showExamples" class="explain-row clickable" @click="handleClickSentence(currentExplain.sentence)">
          <span class="explain-label">例句</span>
          <span class="explain-value">{{ currentExplain.sentence }}</span>
        </div>
        <div v-if="currentExplain.sentence_trans && showExamples" class="explain-row">
          <span class="explain-label">翻译</span>
          <span class="explain-value muted">{{ currentExplain.sentence_trans }}</span>
        </div>
      </template>
      <div v-else-if="spellingComplete && currentExplainStatus === 'loading'" class="explain-hint">正在加载详细释义…</div>
      <div v-else-if="spellingComplete && currentExplainStatus === 'error' && currentMeaning" class="explain-hint error">
        <button type="button" class="btn ghost sm" @click="getWordExplain(currentWord)">详细释义加载失败，点此重试</button>
      </div>
      <div v-if="currentWordEntry?.id" class="mark-actions">
        <button type="button" class="btn ghost sm" @click="markCurrentMastered" :disabled="state.markedCurrent">
          {{ state.markedCurrent ? '✓ 已标记' : '标记为已掌握' }}
        </button>
        <span class="mark-hint">下次练习跳过此词</span>
      </div>
    </section>

    <section class="card keyboard-card">
      <div class="key-rows">
        <div class="key-row">
          <button v-for="key in ['q','w','e','r','t','y','u','i','o','p']" :key="key" type="button" class="key" :data-typing-key="key" :class="{ 'key-hit': feedback?.key === key && feedback?.kind !== 'wrong', 'key-wrong': feedback?.key === key && feedback?.kind === 'wrong' }" @click="handleVirtualKey(key, $event)">{{ key.toUpperCase() }}</button>
        </div>
        <div class="key-row">
          <button v-for="key in ['a','s','d','f','g','h','j','k','l']" :key="key" type="button" class="key" :data-typing-key="key" :class="{ 'key-hit': feedback?.key === key && feedback?.kind !== 'wrong', 'key-wrong': feedback?.key === key && feedback?.kind === 'wrong' }" @click="handleVirtualKey(key, $event)">{{ key.toUpperCase() }}</button>
        </div>
        <div class="key-row">
          <button v-for="key in ['z','x','c','v','b','n','m']" :key="key" type="button" class="key" :data-typing-key="key" :class="{ 'key-hit': feedback?.key === key && feedback?.kind !== 'wrong', 'key-wrong': feedback?.key === key && feedback?.kind === 'wrong' }" @click="handleVirtualKey(key, $event)">{{ key.toUpperCase() }}</button>
        </div>
      </div>
      <div class="key-actions">
        <button type="button" class="key-action" @click="handleVirtualKey('ArrowLeft', $event)">上一个</button>
        <button type="button" class="key-action wide" @click="handleVirtualKey(' ', $event)">空格</button>
        <button type="button" class="key-action" @click="handleVirtualKey('ArrowRight', $event)">下一个</button>
      </div>
    </section>
    <div class="typing-assessment" data-practice-control><VocabQuickAssessment :book="state.book" @updated="refreshLearningData" /></div>
    <VocabularyMastery class="typing-mastery" :stats="masteryStats" :loading="masteryLoading" :error="masteryError" :motion="motionActive" @retry="refreshMastery" />
  </main>
</template>
<style lang="scss" scoped>
/* Porcelain practice: retain the spelling states and keep feedback local to input. */
.typing {
  --typing-hit: var(--cet-brand, #3977d5);
  --typing-silver: #91b6e4;
  --typing-gold: #ddb054;
  --typing-error: var(--cet-verdict-bad-fg, #b73553);
  --typing-hit-tint: var(--cet-brand-tint, #edf4ff);
  --typing-error-tint: var(--cet-verdict-bad-bg, #fff0f3);
  --typing-light: var(--cet-card-bg, #fff);
  --typing-shadow: rgb(70 104 153 / 12%);
  --typing-halo: rgb(112 173 249 / 16%);
  min-height: calc(100vh - var(--cet-nav-h, 52px));
  background: var(--cet-body-bg);
  color: var(--cet-text);
  padding: 16px 24px 40px;
  font-family: var(--cet-font);
}

.typing-subbar {
  max-width: 900px;
  margin: 0 auto 16px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.typing-title {
  color: var(--cet-brand);
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.typing-stats { display: flex; gap: 18px; }
.stat { font-size: 12px; color: var(--cet-text); }
.stat .label { color: var(--cet-muted); margin-right: 4px; }

.typing-controls {
  max-width: 900px;
  margin: 0 auto 16px;
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.control-label {
  font-size: 12px;
  color: var(--cet-muted);
  letter-spacing: 0.02em;
}
.list-select {
  padding: 5px 8px;
  border-radius: 6px;
  border: 1px solid var(--cet-line);
  background: var(--cet-surface);
  color: var(--cet-text);
  font-size: 12.5px;
  font-family: inherit;
  cursor: pointer;
}
.list-select:disabled { opacity: 0.6; cursor: not-allowed; }

.mode-btns {
  display: inline-flex;
  background: var(--cet-surface);
  border: 1px solid var(--cet-line);
  border-radius: 8px;
  overflow: hidden;
}
.mode-btn {
  background: transparent;
  color: var(--cet-muted);
  border: none;
  padding: 6px 14px;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  font-family: inherit;
  border-right: 1px solid var(--cet-line);
  transition: background 0.12s, color 0.12s;
}
.mode-btn:last-child { border-right: none; }
.mode-btn:hover:not(.active) {
  background: var(--cet-surface-2);
  color: var(--cet-text);
}
.mode-btn.active {
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
}

.controls-spacer { flex: 1 1 auto; }

.link {
  color: var(--cet-muted);
  text-decoration: none;
  font-size: 12.5px;
}
.link.disabled-link { opacity: 0.5; cursor: not-allowed; }

.btn {
  padding: 6px 14px;
  border-radius: 7px;
  border: 1px solid transparent;
  cursor: pointer;
  font-size: 13px;
  font-weight: 500;
  font-family: inherit;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.btn:disabled { opacity: 0.5; cursor: not-allowed; }
.btn.ghost {
  background: transparent;
  color: var(--cet-muted);
  border-color: var(--cet-line);
}
.btn.ghost:hover:not(:disabled) {
  border-color: var(--cet-brand);
  color: var(--cet-brand);
}
.btn.ghost.sm { padding: 4px 10px; font-size: 12px; }

.card {
  max-width: 900px;
  margin: 0 auto 16px;
  background: var(--cet-card-bg);
  border: 1px solid var(--cet-card-border);
  border-radius: 12px;
  padding: 24px;
  box-shadow: var(--cet-shadow);
}
:root[data-theme="dark"] .card { box-shadow: var(--cet-shadow); }

.playground {
  padding: 32px 24px 20px;
}
.word-row {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 160px;
  letter-spacing: 10px;
  font-weight: 700;
  flex-wrap: wrap;
}
.char {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  font-size: 80px;
  line-height: 1;
  color: var(--cet-play-fg, var(--cet-ink));
  transition: color 0.1s;
}
.skill-row { margin-top: 16px; }
.skill-input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--cet-input-border);
  background: var(--cet-input-bg);
  color: var(--cet-input-text);
  border-radius: 7px;
  padding: 8px 12px;
  font: 13px var(--cet-font);
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;
}
.skill-input:focus {
  border-color: var(--cet-brand);
  box-shadow: 0 0 0 2px var(--cet-brand-tint);
}
.skill-input::placeholder { color: var(--cet-muted); }

.explain-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.explain-row {
  display: flex;
  align-items: baseline;
  gap: 12px;
  font-size: 15px;
  line-height: 1.6;
}
.explain-row.clickable { cursor: pointer; }
.explain-label {
  flex: 0 0 auto;
  min-width: 40px;
  color: var(--cet-muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.03em;
}
.explain-value {
  flex: 1;
  color: var(--cet-text);
  overflow-wrap: anywhere;
}
.explain-value.primary { color: var(--cet-brand-deep); font-weight: 600; }
.explain-value.muted { color: var(--cet-muted); }
.ellipsis_word {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mark-actions {
  margin-top: 6px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding-top: 12px;
  border-top: 1px dashed var(--cet-line);
}
.spelling-cue { margin: 0; max-width: 100%; text-align: center; overflow-wrap: anywhere; color: var(--cet-brand-deep); font-size: 14px; line-height: 1.55; }
.mark-hint { color: var(--cet-muted); font-size: 11px; }
.explain-hint {
  text-align: center;
  padding: 24px 0;
  color: var(--cet-muted);
  font-size: 13px;
}
.explain-hint.error { color: var(--cet-verdict-bad-fg); }
.explain-hint.clickable { cursor: pointer; }

.keyboard-card { display: none; }
.key-rows { display: flex; flex-direction: column; gap: 8px; }
.key-row {
  display: flex;
  gap: 6px;
  justify-content: center;
}
.key {
  flex: 1;
  min-width: 0;
  padding: 10px 0;
  border-radius: 8px;
  border: 1px solid var(--cet-line);
  background: var(--cet-surface);
  color: var(--cet-text);
  font: 600 14px var(--cet-font);
  cursor: pointer;
}
.key:active { background: var(--cet-surface-2); color: var(--cet-muted); }
.key-actions {
  display: flex;
  gap: 6px;
  margin-top: 10px;
}
.key-action {
  flex: 1;
  padding: 8px 0;
  border-radius: 8px;
  border: 1px solid var(--cet-line);
  background: var(--cet-surface-2);
  color: var(--cet-muted);
  font: 500 13px var(--cet-font);
  cursor: pointer;
}
.key-action:active { color: var(--cet-brand); }
.key-action.wide { flex: 2; }

@media screen and (max-width: 700px) {
  .typing { padding: 12px 12px 24px; }
  .char { font-size: 60px; min-width: 20px; }
  .word-row { min-height: 110px; letter-spacing: 4px; }
  .playground { padding: 20px 14px 16px; }
  .keyboard-card { display: block; }
}

.typing[data-typing-theme='porcelain'] {
  position: relative;
  isolation: isolate;
  font-size: 16px;
}
.typing-title { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.typing-title span + span { border-left: 1px solid var(--cet-line); padding-left: 12px; }
.practice-hint > span { display: inline-flex; align-items: center; gap: 8px; }
.practice-hint > span + span { border-left: 1px solid var(--cet-line); padding-left: 12px; }
.practice-status svg { flex: 0 0 16px; width: 16px; height: 16px; }
.practice-status.status-wrong { color: var(--typing-error); font-weight: 600; }
.practice-status.status-complete { color: var(--typing-hit); font-weight: 600; }
.btn { white-space: nowrap; }

.typing :is(button, select, input, a):focus-visible {
  outline: 2px solid var(--typing-hit);
  outline-offset: 4px;
}

#app .typing[data-typing-theme] {
  .playground {
    position: relative;
    isolation: isolate;
    overflow: clip;
    box-shadow: 0 5px 0 -2px var(--cet-surface-2), 0 6px 0 -2px var(--cet-line), 0 18px 34px -22px var(--typing-shadow);
  }
  .playground::before {
    content: '';
    position: absolute;
    inset: 7px 7px auto;
    height: 1px;
    background: var(--typing-light);
    pointer-events: none;
  }
  .practice-progress span {
    width: 100%;
    transform-origin: left center;
    background: var(--typing-hit);
    transition: transform 600ms cubic-bezier(.16, 1, .3, 1);
  }
  .word-stage { position: relative; perspective: 800px; }
  .word-row { position: relative; z-index: 1; }
  .char { isolation: isolate; }
  .char::before {
    content: '';
    position: absolute;
    inset: -3px -2px 0;
    z-index: -1;
    border-radius: 6px;
    opacity: 0;
    pointer-events: none;
  }
  .char:is(.blank-char, .filled-char) { min-width: .65em; padding-inline: .05em; }
  .char.blank-char { color: var(--cet-muted); }
  .char.filled-char { color: var(--typing-hit); }
  .char.blank-char.current-char { color: var(--typing-hit); }
  .char.blank-char.current-char::before { background: var(--typing-hit-tint); opacity: .72; }
  .char.current-char::after { content: none; }
  .char.hit-correct { animation: letter-strike 260ms cubic-bezier(.23, 1, .32, 1); }
  .char.hit-correct::before {
    background: var(--typing-hit-tint);
    box-shadow: 0 0 20px var(--typing-halo);
    opacity: .92;
  }
  .char.hit-wrong { animation: letter-reject 270ms cubic-bezier(.27, .7, .42, 1) both; }
  .spelling-wrong .char.current-char { color: var(--typing-error); }
  .spelling-wrong .char.current-char::before { background: var(--typing-error-tint); opacity: 1; }
  .spelling-wrong .char.current-char::after {
    content: '';
    position: absolute;
    inset: auto 2px 0;
    height: 3px;
    background: var(--typing-error);
  }
  .spelling-complete .practice-caption { color: var(--typing-hit); }
  .key { box-shadow: 0 3px 0 var(--cet-line); transition: transform 140ms ease; min-height: 44px; }
  .key:hover { background: var(--cet-surface-2); }
  .key:active, .key.key-hit { transform: translateY(2px); }
  .key.key-hit { background: var(--typing-hit-tint); color: var(--typing-hit); border-color: var(--typing-hit); }
  .key.key-wrong { background: var(--typing-error-tint); color: var(--typing-error); border-color: var(--typing-error); }
  :is(.stat, .control-label, .list-select, .mode-btn, .link, .btn, .skill-input, .explain-label, .explain-hint, .mark-hint, .key, .key-action, .practice-hint, .practice-caption, .practice-caption span, .explain-heading, .explain-heading span, kbd) {
    font-size: 16px;
    letter-spacing: normal;
  }
  .explain-value { font-size: 16px; }
  :is(.list-select, .mode-btn, .key-action) { min-height: 44px; }
  .mark-actions { flex-wrap: wrap; }
}

.stage-sweep {
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  border-radius: inherit;
  pointer-events: none;
  animation: spelling-glow 700ms ease-out both;
  background: radial-gradient(ellipse at 50% 33%, rgb(248 202 114 / 36%), rgb(123 162 249 / 18%) 45%, transparent 73%);
}
.stage-sweep::before {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(108deg, transparent 26%, rgb(122 195 240 / 25%) 43%, rgb(255 241 195 / 85%) 50%, rgb(195 173 254 / 18%) 59%, transparent 69%);
  animation: spelling-sweep 630ms cubic-bezier(.19, .7, .3, 1) both;
}
.stage-ripple {
  position: absolute;
  top: 38%;
  left: 50%;
  width: min(78%, 620px);
  height: 114px;
  z-index: 0;
  pointer-events: none;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, var(--typing-gold) 68%, transparent);
  box-shadow: 0 0 26px rgb(244 187 81 / 28%), inset 0 0 22px var(--typing-halo);
  animation: spelling-ripple 710ms cubic-bezier(.2, .65, .3, 1) both;
}
@keyframes spelling-ripple {
  0% { transform: translate(-50%, -50%) scale(.32); opacity: 0; }
  20% { opacity: .88; }
  100% { transform: translate(-50%, -50%) scale(1.18); opacity: 0; }
}
.typing-companion { max-width: 900px; margin: 0 auto 24px; box-sizing: border-box; }
.typing-assessment, .typing-mastery { max-width: 900px; margin: 24px auto 0; box-sizing: border-box; }
@keyframes letter-strike {
  0% { transform: translateY(2px) scale(.82); }
  38% { transform: translateY(-6px) scale(1.15); }
  100% { transform: translateY(0) scale(1); }
}
@keyframes letter-reject {
  0%, 100% { transform: translateX(0); }
  19% { transform: translateX(-6px); }
  39% { transform: translateX(5px); }
  61% { transform: translateX(-3px); }
  79% { transform: translateX(2px); }
}
@keyframes spelling-glow {
  0% { opacity: 0; }
  19% { opacity: .86; }
  100% { opacity: 0; }
}
@keyframes spelling-sweep {
  0% { transform: translateX(-72%); opacity: 0; }
  27% { opacity: .65; }
  100% { transform: translateX(72%); opacity: 0; }
}
#app .typing[data-typing-theme].motion-paused {
  .char, .key, .word-listen, .practice-progress span { animation: none; transition: none; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  .stage-sweep, .stage-ripple { display: none; }
  #app .typing :is(.char, .key, .word-listen, .practice-progress span) { animation: none; transition: none; }
}
@media (max-width: 700px) {
  .typing-controls { gap: 8px; }
  #app .typing[data-typing-theme] .key-row { gap: 4px; }
  #app .typing[data-typing-theme] .practice-caption { flex-wrap: wrap; }
}

#app .typing[data-typing-theme='porcelain'] {
  padding-top: 28px;
  .typing-subbar { margin-bottom: 20px; }
  .typing-title { color: var(--cet-ink); font-weight: 500; }
  .typing-title span:first-child { font-size: 24px; }
  .typing-title span + span { border: 0; padding: 0; color: var(--cet-muted); font-size: 16px; }
  .stat { font-variant-numeric: tabular-nums; color: var(--cet-ink); }
  .typing-controls { background: transparent; border: 0; box-shadow: none; padding: 0; gap: 12px; margin-bottom: 24px; }
  .mode-btns { border-radius: 12px; padding: 3px; background: var(--cet-surface-2); border-color: var(--cet-card-border); }
  .mode-btn { border: 0; border-radius: 9px; padding: 8px 16px; min-height: 40px; }
  .mode-btn.active { background: var(--cet-card-bg); color: var(--typing-hit); box-shadow: 0 2px 5px var(--typing-shadow); }
  .list-select { border-radius: 12px; background: var(--cet-card-bg); border-color: var(--cet-card-border); }
  .card { border-radius: 24px; }
  .playground {
    padding: 24px 32px 28px;
    background: linear-gradient(158deg, var(--typing-light) 38%, var(--cet-body-bg) 100%);
    border: 1px solid var(--cet-card-border);
    box-shadow: inset 0 1px 0 var(--typing-light), 0 20px 50px -28px var(--typing-shadow), 0 2px 5px var(--typing-shadow);
  }
  .practice-caption { font-size: 16px; }
  .practice-caption span:first-child { font-size: 16px; font-weight: 500; color: var(--typing-hit); }
  .practice-progress { height: 2px; background: var(--cet-surface-2); margin-top: 20px; }
  .practice-progress span { background: var(--typing-hit); transition: transform 220ms cubic-bezier(.23, 1, .32, 1); }
  .word-stage {
    isolation: isolate;
    flex-direction: column;
    min-height: 240px;
    margin: 24px 0;
    padding: 16px;
    gap: 12px;
    border-radius: 20px;
    background: radial-gradient(ellipse at 50% 110%, var(--typing-halo), transparent 66%);
    border: 1px solid color-mix(in srgb, var(--cet-card-border) 65%, transparent);
    box-shadow: inset 0 2px 10px var(--typing-light), 0 12px 24px -20px var(--typing-halo);
  }
  .word-stage::after {
    content: '';
    position: absolute;
    inset: auto 12% 12px;
    height: 1px;
    background: linear-gradient(90deg, transparent, var(--typing-silver), transparent);
    opacity: .45;
    pointer-events: none;
  }
  .word-prompt {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: clamp(8px, 2vw, 24px);
    max-width: 100%;
  }
  .word-meaning {
    z-index: 1;
    width: 100%;
    margin: 0;
    color: var(--cet-ink);
    text-align: center;
    font-size: 18px;
    line-height: 1.6;
    overflow-wrap: anywhere;
  }
  .word-meaning.meaning-unavailable { color: var(--cet-muted); font-size: 14px; }
  .word-answer { z-index: 1; max-width: 100%; text-align: center; }
  .word-answer-text {
    margin: 8px 0 0;
    color: var(--cet-ink);
    font: 600 18px / 1.5 var(--cet-mono);
    overflow-wrap: anywhere;
  }
  .word-row { letter-spacing: .015em; padding-bottom: 20px; }
  .char { font-family: var(--cet-serif); font-size: clamp(44px, 6.5vw, 88px); font-weight: 400; line-height: 1.05; padding-bottom: 10px; }
  .char-reflection {
    position: absolute;
    inset: 100% 0 auto;
    transform: scaleY(-1);
    transform-origin: center;
    opacity: .09;
    mask-image: linear-gradient(transparent 48%, var(--typing-light));
    pointer-events: none;
    user-select: none;
  }
  .word-listen { width: 48px; height: 48px; color: var(--typing-hit); border-color: var(--cet-card-border); background: var(--typing-light); box-shadow: 0 4px 12px var(--typing-shadow); }
  .practice-hint { gap: 12px; margin-block: 20px 0; }
  kbd { background: var(--typing-light); border-color: var(--cet-card-border); border-radius: 6px; box-shadow: 0 1px 2px var(--typing-shadow); }
  .skill-row { margin-top: 24px; }
  .skill-input { padding: 14px 16px; border-radius: 12px; background: var(--typing-light); border-color: var(--cet-card-border); box-shadow: inset 0 2px 5px var(--typing-shadow); }
  .skill-input:focus { border-color: var(--typing-hit); box-shadow: 0 0 0 4px var(--typing-hit-tint); }
  .explain-card { padding: 24px 32px; background: var(--cet-card-bg); border-color: var(--cet-card-border); box-shadow: 0 6px 24px -16px var(--typing-shadow); }
  .explain-heading { padding-bottom: 16px; font-weight: 500; border-color: var(--cet-card-border); }
  .explain-row { gap: 20px; line-height: 1.8; }
  .explain-value.primary { font-size: 19px; color: var(--cet-ink); font-weight: 500; }
  .explain-label { font-weight: 400; }
  .btn.ghost { min-height: 44px; border-radius: 10px; color: var(--typing-hit); background: var(--typing-hit-tint); border-color: var(--cet-card-border); }
  .keyboard-card { background: var(--cet-card-bg); border-color: var(--cet-card-border); padding: 20px 16px; }
  .key { background: linear-gradient(var(--typing-light), var(--cet-body-bg)); border-color: var(--cet-card-border); border-radius: 8px; box-shadow: 0 3px 0 var(--cet-surface-2), 0 4px 6px var(--typing-shadow); }
  .key-action { border-radius: 9px; border-color: var(--cet-card-border); background: var(--cet-surface-2); }
  .spelling-complete .word-stage { border-color: color-mix(in srgb, var(--typing-gold) 72%, var(--cet-card-border)); }
  .spelling-wrong .word-stage { border-color: var(--typing-error); }
}
@media (hover: hover) and (pointer: fine) {
  #app .typing[data-typing-theme='porcelain']:not(.motion-paused) .word-listen:hover:not(:disabled) { transform: translateY(-1px); }
}
@media (max-width: 700px) {
  #app .typing[data-typing-theme='porcelain'] {
    padding: 20px 12px 32px;
    .playground, .explain-card { padding: 20px 16px; border-radius: 20px; }
    .word-stage { min-height: 190px; padding: 12px 8px; gap: 12px; margin-block: 20px; }
    .word-meaning { font-size: 16px; }
    .char { font-size: clamp(34px, 8vw, 60px); }
    .word-listen { width: 44px; height: 44px; }
    .practice-hint { justify-content: flex-start; gap: 12px; }
    .practice-hint > span + span { border-left: 0; padding-left: 0; }
    .explain-row { gap: 12px; }
  }
}
@media (prefers-reduced-motion: reduce) {
  #app .typing[data-typing-theme='porcelain'] .word-listen { transform: none; transition: none; }
}
</style>
