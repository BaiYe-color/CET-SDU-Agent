<script setup lang="ts">
import { trackLearning } from '@/utils/learningTrail'
import { activityKey } from '@/utils/trainingTarget'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import TopNav from '@/components/TopNav.vue'
import VocabTabs from '@/components/VocabTabs.vue'
import CustomClozeForm from '@/components/CustomClozeForm.vue'
import TypingEffects from '@/components/TypingEffects.vue'
import TypingFeedbackControls from '@/components/TypingFeedbackControls.vue'
import { useTypingFeedback } from '@/composables/useTypingFeedback'
import { bookFromLevel, currentBook } from '@/composables/vocabSession'
import { sentenceBank, type ClozeSentence } from '@/content/sentenceBank'
import { createPracticeReview, reviewGap } from '@/utils/practiceReview'
import { matchesKeyword, readCustomSentences, saveCustomSentences, sentenceKey } from '@/utils/sentenceCloze'
import audioManager from '@/utils/audio'

const book = ref(currentBook())
const customSentences = shallowRef(readCustomSentences(book.value))
const entries = computed(() => [...sentenceBank, ...customSentences.value].filter(entry => entry.book === book.value))
const knownKeys = computed(() => new Set(entries.value.map(sentenceKey)))

function openBook() {
  const publishedKeys = new Set(entries.value.map(entry => entry.publishedKey).filter(Boolean))
  return createPracticeReview(entries.value, {
    keyOf(entry) {
      if (entry.publishedKey) return entry.publishedKey
      const key = sentenceKey(entry)
      // A learner may add the original, longer wording as a separate personal exercise.
      return publishedKeys.has(key) ? `custom:${key}` : key
    },
    storage: localStorage,
    storageKey: `cet-agent-sentence-review-${book.value}-v1`, legacyStorageKey: 'cet-agent-sentence-review-v1',
  })
}

let review = openBook()
const card = shallowRef(review.current('all'))
const question = computed(() => card.value.entry)
const answer = ref('')
const verdict = ref<'correct' | 'wrong' | null>(null)
const revealed = ref(false)
const queued = ref(false)
const editing = ref(false)
const speechError = ref(false)
const blank = ref<HTMLInputElement | null>(null)
const nextButton = ref<HTMLButtonElement | null>(null)
const { typingEffects, feedback, motionActive, effectsEnabled, reducedMotion, soundEnabled,
  toggleTypingEffects, toggleTypingSound, showFeedback, clearTypingFeedback } = useTypingFeedback()

let practiceId = activityKey()
function cardContext() {
  const index = sentenceBank.findIndex(item => item === question.value)
  return {activity_id:practiceId, material_id:index < 0 ? undefined : index, mode:index < 0?'custom':'bank',
    skill:'collocation'}
}
function startCard(next: typeof card.value) {
  if (!next.entry || next.attempt === card.value.attempt) return
  card.value = next
  practiceId = activityKey()
  answer.value = ''
  verdict.value = null
  revealed.value = false
  queued.value = false
  editing.value = false
  speechError.value = false
  audioManager.stopOnlineAudio()
  clearTypingFeedback()
  void nextTick(() => blank.value?.focus({ preventScroll: true }))
}

function move(direction: -1 | 1) {
  startCard(review.move('all', direction))
}

function onLevelChange(level: 'CET-4' | 'CET-6') {
  const nextBook = bookFromLevel(level)
  if (book.value === nextBook) return
  book.value = nextBook
  review = openBook()
  startCard(review.current('all'))
}

function addSentence(entry: ClozeSentence) {
  const next = review.addEntry(entry)
  if (!next) return
  customSentences.value = [...customSentences.value, entry]
  saveCustomSentences(customSentences.value)
  startCard(next)
}

async function checkAnswer() {
  if (!question.value || !answer.value.trim() || verdict.value === 'correct') return
  const correct = matchesKeyword(question.value, answer.value)
  if (correct || !verdict.value) trackLearning('cloze',correct?'complete':'step',book.value,{
    ...cardContext(),step:verdict.value?'retry':'recall',correct,assisted:queued.value||!!verdict.value,
  })
  verdict.value = correct ? 'correct' : 'wrong'
  showFeedback({ kind: correct ? 'complete' : 'wrong' }, correct ? [] : [blank.value], blank.value)
  await nextTick()
  if (correct) nextButton.value?.focus({ preventScroll: true })
  else {
    blank.value?.focus({ preventScroll: true })
    blank.value?.select()
  }
}

function toggleAnswer() {
  revealed.value = !revealed.value
  if (!revealed.value) audioManager.stopOnlineAudio()
  if (revealed.value && verdict.value !== 'correct' && !queued.value) {
    review.viewAnswer('all')
    trackLearning('cloze','hint',book.value,{...cardContext(),assisted:true})
    queued.value = true
  }
}

async function speakSentence() {
  const entry = question.value
  if (!entry) return
  speechError.value = false
  try {
    const utterance = await audioManager.playOnlineAudio(entry.before + entry.answer + entry.after)
    utterance.addEventListener('error', event => {
      if (question.value === entry && !['canceled', 'interrupted'].includes(event.error)) speechError.value = true
    }, { once: true })
  } catch {
    if (question.value === entry) speechError.value = true
  }
}

onMounted(() => {
  if (window.matchMedia?.('(pointer: fine)').matches) blank.value?.focus({ preventScroll: true })
})
onUnmounted(() => audioManager.stopOnlineAudio())
</script>

