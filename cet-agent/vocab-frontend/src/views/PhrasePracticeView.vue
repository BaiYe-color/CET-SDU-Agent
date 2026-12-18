<script setup lang="ts">
import { trackLearning } from '@/utils/learningTrail'
import { activityKey } from '@/utils/trainingTarget'
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import TopNav from '@/components/TopNav.vue'
import VocabTabs from '@/components/VocabTabs.vue'
import TypingEffects from '@/components/TypingEffects.vue'
import TypingFeedbackControls from '@/components/TypingFeedbackControls.vue'
import { useTypingFeedback } from '@/composables/useTypingFeedback'
import { bookFromLevel, currentBook } from '@/composables/vocabSession'
import { phraseCategories, runPhraseExercise, type PhraseAction, type PhrasePracticeState, type PhraseScope } from '@/api/phrasePractice'
import audioManager from '@/utils/audio'
import type { TypingFeedbackKind } from '@/utils/typingSound'

const book = ref(currentBook())
const practice = ref<PhrasePracticeState | null>(null)
const activePractice = computed(() => practice.value?.book === book.value ? practice.value : null)
const category = computed(() => activePractice.value?.scope ?? 'all')
const busy = ref(false)
const error = ref('')
const question = computed(() => activePractice.value?.question)
const wordCount = computed(() => question.value?.word_count ?? 0)
const answers = ref<string[]>([])
const activeIndex = ref(0)
const keyboardFocused = ref(false)
const marks = ref<(boolean | null)[]>([])
const result = ref<'correct' | 'wrong' | null>(null)
const answerVisible = ref(false)
const speechError = ref(false)
const answerRow = ref<HTMLElement | null>(null)
const keyboardInput = ref<HTMLInputElement | null>(null)
const nextButton = ref<HTMLButtonElement | null>(null)
let speechRequest = 0
const requestController = new AbortController()
const {
  typingEffects, feedback, motionActive, effectsEnabled, reducedMotion, soundEnabled,
  toggleTypingEffects, toggleTypingSound, showFeedback, clearTypingFeedback,
} = useTypingFeedback<{ kind: TypingFeedbackKind }>()

const splitPhrase = (text: string) => text.trim().split(/\s+/).filter(Boolean)
const readyToCheck = computed(() => !busy.value && answers.value.length > 0 && answers.value.every(word =>
  splitPhrase(word).length === 1 && /[a-z]/i.test(word.normalize('NFKC')),
))
const longestWordLength = computed(() => Math.max(1, ...answers.value.map(word => word.length)))
const nextReviewTime = computed(() => activePractice.value?.next_due_at
  ? new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(activePractice.value.next_due_at * 1000)
  : '')
const reasonLabels = { new: '新题', retry: '再练', due: '到期复习' } as const

function wordSlot(index: number) {
  return answerRow.value?.querySelectorAll<HTMLButtonElement>('.phrase-word')[index]
}

function syncKeyboardInput() {
  const input = keyboardInput.value
  const value = answers.value[activeIndex.value] ?? ''
  if (input && input.value !== value) input.value = value
}

function focusWord(index: number, select = false) {
  if (index < 0 || index >= wordCount.value || result.value === 'correct') return
  activeIndex.value = index
  const input = keyboardInput.value
  if (!input) return
  const value = answers.value[index]
  input.value = value
  input.focus({ preventScroll: true })
  if (select) input.select()
  else input.setSelectionRange(value.length, value.length)
}

let practiceId = activityKey()
function showPractice(next: PhrasePracticeState) {
  practiceId = activityKey()
  speechRequest++
  audioManager.stopOnlineAudio()
  practice.value = next
  answers.value = Array.from({ length: wordCount.value }, (_, index) => next.question?.answers[index] ?? '')
  activeIndex.value = 0
  marks.value = next.question?.matches ?? []
  result.value = next.question?.complete ? 'correct' : next.question?.checked ? 'wrong' : null
  answerVisible.value = false
  speechError.value = false
  clearTypingFeedback()
  syncKeyboardInput()
}

async function exercise(action: PhraseAction, scope?: PhraseScope, words?: string[]) {
  if (busy.value || requestController.signal.aborted) return
  const requestedBook = book.value
  busy.value = true
  error.value = ''
  try {
    const next = await runPhraseExercise(action, requestedBook, activePractice.value, requestController.signal, scope, words)
    if (next.book === book.value) return next
  } catch (cause) {
    if (requestedBook === book.value && !requestController.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : '连接短语练习服务失败，请重试。'
    }
  } finally {
    busy.value = false
    if (requestedBook !== book.value) void openPractice()
  }
}

async function openPractice(scope?: PhraseScope) {
  const next = await exercise('start', scope)
  if (next) showPractice(next)
}

