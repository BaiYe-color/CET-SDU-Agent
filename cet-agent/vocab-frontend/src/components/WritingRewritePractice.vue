<script setup lang="ts">
import WritingMethod from '@/components/WritingMethod.vue'
import { trackLearning } from '@/utils/learningTrail'
import { activityKey } from '@/utils/trainingTarget'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { writingRewrites, type RewriteDifficulty, type WritingLevel } from '@/content/writingRewrites'
import { guidedRewrites } from '@/content/writingRewrites/guided'
import { createPracticeReview, reviewGap } from '@/utils/practiceReview'
import { checkRewrite, rewrittenSentence, type RewriteVerdict } from '@/utils/writingRewrite'
import audioManager from '@/utils/audio'

const props = defineProps<{ level: WritingLevel }>()
const modes = [
  { id: 'guided', label: '循序升级' },
  { id: 'focused', label: '专项练习' },
] as const
const modeKey = 'cet-agent-writing-rewrite-mode'
const mode = ref<(typeof modes)[number]['id']>(localStorage.getItem(modeKey) === 'focused' ? 'focused' : 'guided')
const isGuided = computed(() => mode.value === 'guided')
const guidedSteps = ['换词', '补细节', '改句式'] as const
type Step = 0 | 1 | 2

const difficulties: { id: RewriteDifficulty; label: string; skill: string }[] = [
  { id: 'word', label: '简单', skill: '单词替换' },
  { id: 'phrase', label: '中等', skill: '词组替换' },
  { id: 'structure', label: '困难', skill: '句式改写' },
]
const preferenceKey = 'cet-agent-writing-rewrite-difficulty'
const storedDifficulty = localStorage.getItem(preferenceKey)
const difficulty = ref<RewriteDifficulty>(storedDifficulty === 'phrase' || storedDifficulty === 'structure' ? storedDifficulty : 'word')
const practice = computed(() => createPracticeReview(writingRewrites[props.level][difficulty.value], {
  keyOf: exercise => exercise.source,
  storageKey: `cet-agent-writing-rewrite-v1-${props.level}-${difficulty.value}`,
  storage: localStorage,
}))
const guidedPractice = computed(() => createPracticeReview(guidedRewrites[props.level], {
  keyOf: lesson => lesson.id,
  storageKey: `cet-agent-writing-rewrite-guided-${props.level}`,
  storage: localStorage,
}))
const card = shallowRef(practice.value.current('all'))
const guidedCard = shallowRef(guidedPractice.value.current('all'))
const guidedLesson = computed(() => guidedCard.value.entry)
const position = computed(() => isGuided.value ? guidedCard.value : card.value)
const step = ref<Step>(0)
const exercise = computed(() => isGuided.value ? guidedLesson.value?.steps[step.value] : card.value.entry)
const fullSentence = computed(() => isGuided.value ? step.value === 2 : difficulty.value === 'structure')
const showLadder = ref(false)
const inputLabel = computed(() => {
  if (fullSentence.value) return '你的改写'
  if (isGuided.value && step.value === 1) return '你补充的细节'
  return !isGuided.value && difficulty.value === 'phrase' ? '你的替换词组' : '你的替换词'
})
const hintLabel = computed(() => {
  if (isGuided.value) return step.value === 0 ? '看换词提示' : step.value === 1 ? '看补写提示' : '看句式提示'
  return difficulty.value === 'phrase' ? '看用法提示' : '看句式提示'
})
const draft = ref('')
const hintSeen = ref(false)
const referenceOpen = ref(false)
const guidedAnswerSeen = ref(false)
const queued = ref(false)
const verdict = ref<RewriteVerdict | null>(null)
const feedback = computed(() => {
  if (verdict.value === 'matched') return '改写正确。'
  if (verdict.value === 'unchanged') return '你写的是原表达，再试试题目要求的改法。'
  if (verdict.value === 'unlisted') return '题库尚未收录这种写法。请核对句意、搭配和语序。'
  return ''
})
const canReveal = computed(() => isGuided.value || difficulty.value !== 'phrase' || hintSeen.value || verdict.value === 'matched')
const canAdvance = computed(() => verdict.value === 'matched' || guidedAnswerSeen.value)
const input = ref<HTMLInputElement | HTMLTextAreaElement | null>(null)
const nextButton = ref<HTMLButtonElement | null>(null)
const speechError = ref(false)

