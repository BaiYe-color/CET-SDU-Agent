<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { PassageDto } from '@/api/listening'
import { practiceRequest, type SavedWord } from '@/api/listeningPractice'
import { splitTranscript } from '@/utils/listeningSubtitles'
import { fetchListeningSubtitles, type SubtitleTranslation } from '@/api/listeningSubtitles'

const props = defineProps<{ passage: PassageDto; enabled: boolean; evidence?: string | null; evidenceRanges?: { start: number; end: number }[]; playback?: { start: number; end: number } | null; following?: boolean; playbackKind?: 'clip' | 'speech' | '' }>()
const emit = defineEmits<{ replay: [text: string, offset: number]; stop: []; follow: [offset?: number] }>()
const transcriptBody = ref<HTMLElement | null>(null)
const words = ref<SavedWord[]>([])
const sentence = ref('')
const selectedOffset = ref<number | null>(null)
const subtitleMode = ref<'en' | 'bilingual'>('en')
const translations = ref<SubtitleTranslation[]>([])
const translating = ref(false)
const translationError = ref('')
let translationAbort = new AbortController()
let translationRevision = 0
const translationByOffset = computed(() => new Map(translations.value.map(row => [row.start, row.zh])))
async function showBilingual() {
  subtitleMode.value = 'bilingual'
  if (translations.value.length || translating.value || !props.enabled) return
  const mine = ++translationRevision
  translationAbort.abort()
  translationAbort = new AbortController()
  const signal = translationAbort.signal
  translating.value = true
  translationError.value = ''
  const text = props.passage.transcript
  const source = props.passage.is_generated ? 'ai' : 'exam'
  const id = props.passage.id
  try {
    const result = await fetchListeningSubtitles(source, id, signal)
    if (signal.aborted || mine !== translationRevision) return
    const sentences = transcriptParts.value.filter(part => part.kind === 'sentence')
    if (result.source !== source || result.passage_id !== id || result.sentences.length !== sentences.length || !sentences.every(part => result.sentences.some(row => row.start === part.start && row.end === part.end && row.en === text.slice(part.start, part.end) && typeof row.zh === 'string' && row.zh.trim()))) throw new Error('译文与当前原文不匹配，请重试。')
    translations.value = result.sentences
  } catch (error) {
    if (!signal.aborted && mine === translationRevision) translationError.value = error instanceof Error ? error.message : '中文译文暂未生成，请重试。'
  } finally { if (mine === translationRevision) translating.value = false }
}
function cancelTranslation() { translationRevision++; translationAbort.abort(); translating.value = false }
function isPlaying(part: { start: number; end: number }) { return !!props.playback && part.start < props.playback.end && part.end > props.playback.start }
watch(() => props.playback?.start, async offset => {
  if (offset === undefined || !props.enabled) return
  await nextTick()
  const target = transcriptBody.value?.querySelector<HTMLElement>('[data-playing="true"]')
  target?.scrollIntoView?.({ behavior: 'auto', block: 'nearest' })
})
watch(() => props.enabled, enabled => { if (!enabled) { cancelTranslation(); if (props.following || props.playback) emit('stop') } })
const word = ref('')
const meaning = ref('')
const message = ref('')
const busy = ref(false)
const revealed = ref(false)
const queueOpen = ref(false)
const dueOnly = ref(true)
let version = 0
const transcriptParts = computed(() => splitTranscript(props.passage.transcript))
function selectSentence(text: string, offset: number) {
  sentence.value = text
  selectedOffset.value = offset
  word.value = ''
  meaning.value = ''
  message.value = ''
  emit('replay', text, offset)
}
function isEvidence(part: { text: string; start: number; end: number }) {
  if (props.evidenceRanges?.length) {
    return props.evidenceRanges.some(range => part.start < range.end && part.end > range.start)
  }
  const evidence = props.evidence?.trim()
  return !!evidence && (part.text.includes(evidence) || evidence.includes(part.text))
}
async function focusEvidence(offset: number) {
  await nextTick()
  const part = transcriptParts.value.find(item => item.kind === 'sentence' && item.start <= offset && item.end > offset)
  if (!part) return
  sentence.value = part.text
  selectedOffset.value = part.start
  word.value = ''; meaning.value = ''; message.value = ''
  const target = transcriptBody.value?.querySelector<HTMLElement>('[data-start="' + part.start + '"]')
  target?.focus({ preventScroll: true })
  target?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
}
defineExpose({ focusEvidence })
const tokens = computed(() => sentence.value.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*|[^A-Za-z]+/g) || [])
const queue = computed(() => words.value.filter(w => !dueOnly.value || new Date(w.next_due_at).getTime() <= Date.now()))
const currentWord = computed(() => queue.value[0])

