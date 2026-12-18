<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { methodFor } from '@/composables/teaching'
import { listeningDiagnosis, listeningRetry } from '@/utils/listeningMethod'
import { fetchCoach, coachStep, coachTraining, type Attempt, type CoachState, type Letter } from '@/api/listeningPractice'

const props = withDefaults(defineProps<{ attempt: Attempt; showAnswers?: boolean }>(), { showAnswers: true })
const emit = defineEmits<{ reveal: []; stop: [] }>()
const state = ref<CoachState | null>(null)
const method = computed(() => props.showAnswers && props.attempt.revealed && state.value?.revealed &&
  state.value.attempt_id === props.attempt.id ? methodFor('听力') : undefined)
const busy = ref(false)
const error = ref('')
const answer = ref<Letter | ''>('')
const unknownWords = ref('')
const audio = ref<HTMLAudioElement | null>(null)
const played = ref(false)
const playCount = ref(0)
const showText = ref(false)
const textViewed = ref(false)
const audioStatus = ref('')
let generation = 0
let playGeneration = 0
const choices = ['A', 'B', 'C', 'D'] as const
const isTask = computed(() => state.value?.stage === 'training' || state.value?.stage === 'transfer')
const question = computed(() => isTask.value ? state.value?.task : state.value?.question)

function stop() {
  playGeneration++
  audio.value?.pause()
  if ('speechSynthesis' in window) window.speechSynthesis.cancel()
  audioStatus.value = ''
}
defineExpose({ stop })
async function load() {
  const mine = generation
  try {
    const value = await fetchCoach(props.attempt.id)
    if (mine === generation && (!state.value || value.version >= state.value.version)) state.value = value
  } catch (e) { if (mine === generation) error.value = String(e) }
}
watch(() => props.attempt.id, () => {
  generation++; stop(); state.value = null; error.value = ''; busy.value = false
  void load()
}, { immediate: true })
watch(() => props.attempt.revealed, () => { void load() })
watch(() => state.value?.stage, () => {
  stop(); answer.value = ''; played.value = false; playCount.value = 0; unknownWords.value = ''
  showText.value = !!state.value?.task?.display_text
  textViewed.value = showText.value
})
watch(showText, value => { if (value) textViewed.value = true })
onBeforeUnmount(() => { generation++; stop() })

async function action(kind: string) {
  if (!state.value || busy.value) return
  const mine = generation
  busy.value = true; error.value = ''; stop()
  try {
    const result = kind === 'generate'
      ? await coachTraining(props.attempt.id, state.value.version)
      : await coachStep(props.attempt.id, {
          version: state.value.version, action: kind, answer: answer.value || undefined,
          unknown_words: unknownWords.value.split(/[\s,，;；]+/).filter(Boolean),
          audio_played: played.value, play_count: playCount.value, script_viewed: textViewed.value,
        })
    if (mine !== generation) return
    state.value = result
    if (result.stage === 'completed' && !props.attempt.revealed) emit('reveal')
  } catch (e) {
    if (mine === generation) {
      error.value = String(e)
      await load() // Recover a persisted step when its HTTP response was lost.
    }
  } finally { if (mine === generation) busy.value = false }
}
async function playOriginal() {
  if (!audio.value || !state.value) return
  emit('stop'); stop()
  const token = playGeneration
  try {
    audio.value.currentTime = state.value.audio_start ?? 0
    await audio.value.play()
    if (token !== playGeneration) return
    played.value = true; playCount.value++
    audioStatus.value = '正在重听原录音'
  } catch { if (token === playGeneration) error.value = '原录音暂时无法播放，可以重试或跳过诊断。' }
}
function enforceRange() {
  if (audio.value && state.value?.audio_end != null && audio.value.currentTime >= state.value.audio_end) {
    audio.value.pause(); audioStatus.value = ''
  }
}
function playTask() {
  const task = state.value?.task
  if (!task) return
  emit('stop'); stop()
  if (!('speechSynthesis' in window)) {
    error.value = '浏览器不支持朗读，可显示文字完成辅助练习。'; return
  }
  const token = playGeneration
  const utterance = new SpeechSynthesisUtterance(task.transcript)
  utterance.lang = 'en-US'; utterance.rate = 0.95
  utterance.onstart = () => {
    if (token === playGeneration) { played.value = true; playCount.value++; audioStatus.value = '正在播放合成朗读' }
  }
  utterance.onend = () => { if (token === playGeneration) audioStatus.value = '' }
  utterance.onerror = () => { if (token === playGeneration) error.value = '朗读未完成，可以重试或显示文字辅助练习。' }
  window.speechSynthesis.speak(utterance)
}
</script>