let activity = activityKey()
const practiceDetails = () => ({
  activity_id: activity, mode: mode.value, skill: 'language',
  step: isGuided.value ? ['word', 'phrase', 'structure'][step.value] : difficulty.value,
})
watch(hintSeen, seen => {
  if (seen) trackLearning('rewrite', 'hint', props.level, practiceDetails())
})
function resetAnswer() {
  activity = activityKey()
  draft.value = ''
  hintSeen.value = false
  referenceOpen.value = false
  guidedAnswerSeen.value = false
  queued.value = false
  verdict.value = null
  speechError.value = false
  audioManager.stopOnlineAudio()
}

function resetLesson() {
  step.value = 0
  showLadder.value = false
  resetAnswer()
}

watch(practice, session => {
  card.value = session.current('all')
  if (!isGuided.value) resetAnswer()
})
watch(guidedPractice, session => {
  guidedCard.value = session.current('all')
  if (isGuided.value) resetLesson()
})

function selectMode(next: typeof mode.value) {
  if (mode.value === next) return
  mode.value = next
  localStorage.setItem(modeKey, next)
  resetLesson()
}

function selectDifficulty(next: RewriteDifficulty) {
  difficulty.value = next
  localStorage.setItem(preferenceKey, next)
}

function move(direction: -1 | 1) {
  if (isGuided.value) {
    const next = guidedPractice.value.move('all', direction)
    if (!next.entry || next.attempt === guidedCard.value.attempt) return
    guidedCard.value = next
    resetLesson()
    nextTick(() => input.value?.focus({ preventScroll: true }))
    return
  }
  const next = practice.value.move('all', direction)
  if (!next.entry || next.attempt === card.value.attempt) return
  card.value = next
  resetAnswer()
  nextTick(() => input.value?.focus({ preventScroll: true }))
}

function advanceStep() {
  if (!canAdvance.value || step.value === 2) return
  step.value = step.value === 0 ? 1 : 2
  resetAnswer()
  nextTick(() => input.value?.focus({ preventScroll: true }))
}

function check() {
  if (!exercise.value || !draft.value.trim() || verdict.value === 'matched') return
  const retried = verdict.value !== null
  verdict.value = checkRewrite(exercise.value, draft.value)
  if (verdict.value === 'matched') {
    trackLearning('rewrite', 'complete', props.level, {
      ...practiceDetails(), assisted: hintSeen.value || queued.value || retried,
    })
    referenceOpen.value = true
    nextTick(() => nextButton.value?.focus({ preventScroll: true }))
  }
}

function toggleReference() {
  if (!canReveal.value) return
  referenceOpen.value = !referenceOpen.value
  if (!referenceOpen.value) {
    audioManager.stopOnlineAudio()
    return
  }
  if (verdict.value === 'matched') return
  if (isGuided.value) guidedAnswerSeen.value = true
  if (queued.value) return
  if (!hintSeen.value) trackLearning('rewrite', 'hint', props.level, practiceDetails())
  const session = isGuided.value ? guidedPractice.value : practice.value
  session.viewAnswer('all')
  queued.value = true
}

async function readReference() {
  const current = exercise.value
  if (!current) return
  speechError.value = false
  try {
    const speech = await audioManager.playOnlineAudio(rewrittenSentence(current))
    speech.addEventListener('error', event => {
      if (exercise.value === current && referenceOpen.value && !['canceled', 'interrupted'].includes(event.error)) speechError.value = true
    }, { once: true })
  } catch {
    if (exercise.value === current && referenceOpen.value) speechError.value = true
  }
}

onBeforeUnmount(() => audioManager.stopOnlineAudio())
</script>