async function loadWords() {
  const mine = version
  try {
    const result = await practiceRequest<SavedWord[]>('saved-words?level=' + props.passage.level)
    if (mine === version) words.value = result
  } catch (e) {
    if (mine === version) message.value = String(e)
  }
}
watch(() => (props.passage.is_generated ? 'ai' : 'exam') + ':' + props.passage.id + ':' + props.passage.transcript, () => {
  version++; cancelTranslation(); translations.value = []; translationError.value = ''; subtitleMode.value = 'en'; selectedOffset.value = null; sentence.value = ''; word.value = ''; meaning.value = ''
  message.value = ''; busy.value = false; revealed.value = false
  void loadWords()
}, { immediate: true })
onBeforeUnmount(() => { version++; cancelTranslation() })

async function save() {
  if (!word.value || busy.value) return
  busy.value = true
  const mine = version
  try {
    const result = await practiceRequest<SavedWord & { already_saved: boolean }>('saved-words', {
      source: props.passage.is_generated ? 'ai' : 'exam', passage_id: props.passage.id,
      word: word.value, sentence: sentence.value, meaning: meaning.value,
    })
    if (mine !== version) return
    meaning.value = result.meaning
    message.value = result.already_saved ? '已在生词库中' : '已加入生词库'
    await loadWords()
  } catch (e) { if (mine === version) message.value = String(e) }
  finally { if (mine === version) busy.value = false }
}
async function review(remembered: boolean) {
  const item = currentWord.value
  if (!item || busy.value) return
  const mine = version
  busy.value = true
  try {
    const updated = await practiceRequest<SavedWord>('saved-words/' + item.id + '/review', { remembered })
    if (mine !== version) return
    words.value = [...words.value.filter(w => w.id !== updated.id), updated]
    revealed.value = false
    message.value = remembered ? '已安排下次复习' : '已安排明天再复习'
  } catch (e) { if (mine === version) message.value = String(e) }
  finally { if (mine === version) busy.value = false }
}
</script>

<template>
  <section class="study">
    <div class="actions">
      <strong>精听与生词</strong>
      <button @click="queueOpen = !queueOpen">生词库复习（{{ words.length }}）</button>
      <button @click="emit('stop')">停止朗读</button>
    </div>
    <article v-if="enabled" class="transcript">
      <div class="subtitle-heading"><h3>原文与字幕</h3><div class="subtitle-controls" role="group" aria-label="字幕语言"><button :aria-pressed="subtitleMode === 'en'" @click="subtitleMode = 'en'">英文</button><button :aria-pressed="subtitleMode === 'bilingual'" @click="showBilingual">中英对照</button></div><button :aria-pressed="!!following" @click="following ? emit('stop') : emit('follow', selectedOffset ?? undefined)">{{ following ? '停止跟听' : '逐句跟听' }}</button></div>
      <p v-if="following || playback" class="subtitle-playing" role="status">{{ playbackKind === 'speech' ? '句级合成朗读' : '句级录音' }}<span v-if="playback"> · 正在播放高亮句</span></p>
      <p v-if="subtitleMode === 'bilingual' && translating" role="status">正在生成中文译文…</p>
      <p v-if="subtitleMode === 'bilingual' && translationError" class="subtitle-error" role="alert">{{ translationError }} <button @click="showBilingual">重试译文</button></p>
      <div ref="transcriptBody" class="transcript-body" :class="{ bilingual: subtitleMode === 'bilingual' }"><template v-for="(part, i) in transcriptParts" :key="i"><span v-if="part.kind === 'sentence'" class="subtitle-row"><span class="transcript-sentence" :data-start="part.start" :data-playing="isPlaying(part)" :class="{ selected: selectedOffset === part.start, evidence: isEvidence(part), playing: isPlaying(part) }" :aria-current="isPlaying(part) ? 'true' : undefined" role="button" tabindex="0" lang="en" title="点击播放本句" @click="selectSentence(part.text, part.start)" @keydown.enter.prevent="selectSentence(part.text, part.start)" @keydown.space.prevent="selectSentence(part.text, part.start)">{{ part.text }}</span><span v-if="subtitleMode === 'bilingual' && translationByOffset.get(part.start)" class="subtitle-translation" lang="zh-CN" :class="{ playing: isPlaying(part) }">{{ translationByOffset.get(part.start) }}</span></span><span v-else-if="part.kind === 'speaker'" class="speaker">{{ part.text }}</span><template v-else>{{ part.text }}</template></template></div>
    </article>
    <div v-if="enabled && sentence" class="card">
      <span v-for="(token, i) in tokens" :key="i">
        <button v-if="/^[A-Za-z]/.test(token)" class="token" @click="word = token.toLowerCase(); meaning = ''; message = ''">{{ token }}</button>
        <span v-else>{{ token }}</span>
      </span>
      <div v-if="word" class="actions">
        <strong>{{ word }}</strong>
        <input v-model="meaning" maxlength="400" placeholder="补充释义（可选）" aria-label="生词释义">
        <button :disabled="busy" @click="save">{{ busy ? '处理中…' : '加入复习' }}</button>
      </div>
    </div>
    <div v-if="queueOpen" class="card">
      <label><input v-model="dueOnly" type="checkbox" @change="revealed = false"> 只看已到期单词</label>
      <div v-if="currentWord" :key="currentWord.id">
        <h3>{{ currentWord.word }}</h3>
        <p>{{ currentWord.sentence }}</p>
        <button v-if="!revealed" @click="revealed = true">显示释义</button>
        <template v-else>
          <p>{{ currentWord.meaning }}</p>
          <button :disabled="busy" @click="review(false)">没记住</button>
          <button :disabled="busy" @click="review(true)">记住了</button>
        </template>
      </div>
      <p v-else>当前没有待复习生词。</p>
    </div>
    <p role="status">{{ message }}</p>
  </section>