<template>
  <section class="coach" aria-label="错题诊断与针对性练习">
    <header><strong>错题诊断与再练</strong><span v-if="state">第 {{ state.question.q_no }} 题</span></header>
    <p v-if="!state && !error">正在读取练习进度…</p>
    <p v-if="error" class="error" role="alert">{{ error }} <button :disabled="busy" @click="load">刷新进度</button></p>
    <template v-if="state">
      <div v-if="state.stage === 'offered'">
        <button :disabled="busy" @click="action('start')">找找原因</button>
        <button :disabled="busy" @click="emit('reveal')">跳过，查看解析</button>
      </div>
      <template v-if="state.stage === 'audio_retry' || state.stage === 'text_retry'">
        <h3>{{ state.stage === 'audio_retry' ? '1 · 重听后再答一次' : '2 · 看原文再答一次' }}</h3>
        <template v-if="state.stage === 'audio_retry'">
          <audio ref="audio" :src="state.audio_url" preload="metadata" @timeupdate="enforceRange"></audio>
          <button :disabled="busy" @click="playOriginal">重听本段原录音</button>
        </template>
        <template v-else>
          <p class="transcript">{{ state.transcript }}</p>
          <label>原文中不认识的词（可选，空格分隔）
            <input v-model="unknownWords" maxlength="500" :disabled="busy" placeholder="例如 research opportunity">
          </label>
        </template>
        <p>{{ question?.stem }}</p>
        <div class="choices">
          <button v-for="letter in choices" :key="letter" :class="{ selected: answer === letter }" :aria-pressed="answer === letter" :disabled="busy" @click="answer = letter">
            {{ letter }}. {{ question?.options[letter] }}
          </button>
        </div>
        <button :disabled="busy || !answer || (state.stage === 'audio_retry' && !played)"
          @click="action(state.stage === 'audio_retry' ? 'answer_audio' : 'answer_text')">提交这一步</button>
        <button :disabled="busy" @click="emit('reveal')">跳过，查看解析</button>
      </template>
      <template v-if="state.cause">
        <h3>{{ state.label }}</h3>
        <p>{{ state.observation }} <template v-if="method">{{ listeningDiagnosis(state) }}</template></p>
        <ul v-if="state.trace.length"><li v-for="(item, i) in state.trace" :key="i">{{ item.outcome }}</li></ul>
        <p v-if="state.unknown_words.length">本次生词：{{ state.unknown_words.join('、') }}</p>
        <button v-if="!attempt.revealed" :disabled="busy" @click="emit('reveal')">查看答案与解析</button>
      </template>
      <div v-if="state.stage === 'completed' && attempt.revealed">
        <button :disabled="busy" @click="action('generate')">{{ busy ? '正在生成练习…' : '开始针对性练习' }}</button>
      </div>
      <div v-if="state.training_result" class="feedback">
        <strong>针对性练习：{{ state.training_result.is_correct ? '答对了' : '还需巩固' }}</strong>
        <p>正确答案 {{ state.training_result.answer }} · {{ state.training_result.explanation }}</p>
        <p>原文依据：{{ state.training_result.evidence }} <template v-if="method">{{ listeningRetry(method, state.training_result) }}</template></p>
      </div>
      <div v-if="isTask && state.task">
        <h3>{{ state.stage === 'training' ? '针对性练习' : '新题复测' }}</h3>
        <p>{{ state.focus }}</p>
        <p v-if="state.stage === 'transfer'">查看文字会标记为辅助练习。</p>
        <button :disabled="busy" @click="playTask">播放练习音频（合成朗读）</button>
        <button :disabled="busy" @click="showText = !showText">{{ showText ? '隐藏文字' : '显示文字辅助' }}</button>
        <p v-if="showText" class="transcript">{{ state.task.transcript }}</p>
        <p>{{ state.task.stem }}</p>
        <div class="choices">
          <button v-for="letter in choices" :key="letter" :class="{ selected: answer === letter }" :aria-pressed="answer === letter" :disabled="busy" @click="answer = letter">
            {{ letter }}. {{ state.task.options[letter] }}
          </button>
        </div>
        <button :disabled="busy || !answer || (!played && !textViewed)"
          @click="action(state.stage === 'training' ? 'training_answer' : 'transfer_answer')">提交{{ state.stage === 'training' ? '练习' : '复测' }}</button>
      </div>
      <div v-if="state.transfer_result" class="feedback">
        <strong>复测{{ state.transfer_result.is_correct ? '答对了' : '尚未答对' }} · {{ state.transfer_result.script_viewed ? '文字辅助' : '听音作答' }}</strong>
        <p>正确答案 {{ state.transfer_result.answer }} · {{ state.transfer_result.explanation }}</p>
        <p>原文依据：{{ state.transfer_result.evidence }} <template v-if="method">{{ listeningRetry(method, state.transfer_result) }}</template></p>
        <p>本次训练与复测已保存。</p>
      </div>
      <p role="status">{{ audioStatus }}</p>
      <button v-if="audioStatus" @click="stop">停止播放</button>
    </template>
  </section>
</template>

<style scoped>
.coach { padding: 20px; margin: 18px 0; border: 1px solid var(--cet-border, #ddd); border-radius: 12px; }
header { display: flex; flex-wrap: wrap; gap: 12px; align-items: baseline; }
header span { font-size: 13px; opacity: .7; }
p { line-height: 1.8; }
button, input { font: inherit; color: inherit; background: transparent; border: 1px solid var(--cet-border, #ddd); border-radius: 7px; padding: 8px 12px; margin: 4px; }
button { cursor: pointer; }
button:disabled { opacity: .45; cursor: default; }
button:focus-visible { outline: 2px solid var(--cet-brand, #578); }
.choices { display: grid; gap: 4px; margin: 12px 0; }
.choices button { text-align: left; }
.choices .selected { border-color: var(--cet-brand, #578); background: color-mix(in srgb, var(--cet-brand, #578) 12%, transparent); }
.transcript { white-space: pre-wrap; overflow-wrap: anywhere; }
.feedback { padding: 12px; margin: 16px 0; background: color-mix(in srgb, var(--cet-brand, #578) 7%, transparent); border-radius: 8px; }
.error { color: var(--cet-danger, #c34); }
label { display: block; }
input { max-width: 100%; box-sizing: border-box; }
</style>