<template>
  <TopNav active="vocab" @level-change="onLevelChange" />
  <VocabTabs active="cloze" />
  <main class="phrase-practice">
    <header class="phrase-header">
      <h1>句子填空</h1>
      <TypingFeedbackControls :effects-enabled="effectsEnabled" :reduced-motion="reducedMotion"
        :sound-enabled="soundEnabled" @toggle-motion="toggleTypingEffects" @toggle-sound="toggleTypingSound" />
    </header>
    <section v-if="question" class="phrase-card" :class="{ 'phrase-complete': verdict === 'correct' }" aria-label="关键词练习">
      <TypingEffects ref="typingEffects" :enabled="motionActive" />
      <div v-if="motionActive && feedback?.kind === 'complete'" :key="feedback.id" class="phrase-glow" aria-hidden="true" />
      <div class="phrase-toolbar">
        <span class="phrase-progress" aria-label="题目进度">{{ card.reviewing ? '复练' : `${card.position} / ${card.total}` }}</span>
        <button type="button" class="phrase-btn secondary" :aria-expanded="editing" aria-controls="cloze-author"
          @click="editing = !editing">{{ editing ? '收起出题' : '用自己的句子出题' }}</button>
      </div>
      <CustomClozeForm v-if="editing" id="cloze-author" :book="book" :known-keys="knownKeys" @add="addSentence" @cancel="editing = false" />

      <form class="phrase-form" @submit.prevent="checkAnswer">
        <div class="cloze-question">
          <p class="cloze-prompt" lang="en"><span id="cloze-before">{{ question.before }}</span><input
            ref="blank"
            v-model="answer"
            class="cloze-blank"
            :class="{ 'status-correct': verdict === 'correct', 'status-wrong': verdict === 'wrong' }"
            :style="{ width: Math.max(7, answer.length + 1) + 'ch' }"
            :aria-invalid="verdict === 'wrong' || undefined"
            :readonly="verdict === 'correct'"
            aria-label="填写缺少的英文关键词"
            aria-describedby="cloze-before cloze-after cloze-meaning"
            type="text" lang="en" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done"
            @input="verdict = null"
          /><span id="cloze-after">{{ question.after }}</span></p>
          <p id="cloze-meaning" class="phrase-context">{{ question.chinese }}</p>
        </div>
        <p class="phrase-status" :class="{ 'status-correct': verdict === 'correct', 'status-wrong': verdict === 'wrong' }" role="status">
          {{ verdict === 'correct' ? '填对了！' : verdict === 'wrong' ? '再试一次，留意句意、搭配和词形。' : '' }}
        </p>
        <div class="phrase-actions">
          <button v-if="verdict !== 'correct'" class="phrase-btn primary" type="submit" :disabled="!answer.trim()">检查答案</button>
          <button type="button" class="phrase-btn secondary" :aria-expanded="revealed" aria-controls="cloze-reference"
            @click="toggleAnswer">{{ revealed ? '收起答案' : '查看答案' }}</button>
          <button type="button" class="phrase-btn secondary" :disabled="!card.canGoBack" @click="move(-1)">上一题</button>
          <button ref="nextButton" type="button" class="phrase-btn" :class="verdict === 'correct' ? 'primary' : 'secondary'" @click="move(1)">下一题</button>
        </div>
      </form>

      <div v-if="revealed" id="cloze-reference" class="phrase-reference">
        <span>参考答案</span>
        <div class="phrase-reference-line">
          <p lang="en">{{ question.before }}<strong>{{ question.answer }}</strong>{{ question.after }}</p>
          <button type="button" class="phrase-btn secondary" @click="speakSentence">朗读整句</button>
        </div>
        <span v-if="queued" class="review-note" role="status">已加入复练，至少隔 {{ reviewGap }} 道其他题再出。</span>
        <span v-if="speechError" role="status">当前浏览器无法朗读</span>
      </div>
    </section>
  </main>
</template>

<style src="./vocabPractice.css"></style>
<style scoped>
.cloze-question { margin: clamp(24px, 5vw, 44px) 0 24px; text-align: center; }
.cloze-prompt {
  margin: 0;
  color: var(--cet-ink);
  font: 450 clamp(30px, 4.8vw, 52px)/1.45 var(--cet-serif);
  overflow-wrap: anywhere;
}
.cloze-blank {
  box-sizing: border-box;
  max-width: 100%;
  padding: 0 .08em;
  border: 0;
  border-bottom: .065em solid var(--cet-brand);
  border-radius: 0;
  background: transparent;
  color: var(--cet-brand-deep);
  font: inherit;
  line-height: 1.1;
  text-align: center;
  vertical-align: baseline;
}
.cloze-blank:focus-visible { outline: none; box-shadow: 0 3px 0 var(--cet-brand-tint-2); }
.cloze-blank.status-wrong { color: var(--phrase-error); border-color: currentColor; }
.phrase-context:empty { display: none; }
.cloze-question .phrase-context { font-size: clamp(16px, 2vw, 20px); }
.phrase-reference-line p { flex: 1 1 20ch; margin: .3em 0; color: var(--cet-text); font: 450 22px/1.45 var(--cet-serif); overflow-wrap: anywhere; }
.phrase-reference-line strong { color: var(--cet-brand-deep); font-size: inherit; }
</style>