function changeLevel(level: 'CET-4' | 'CET-6') {
  const nextBook = bookFromLevel(level)
  if (nextBook === book.value) return
  book.value = nextBook
  speechRequest++
  audioManager.stopOnlineAudio()
  error.value = ''
  void openPractice()
}

function changeCategory(event: Event) {
  const element = event.target as HTMLSelectElement
  const scope = element.value as PhraseScope
  element.value = category.value
  void openPractice(scope)
}

async function moveQuestion(direction: -1 | 1) {
  const next = await exercise(direction < 0 ? 'previous' : 'next')
  if (!next) return
  showPractice(next)
  await nextTick()
  focusWord(0)
}

async function toggleAnswer() {
  if (answerVisible.value) {
    answerVisible.value = false
    return
  }
  if (!question.value?.reference) {
    const next = await exercise('reveal')
    if (!next) return
    if (next.question && !next.question.complete) trackLearning('phrases','hint',next.book,{
      material_id:next.question.id,activity_id:practiceId,skill:'collocation',assisted:true,
    })
    practice.value = next
  }
  answerVisible.value = true
}

function updateAnswer(index: number, value: string) {
  answers.value[index] = value
  marks.value[index] = null
  if (!marks.value.includes(false)) result.value = null
}

function fillWords(index: number, words: string[]) {
  const selected = words.slice(0, wordCount.value - index).map(word => word.slice(0, 40))
  selected.forEach((word, offset) => updateAnswer(index + offset, word))
  focusWord(Math.min(index + selected.length, wordCount.value - 1))
}

function pasteWords(event: ClipboardEvent) {
  const words = splitPhrase(event.clipboardData?.getData('text') ?? '')
  if (words.length < 2 || result.value === 'correct') return
  event.preventDefault()
  fillWords(activeIndex.value, words)
}

function onWordInput(event: Event) {
  if ((event as InputEvent).isComposing || result.value === 'correct' || busy.value) return
  const input = event.target as HTMLInputElement
  const index = activeIndex.value
  const words = splitPhrase(input.value)
  if (words.length > 1) {
    fillWords(index, words)
    return
  }
  const value = (words[0] ?? '').slice(0, 40)
  const moveNext = Boolean(value) && /\s$/.test(input.value) && index < wordCount.value - 1
  updateAnswer(index, value)
  if (moveNext) focusWord(index + 1)
  else syncKeyboardInput()
}

function handleInputKey(event: KeyboardEvent) {
  if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return
  const index = activeIndex.value
  if (event.key === ' ') {
    event.preventDefault()
    if (answers.value[index]) focusWord(index + 1)
  } else if (event.key === 'Backspace' && !answers.value[index] && index > 0) {
    event.preventDefault()
    focusWord(index - 1)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    if (!event.repeat) void checkAnswer()
  }
}

function startTyping(event: KeyboardEvent) {
  if (
    event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
    document.hidden || busy.value || result.value === 'correct' || !question.value || !/^[a-z]$/i.test(event.key)
  ) return
  const target = event.target
  if (target instanceof Element && target.closest('input, textarea, select, button, a, [contenteditable], [role="textbox"]')) return
  event.preventDefault()
  const index = activeIndex.value
  updateAnswer(index, `${answers.value[index]}${event.key}`.slice(0, 40))
  focusWord(index)
}

async function checkAnswer() {
  if (result.value === 'correct') {
    await moveQuestion(1)
    return
  }
  if (!question.value || !readyToCheck.value) return
  // Editing a wrong slot clears the visual result, but this remains a retry.
  const retried = question.value.checked
  const next = await exercise('check', undefined, [...answers.value])
  if (!next?.question) return
  practice.value = next
  const verdict = next.question
  if (verdict.complete || !retried) trackLearning('phrases',verdict.complete?'complete':'step',next.book,{
    material_id:verdict.id,activity_id:practiceId,mode:verdict.category,skill:'collocation',
    step:retried?'retry':'recall',correct:verdict.complete,assisted:verdict.assisted||retried,
  })
  marks.value = verdict.matches
  result.value = verdict.complete ? 'correct' : 'wrong'
  const index = verdict.matches.indexOf(false)
  showFeedback(
    { kind: verdict.complete ? 'complete' : 'wrong' },
    verdict.complete ? [] : [wordSlot(index)],
    answerRow.value,
  )
  await nextTick()
  if (verdict.complete) nextButton.value?.focus({ preventScroll: true })
  else focusWord(index, true)
}

async function speakPhrase() {
  const text = question.value?.reference
  if (!text) return
  const request = ++speechRequest
  speechError.value = false
  try {
    const utterance = await audioManager.playOnlineAudio(text)
    utterance.addEventListener('error', event => {
      if (request === speechRequest && event.error !== 'canceled' && event.error !== 'interrupted') speechError.value = true
    }, { once: true })
  } catch {
    if (request === speechRequest) speechError.value = true
  }
}