<template>
  <section class="rewrite-practice" aria-labelledby="rewrite-title">
    <header class="rewrite-header">
      <h1 id="rewrite-title">句子升级</h1>
      <div class="mode-options" role="group" aria-label="练习方式">
        <button v-for="option in modes" :key="option.id" type="button"
          :aria-pressed="mode === option.id" @click="selectMode(option.id)">{{ option.label }}</button>
      </div>
    </header>

    <ol v-if="isGuided" class="guided-steps" aria-label="升级步骤">
      <li v-for="(label, index) in guidedSteps" :key="label" :aria-current="step === index ? 'step' : undefined"
        :class="{ complete: step > index }">
        <span aria-hidden="true">{{ step > index ? '✓' : index + 1 }}</span>{{ label }}
      </li>
    </ol>
    <div v-else class="difficulty-options" role="group" aria-label="练习难度">
      <button v-for="option in difficulties" :key="option.id" type="button"
        :aria-pressed="difficulty === option.id" @click="selectDifficulty(option.id)">
        <strong>{{ option.label }}</strong><span>{{ option.skill }}</span>
      </button>
    </div>

    <article v-if="exercise" class="rewrite-sheet">
      <div class="source-block" aria-live="polite">
        <div class="source-heading">
          <h2>{{ isGuided ? (step === 0 ? '起步句' : '上一步的参考句') : '原句' }}</h2>
          <span class="question-count">{{ position.reviewing ? '复练 · ' : '' }}第 {{ position.position }} / {{ position.total }} {{ isGuided ? '组' : '题' }}</span>
        </div>
        <p id="rewrite-source" class="english-line" lang="en"><template v-if="exercise.target?.original">{{ exercise.target.before }}<mark>{{ exercise.target.original }}</mark>{{ exercise.target.after }}</template><template v-else>{{ exercise.source }}</template></p>
        <p class="meaning">{{ exercise.meaning }}</p>
        <span v-if="isGuided && guidedLesson" class="lesson-context">{{ guidedLesson.topic }}<template v-if="step === 2"> · {{ guidedLesson.technique }}</template></span>
      </div>

      <form class="rewrite-form" @submit.prevent="check">
        <label for="rewrite-draft">{{ inputLabel }}</label>
        <p id="rewrite-task" class="task">{{ exercise.task }}</p>
        <textarea v-if="fullSentence" id="rewrite-draft" ref="input" v-model="draft"
          rows="3" lang="en" spellcheck="false" autocomplete="off" :readonly="verdict === 'matched'"
          aria-describedby="rewrite-source rewrite-task" placeholder="写出改写后的完整英文句子"
          @input="verdict = null" />
        <input v-else id="rewrite-draft" ref="input" v-model="draft" type="text" lang="en"
          autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done"
          :readonly="verdict === 'matched'" aria-describedby="rewrite-source rewrite-task"
          :placeholder="isGuided && step === 1 ? '只填新增的词组' : inputLabel === '你的替换词' ? '填写一个英文单词' : '填写适合原句的英文词组'"
          @input="verdict = null" />
        <div class="actions">
          <button v-if="verdict !== 'matched'" class="primary" type="submit" :disabled="!draft.trim()">检查改写</button>
          <button v-if="exercise.hint && !hintSeen && verdict !== 'matched'" type="button"
            aria-controls="rewrite-hint" @click="hintSeen = true">{{ hintLabel }}</button>
          <button v-if="canReveal" type="button" :aria-expanded="referenceOpen" aria-controls="rewrite-reference"
            @click="toggleReference">{{ referenceOpen ? '收起答案' : '查看答案' }}</button>
        </div>
        <p v-if="exercise.hint && hintSeen" id="rewrite-hint" class="hint" role="status">{{ exercise.hint }}</p>
        <WritingMethod v-if="hintSeen || verdict || referenceOpen" :original="exercise.source" :target="exercise.target?.original"
          :text="verdict ? draft : ''" :checked="!!verdict" />
        <p class="verdict" :class="{ success: verdict === 'matched' }" role="status">{{ feedback }}</p>
      </form>

      <section v-if="referenceOpen" id="rewrite-reference" class="reference" aria-label="参考改写">
        <div class="reference-heading">
          <h2>参考改写</h2>
          <button type="button" @click="readReference">朗读整句</button>
        </div>
        <p class="english-line" lang="en"><template v-if="exercise.target">{{ exercise.target.before }}<strong>{{ exercise.answers[0] }}</strong>{{ exercise.target.after }}</template><template v-else>{{ exercise.answers[0] }}</template></p>
        <p>{{ exercise.explanation }}</p>
        <p v-if="exercise.target && exercise.answers.length > 1" class="variants">也可填 <span lang="en">{{ exercise.answers.slice(1).join(' / ') }}</span></p>
        <p v-if="speechError" role="status">当前浏览器无法朗读。</p>
        <p v-if="queued" class="review-note">
          {{ isGuided ? `已安排复练 · 至少隔 ${reviewGap} 组` : `已安排复练 · 至少隔 ${reviewGap} 题` }}
        </p>
      </section>

      <div v-if="isGuided && canAdvance && step === 2 && guidedLesson" class="ladder-control">
        <button type="button" :aria-expanded="showLadder" aria-controls="rewrite-ladder" @click="showLadder = !showLadder">
          {{ showLadder ? '收起升级过程' : '对照原句到升级句' }}
        </button>
        <ol v-if="showLadder" id="rewrite-ladder" class="ladder-results">
          <li><span>起步句</span><p lang="en">{{ guidedLesson.steps[0].source }}</p></li>
          <li v-for="(item, index) in guidedLesson.steps" :key="guidedSteps[index]">
            <span>{{ guidedSteps[index] }}</span><p lang="en">{{ rewrittenSentence(item) }}</p>
          </li>
        </ol>
      </div>

      <div v-if="isGuided" class="navigation guided-navigation">
        <button type="button" :disabled="!position.canGoBack" @click="move(-1)">上一组</button>
        <button :ref="step === 2 ? 'nextButton' : undefined" type="button" @click="move(1)">{{ step === 2 && canAdvance ? '下一组' : '换一组' }}</button>
        <button v-if="step < 2 && canAdvance" ref="nextButton" class="primary" type="button" @click="advanceStep">
          {{ step === 0 ? '下一步 · 补细节' : '下一步 · 改句式' }}
        </button>
      </div>
      <div v-else class="navigation">
        <span v-if="card.position === card.total && !card.reviewing">本组末题 · 可继续循环练习</span>
        <button type="button" :disabled="!card.canGoBack" @click="move(-1)">上一题</button>
        <button ref="nextButton" type="button" @click="move(1)">下一题</button>
      </div>
    </article>
  </section>