</template>

<style scoped>
.study { margin-top: 20px; padding: 16px; border: 1px solid var(--cet-border, #ddd); border-radius: 12px; }
.actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin: 10px 0; }
button, input { font: inherit; color: inherit; }
button { cursor: pointer; padding: 6px 10px; border: 1px solid var(--cet-border, #ddd); border-radius: 6px; background: transparent; }
button:disabled { opacity: .5; cursor: wait; }
input:not([type]) { flex: 1; min-width: 180px; padding: 8px; background: transparent; border: 1px solid var(--cet-border, #ddd); }

.transcript h3 { margin: 14px 0 8px; }
.transcript-body { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 2; font-size: 16px; margin: 14px 0; }
.transcript-sentence { cursor: pointer; border-radius: 3px; transition: background-color .15s; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
.transcript-sentence:hover, .transcript-sentence.selected { background: color-mix(in srgb, var(--cet-brand, #4c80d9) 16%, transparent); }
.transcript-sentence.evidence { background: color-mix(in srgb, #f5bd3e 24%, transparent); text-decoration: underline; text-decoration-color: var(--cet-brand, #4c80d9); text-underline-offset: 4px; }
.transcript-sentence:focus-visible { outline: 2px solid var(--cet-brand, #4c80d9); outline-offset: 2px; }
.speaker { font-weight: 700; color: var(--cet-brand, #4c80d9); }

.token { border: 0; padding: 2px; text-decoration: underline dotted; }
.card { margin-top: 12px; padding: 12px; border: 1px solid var(--cet-border, #ddd); border-radius: 8px; }
small { opacity: .7; }

.subtitle-heading { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-top:14px; }
.subtitle-heading h3 { margin:0 auto 0 0; }
.subtitle-controls { display:flex; padding:3px; gap:3px; background:var(--cet-surface-2,#edf2f8); border-radius:10px; }
.subtitle-controls button { border:0; border-radius:8px; min-height:36px; }
.subtitle-controls button[aria-pressed='true'] { background:var(--cet-card-bg,#fff); color:var(--cet-brand,#3977d5); box-shadow:0 2px 5px #2532480a; }
.subtitle-heading > button { min-height:42px; border-radius:10px; }
.subtitle-heading > button[aria-pressed='true'] { border-color:var(--cet-brand,#3977d5); color:var(--cet-brand,#3977d5); }
.bilingual .subtitle-row { display:block; padding:12px 14px; border-left:2px solid var(--cet-card-border,#e3e8f0); margin:7px 0; background:var(--cet-card-bg,#fff); border-radius:0 10px 10px 0; }
.subtitle-translation { display:block; white-space:normal; font:400 15px/1.8 var(--cet-font,sans-serif); color:var(--cet-muted,#66758a); margin-top:6px; }
.transcript-sentence.playing { background:color-mix(in srgb,var(--cet-brand,#3977d5) 19%,transparent); color:var(--cet-brand,#3977d5); box-shadow:0 2px 0 color-mix(in srgb,var(--cet-brand,#3977d5) 55%,transparent); }
.subtitle-translation.playing, .subtitle-playing { color:var(--cet-brand,#3977d5); }
.subtitle-playing, .subtitle-error { font-size:14px; }
.subtitle-error { color:#a74949; }
@media(prefers-reduced-motion:reduce) { .transcript-sentence { transition:none; } }
</style>