onMounted(() => {
  window.addEventListener('keydown', startTyping)
  void openPractice()
})
onUnmounted(() => {
  requestController.abort()
  window.removeEventListener('keydown', startTyping)
  speechRequest++
  audioManager.stopOnlineAudio()
})
</script>

<template>
  <TopNav active="vocab" @level-change="changeLevel" />
  <VocabTabs active="phrases" />
  <main class="phrase-practice">
    <header class="phrase-header">
      <h1>短语句式</h1>
      <TypingFeedbackControls
        :effects-enabled="effectsEnabled"
        :reduced-motion="reducedMotion"
        :sound-enabled="soundEnabled"
        @toggle-motion="toggleTypingEffects"
        @toggle-sound="toggleTypingSound"
      />
    </header>

    <section
      class="phrase-card"
      :class="{ 'phrase-complete': result === 'correct', 'phrase-reject': motionActive && feedback?.kind === 'wrong' }"
      aria-label="短语练习"
    >
      <TypingEffects ref="typingEffects" :enabled="motionActive" />
      <div v-if="motionActive && feedback?.kind === 'complete'" :key="feedback.id" class="phrase-glow" aria-hidden="true" />

      <div class="phrase-toolbar">
        <label class="phrase-filter">
          <span>类别</span>
          <select :value="category" :disabled="busy" @change="changeCategory">
            <option value="all">全部</option>
            <option v-for="(label, value) in phraseCategories" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
      </div>
      <p v-if="activePractice" class="phrase-progress">
        新题 {{ activePractice.new_count }} · 待复练 {{ activePractice.retry_count }} · 到期 {{ activePractice.due_count }} · 已巩固 {{ activePractice.stable_count }}
      </p>
      <div v-if="error" class="phrase-error" role="alert">
        <span>{{ error }}</span>
        <button type="button" class="phrase-btn secondary" :disabled="busy" @click="openPractice()">重新加载</button>
      </div>

      <div v-if="!question" class="phrase-empty">
        <p v-if="busy" role="status">正在安排练习…</p>
        <template v-else-if="activePractice">
          <h2>本类别暂时没有待练的题</h2>
          <p v-if="nextReviewTime">下一次复习 {{ nextReviewTime }}。</p>
          <button v-if="category !== 'all'" class="phrase-btn primary" type="button" @click="openPractice('all')">练全部类别</button>
          <button v-if="activePractice.can_go_back" class="phrase-btn secondary" type="button" @click="moveQuestion(-1)">上一题</button>
        </template>
      </div>

      <template v-else>
      <div class="phrase-question">
        <p class="phrase-category">{{ phraseCategories[question.category] }} · {{ reasonLabels[question.reason] }}</p>
        <h2 id="phrase-prompt">{{ question.chinese }}</h2>
        <p v-if="question.context" class="phrase-context">{{ question.context }}</p>
      </div>

      <form class="phrase-form" lang="zh-CN" @submit.prevent="checkAnswer">
        <div
          ref="answerRow"
          class="phrase-answers"
          :style="{ '--longest-word': longestWordLength }"
          role="group"
          aria-label="英文拼写"
        >
          <button
            v-for="(word, index) in answers"
            :key="index"
            type="button"
            class="phrase-word"
            :class="{
              'word-active': activeIndex === index && result !== 'correct',
              'word-editing': keyboardFocused && activeIndex === index,
              'word-correct': marks[index] === true,
              'word-wrong': marks[index] === false,
            }"
            :aria-label="`第 ${index + 1} 个单词，${word || '空白'}${marks[index] === false ? '，拼写有误' : ''}`"
            :disabled="result === 'correct' || busy"
            @click="focusWord(index)"
          >
            <span class="phrase-word-lettering" lang="en" aria-hidden="true">{{ word }}</span>
          </button>
          <input
            ref="keyboardInput"
            class="phrase-keyboard-input"
            :aria-label="`拼写第 ${activeIndex + 1} 个单词`"
            :aria-invalid="marks[activeIndex] === false ? true : undefined"
            :readonly="result === 'correct' || busy"
            type="text"
            lang="en"
            inputmode="text"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            maxlength="40"
            tabindex="-1"
            enterkeyhint="done"
            @focus="keyboardFocused = true"
            @blur="keyboardFocused = false"
            @input="onWordInput"
            @compositionend="onWordInput"
            @keydown="handleInputKey"
            @paste="pasteWords"
          />
        </div>
        <p class="phrase-status" :class="{ 'status-wrong': result === 'wrong', 'status-correct': result === 'correct' }" role="status">
          {{ result === 'correct' ? (question.assisted ? '拼写正确，稍后再独立练一次。' : '拼写正确，已安排下次复习。') : result === 'wrong' ? '再检查标红的单词，或查看参考答案。' : '' }}
        </p>

        <div class="phrase-actions">
          <button v-if="result !== 'correct'" class="phrase-btn primary" type="submit" :disabled="!readyToCheck">检查拼写</button>
          <button
            class="phrase-btn secondary"
            type="button"
            :aria-expanded="answerVisible"
            aria-controls="phrase-reference"
            :disabled="busy"
            @click="toggleAnswer"
          >{{ answerVisible ? '收起答案' : '查看答案' }}</button>
          <button class="phrase-btn secondary" type="button" :disabled="!activePractice?.can_go_back || busy" @click="moveQuestion(-1)">上一题</button>
          <button ref="nextButton" class="phrase-btn" :class="result === 'correct' ? 'primary' : 'secondary'" type="button" :disabled="busy" @click="moveQuestion(1)">
            下一题
          </button>
        </div>
      </form>

      <div v-show="answerVisible" id="phrase-reference" class="phrase-reference">
        <span>参考答案</span>
        <div class="phrase-reference-line">
          <strong lang="en">{{ answerVisible ? question.reference : '' }}</strong>
          <button class="phrase-btn secondary" type="button" @click="speakPhrase">朗读</button>
        </div>
        <span v-if="question.assisted" class="review-note" role="status">已加入复练，至少隔 3 道其他题再出。</span>
        <span v-if="speechError" role="status">当前浏览器无法朗读</span>
      </div>
      </template>
    </section>
  </main>