</template>

<style scoped>
.rewrite-practice {
  max-width: 900px;
  margin: 24px auto 0;
  color: var(--cet-text);
}
.rewrite-header, .source-heading, .reference-heading, .actions, .navigation {
  display: flex;
  align-items: center;
  gap: 12px;
}
.rewrite-header, .source-heading, .reference-heading { justify-content: space-between; }
.rewrite-header { flex-wrap: wrap; margin-bottom: 16px; }
.rewrite-header h1, .rewrite-sheet h2 { margin: 0; color: var(--cet-ink); }
.mode-options, .difficulty-options { display: flex; gap: 4px; padding: 4px; border-radius: 12px; background: var(--cet-surface-2); }
.difficulty-options { width: fit-content; margin-bottom: 14px; }
.rewrite-practice button { border: 1px solid var(--cet-input-border); border-radius: 9px; padding: 9px 16px; background: var(--cet-surface); color: var(--cet-text); font: 500 14px var(--cet-font); cursor: pointer; }
.rewrite-practice button:disabled { opacity: .5; cursor: not-allowed; }
.rewrite-practice button:not(:disabled):hover { border-color: var(--cet-brand); color: var(--cet-brand-deep); }
.mode-options button, .difficulty-options button { padding: 7px 14px; background: transparent; border-color: transparent; }
.difficulty-options button { display: grid; gap: 3px; }
.mode-options button[aria-pressed="true"], .difficulty-options button[aria-pressed="true"] { background: var(--cet-surface); border-color: var(--cet-brand); color: var(--cet-brand-deep); }
.difficulty-options span { font-size: 14px; }
.guided-steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; padding: 0; margin: 0 0 12px; list-style: none; }
.guided-steps li { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 9px 4px; border-bottom: 2px solid var(--cet-line); color: var(--cet-muted); font-size: 15px; }
.guided-steps span { display: grid; place-items: center; inline-size: 21px; block-size: 21px; border-radius: 50%; background: var(--cet-surface-2); font-size: 14px; }
.guided-steps li[aria-current="step"] { border-color: var(--cet-brand); color: var(--cet-brand-deep); font-weight: 650; }
.guided-steps li[aria-current="step"] span { background: var(--cet-brand); color: var(--cet-brand-fg); }
.guided-steps .complete span { background: var(--cet-brand-tint); color: var(--cet-brand-deep); }
.rewrite-sheet { overflow: hidden; border: 1px solid var(--cet-line); border-radius: 20px; background: var(--cet-surface); box-shadow: var(--cet-shadow); }
.source-block, .rewrite-form { padding: clamp(18px, 4vw, 32px); }
.source-block { background: var(--cet-brand-tint); border-bottom: 1px solid var(--cet-line); }
.source-heading h2, .reference-heading h2 { font-size: 15px; }
.question-count, .meaning, .variants, .review-note { color: var(--cet-muted); }
.question-count { font-size: 15px; font-variant-numeric: tabular-nums; }
.english-line { margin: 12px 0 8px; color: var(--cet-ink); font: 450 clamp(24px, 3.4vw, 36px)/1.4 var(--cet-serif); overflow-wrap: anywhere; }
.english-line mark { background: transparent; color: var(--cet-brand-deep); font-weight: 600; text-decoration: underline; text-underline-offset: .16em; }
.meaning, .task, .hint, .verdict, .reference p:not(.english-line) { font-size: 15px; line-height: 1.65; }
.meaning { margin: 0; }
.lesson-context { display: block; margin-top: 10px; color: var(--cet-brand-deep); font-size: 14px; }
.rewrite-form label { font-weight: 600; color: var(--cet-ink); }
.task { margin: 6px 0 12px; }
.rewrite-form input, .rewrite-form textarea {
  display: block; box-sizing: border-box; width: 100%; border: 1px solid var(--cet-input-border);
  border-radius: 12px; background: var(--cet-input-bg); color: var(--cet-input-text);
  padding: 13px 16px; font: 450 21px/1.5 var(--cet-serif); resize: vertical;
}
.rewrite-form :is(input, textarea)::placeholder { color: var(--cet-muted); font: 14px var(--cet-font); }
.rewrite-practice :is(button, input, textarea):focus-visible { outline: 2px solid var(--cet-brand); outline-offset: 2px; }
.actions { flex-wrap: wrap; margin-top: 14px; }
.rewrite-practice .primary { background: var(--cet-brand); border-color: var(--cet-brand); color: var(--cet-brand-fg); }
.rewrite-practice .primary:not(:disabled):hover { color: var(--cet-brand-fg); }
.hint, .verdict:not(:empty) { margin: 14px 0 0; }
.hint { padding: 10px 14px; background: var(--cet-surface-2); border-radius: 8px; }
.verdict { margin: 0; }
.verdict.success, .reference strong { color: var(--cet-brand-deep); }
.reference { margin: 0 clamp(18px, 4vw, 32px) 20px; padding: 14px 18px; border-inline-start: 3px solid var(--cet-brand); background: var(--cet-brand-tint); }
.reference .english-line { font-size: clamp(21px, 3vw, 28px); }
.reference p:not(.english-line) { margin: 7px 0 0; }
.reference-heading button { padding: 5px 10px; font-size: 14px; }
.ladder-control { margin: 0 clamp(18px, 4vw, 32px) 20px; }
.ladder-results { padding: 0; margin: 12px 0 0; list-style: none; border: 1px solid var(--cet-line); border-radius: 10px; }
.ladder-results li { display: grid; grid-template-columns: 60px minmax(0, 1fr); align-items: baseline; gap: 10px; padding: 9px 12px; }
.ladder-results li + li { border-top: 1px solid var(--cet-line); }
.ladder-results span { color: var(--cet-brand-deep); font-size: 15px; font-weight: 600; }
.ladder-results p { margin: 0; color: var(--cet-ink); font: 450 19px/1.5 var(--cet-serif); overflow-wrap: anywhere; }
.navigation { justify-content: flex-end; flex-wrap: wrap; padding: 14px clamp(18px, 4vw, 32px); border-top: 1px solid var(--cet-line); }
.navigation span { margin-right: auto; color: var(--cet-muted); font-size: 15px; }
.guided-navigation > :first-child { margin-inline-end: auto; }
@media (max-width: 600px) {
  .rewrite-practice { margin-top: 18px; }
  .difficulty-options { width: auto; }
  .difficulty-options button { flex: 1; padding-inline: 6px; }
  .actions { gap: 8px; }
}
</style>