</template>

<style src="./vocabPractice.css"></style>

<style scoped>
.phrase-progress { margin: 12px 0 0; font-size: 14px; }
.phrase-error { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding-top: 10px; color: var(--phrase-error); }
.phrase-empty { padding: 28px 0; text-align: center; }
.phrase-empty .phrase-btn { margin-inline: 4px; }
.phrase-filter { display: inline-flex; align-items: center; gap: 10px; color: var(--cet-muted); }
.phrase-filter select {
  min-height: 44px;
  padding: 6px 10px;
  border: 1px solid var(--cet-input-border);
  border-radius: 9px;
  background: var(--cet-input-bg);
  color: var(--cet-input-text);
  font: inherit;
}
.phrase-question { padding: clamp(26px, 5vw, 46px) 0 23px; text-align: center; }
.phrase-category { margin: 0 0 9px; color: var(--cet-brand-deep); font-size: 14px; }
.phrase-question h2 {
  margin: 0;
  color: var(--cet-ink);
  font: 550 clamp(27px, 4.6vw, 44px) / 1.3 var(--cet-serif);
  text-wrap: balance;
}
.phrase-answers {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 14px clamp(14px, 2.8vw, 34px);
  padding: 14px 0 8px;
  --phrase-type-size: clamp(44px, 6.5vw, 88px);
}
.phrase-word {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: flex-end;
  justify-content: center;
  box-sizing: border-box;
  min-width: min(1.7em, 100%);
  max-width: 100%;
  min-height: 1.2em;
  padding: 0 .12em .09em;
  border: 0;
  border-bottom: 3px solid var(--cet-muted);
  border-radius: 0;
  background: transparent;
  color: var(--cet-play-fg, var(--cet-ink));
  font: 400 var(--phrase-type-size) / 1.05 var(--cet-serif);
  font-size: min(var(--phrase-type-size), calc(100cqw / (var(--longest-word) * .62 + .4)));
  letter-spacing: .015em;
  text-align: center;
  cursor: text;
}
.phrase-word:disabled { cursor: default; }
.phrase-word-lettering { display: block; min-width: 0; line-height: inherit; overflow-wrap: anywhere; }
.phrase-word:is(.word-active, .word-correct) { border-color: var(--cet-brand); color: var(--cet-brand-deep); }
.phrase-word.word-editing { box-shadow: 0 3px 0 -1px color-mix(in srgb, var(--cet-brand) 36%, transparent); }
.phrase-word.word-wrong { border-color: var(--phrase-error); color: var(--phrase-error); }
.phrase-keyboard-input {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 1px;
  height: 1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  opacity: 0;
  font-size: 16px;
  pointer-events: none;
}
.phrase-reject .phrase-word.word-wrong { animation: phrase-reject 230ms ease-out both; }
@keyframes phrase-reject {
  0%, 100% { transform: translateX(0); }
  24% { transform: translateX(-4px); }
  53% { transform: translateX(3px); }
  78% { transform: translateX(-1px); }
}
@media (max-width: 650px) {
  .phrase-answers { gap: 9px 15px; --phrase-type-size: clamp(34px, 8vw, 60px); }
}
@media (prefers-reduced-motion: reduce) {
  .phrase-reject .phrase-word.word-wrong { animation: none; }
}
</style>
