<script setup lang="ts">
import { trackLearning } from '@/utils/learningTrail'
import { ref, computed, onBeforeUnmount, onMounted, nextTick } from 'vue'
import {
  Back,
  Headset,
  Reading,
  ArrowRight,
  Bell,
  MuteNotification,
  Notebook,
  RefreshRight,
  Trophy,
  Close,
  Check
} from '@element-plus/icons-vue'
import type { Book } from '@/composables/vocabSession'
import audioManager from '@/utils/audio'
import { fetchSavedWords } from '@/api/savedWords'
import { reviewGap } from '@/utils/practiceReview'
import HarborRadio from '../fogHarbor/HarborRadio.vue'
import HarborWordActions from '../fogHarbor/HarborWordActions.vue'
import { useHarborSound } from '../fogHarbor/sound'
import type { Adventure } from './types'
import { settings, difficulties } from './catalog'
import {
  newRun,
  loadRun,
  moveTo,
  addTerm,
  saveRun,
  submitAnswer,
  passedCount,
  type SavedTerm
} from './progress'
import { worldFor } from './worlds'
import StoryLines from './StoryLines.vue'
import StoryArt from './StoryArt.vue'

const props = defineProps<{ book: Book; game: Adventure }>()
const { game, book } = props // GamesView remounts on both game and level changes.
const skin = settings[game.id]
const world = worldFor(game.id)
const run = ref(loadRun(book, game) ?? newRun(game, book))
const stage = computed(() => game.stages[run.value.current])
const data = computed(() => stage.value[book])
const turn = computed(() => run.value.turns[run.value.current])
const solved = computed(() => passedCount(run.value))
const ready = computed(() =>
  stage.value.mode === 'listen'
    ? turn.value.heard || turn.value.helped
    : turn.value.shown === data.value.lines.length
)
const last = computed(() => run.value.current === run.value.total - 1)
const bindings = computed(() => ({
  book,
  index: run.value.current,
  stage: stage.value,
  data: data.value,
  total: run.value.total,
  ending: run.value.ending,
  order: turn.value.order,
  selected: turn.value.selected,
  passed: turn.value.passed,
  errors: turn.value.errors
}))
const clips = import.meta.glob<string>('./audio/*.m4a', {
  eager: true,
  query: '?url',
  import: 'default'
})
const track = computed(
  () => clips['./audio/' + book + '-' + game.id + '-' + (run.value.current + 1) + '.m4a']
)
const { enabled, tone } = useHarborSound()
const radio = ref<InstanceType<typeof HarborRadio>>()
const top = ref<HTMLElement>()
const feedback = ref<HTMLElement>()
const failure = ref(false)
const hint = ref(false)
const retry = ref(false)
const log = ref(false)
const unsaved = ref(false)
const speechError = ref(false)
const words = ref(new Set<string>())
const openTerm = ref<SavedTerm>()
const revealed = ref('')
const review = computed(() => run.value.terms.find((n) => n.due === 0))
function save() {
  unsaved.value = !saveRun(book, game.id, run.value)
}
onMounted(async () => {
  save()
  try {
    for (const row of await fetchSavedWords(book)) words.value.add(row.word.toLowerCase())
  } catch {
    /* Word collection is optional. */
  }
})
onBeforeUnmount(() => audioManager.stopOnlineAudio())
function lookup(word: string, example: string) {
  if (openTerm.value?.word === word) {
    openTerm.value = undefined
    return
  }
  addTerm(run.value, word, data.value.words[word], example)
  openTerm.value = run.value.terms.find((n) => n.word === word)
  speechError.value = false
  save()
}
async function speak(word: string) {
  radio.value?.pause()
  speechError.value = false
  try {
    await audioManager.playOnlineAudio(word)
  } catch {
    speechError.value = true
  }
}
function remember(note: SavedTerm, ok: boolean) {
  note.due = ok ? null : reviewGap
  revealed.value = ''
  save()
}
function seeNext() {
  if (!ready.value && stage.value.mode === 'read') turn.value.shown++
  tone('tap')
  save()
}
function listened(flag: 'heard' | 'helped') {
  turn.value[flag] = true
  save()
}
function choose(id?: number) {
  const t = turn.value
  if (!ready.value || t.passed) return
  if (id === undefined) t.selected = []
  else if (!t.order.includes(id)) return
  else if (t.selected.includes(id)) t.selected = t.selected.filter((n) => n !== id)
  else if (stage.value.kind === 'pick') t.selected = [id]
  else if (t.selected.length < data.value.answer.length) t.selected.push(id)
  else return
  failure.value = false
  tone('tap')
  save()
}
function submit() {
  if (!ready.value || turn.value.passed || turn.value.selected.length !== data.value.answer.length)
    return
  submitAnswer(game, book, run.value)
  if (turn.value.passed) trackLearning('games','complete',book,{
    material_id:game.id,mode:stage.value.mode,index:run.value.current,total:run.value.total,
    assisted:turn.value.helped || turn.value.errors>0 || hint.value,
  })
  failure.value = !turn.value.passed
  hint.value = failure.value
  tone(failure.value ? 'miss' : last.value ? 'win' : 'ok')
  save()
  nextTick(() => feedback.value?.scrollIntoView?.({ block: 'nearest' }))
}
function navigate(index: number) {
  audioManager.stopOnlineAudio()
  radio.value?.pause()
  if (index === run.value.total && solved.value === run.value.total) run.value.ending = true
  else moveTo(game, book, run.value, index)
  retry.value = log.value = failure.value = hint.value = speechError.value = false
  openTerm.value = undefined
  revealed.value = ''
  save()
  tone(run.value.ending ? 'concert' : 'tap')
  nextTick(() => top.value?.scrollIntoView?.({ block: 'start' }))
}
function restart() {
  run.value = newRun(game, book, run.value)
  navigate(0)
}
</script>
<template>
  <main id="fog-harbor" class="atlas-play" ref="top" :style="{ '--accent': skin.color }">
    <section class="wharf-game">
      <div class="wharf-head">
        <a class="atlas-back" href="#/games"><Back />游戏大厅</a>
        <h1 class="wharf-title">{{ game.title }}</h1>
        <div class="wharf-settings">
          <span>{{ book === 'cet4' ? '四级' : '六级' }} · {{ difficulties[game.difficulty] }}</span>
          <button
            id="fog-mute"
            :aria-label="enabled ? '关闭音效' : '开启音效'"
            :aria-pressed="enabled"
            @click="enabled = !enabled"
          >
            <Bell v-if="enabled" /><MuteNotification v-else />
          </button>
        </div>
      </div>
      <div class="atlas-world atlas-scene">
        <StoryArt :id="game.id" :step="run.current" :total="run.total" :won="run.ending" />
        <component
          :is="world"
          :key="run.rounds + '-' + run.current"
          mode="scene"
          v-bind="bindings"
        />
      </div>
      <div class="wharf-play">
        <div class="wharf-row">
          <h2 class="wharf-goal">
            <small>{{ run.ending ? 'FIN' : run.current + 1 + ' / ' + run.total }}</small
            >{{ run.ending ? '故事落幕' : stage.title }}
          </h2>
          <nav aria-label="已解锁关卡" class="wharf-steps">
            <button
              v-for="(s, i) in game.stages"
              :key="i"
              :disabled="i > solved"
              :class="{ done: i < solved }"
              :aria-label="'第' + (i + 1) + '关 ' + s.title"
              :title="s.title"
              :aria-current="!run.ending && run.current === i ? 'step' : undefined"
              @click="navigate(i)"
            >
              {{ i + 1 }}
            </button>
          </nav>
        </div>
        <div v-if="unsaved" class="wharf-caption" role="status">
          浏览器无法保存进度，离开此页后进度可能丢失。
        </div>
        <div v-if="run.ending" class="atlas-ending">
          <div class="atlas-medal">
            <Trophy /><strong>{{ skin.prize }}</strong>
          </div>
          <p>{{ game.ending }}</p>
          <div class="wharf-buttons">
            <a href="#/games" class="atlas-to-games">再选一个故事</a>
            <button class="wharf-secondary" @click="restart"><RefreshRight />再玩一轮</button>
          </div>
        </div>
        <template v-else>
          <div v-if="run.current === 0" class="atlas-intro">
            <b>{{ game.role }}</b
            >{{ game.intro }}
          </div>
          <div class="atlas-task">{{ stage.task }}</div>
          <div class="atlas-dialogue">
            <div class="wharf-row">
              <span class="wharf-speaker"
                ><Headset v-if="stage.mode === 'listen'" /><Reading v-else />{{
                  stage.speaker
                }}</span
              >
              <span v-if="stage.mode === 'listen'" class="wharf-caption">{{
                turn.heard ? '已听完' : turn.helped ? '已开启原文辅助' : '听完广播或查看原文后作答'
              }}</span>
            </div>
            <HarborRadio
              v-if="stage.mode === 'listen'"
              :key="run.current + '-' + run.rounds"
              ref="radio"
              :src="track"
              @heard="listened('heard')"
              @assist="listened('helped')"
            >
              <StoryLines
                :lines="data.lines"
                :words="data.words"
                :active="openTerm?.word"
                @lookup="lookup"
              />
            </HarborRadio>
            <StoryLines
              v-else
              :lines="data.lines.slice(0, turn.shown)"
              :words="data.words"
              :active="openTerm?.word"
              @lookup="lookup"
            />
            <div class="wharf-meaning" v-if="openTerm" role="status">
              <b>{{ openTerm.word }}</b> {{ openTerm.meaning }}
              <HarborWordActions
                :key="openTerm.word"
                :book="book"
                :note="openTerm"
                :saved="words.has(openTerm.word)"
                @speak="speak(openTerm.word)"
                @saved="words.add(openTerm.word)"
              />
              <button class="wharf-ghost" aria-label="关闭释义" @click="openTerm = undefined">
                <Close />
              </button>
            </div>
            <div v-if="stage.mode === 'read' && !ready" class="wharf-row">
              <span class="wharf-caption"
                >已读 {{ turn.shown }} / {{ data.lines.length }} 条线索</span
              >
              <button class="wharf-primary" data-read @click="seeNext">
                下一条线索<ArrowRight />
              </button>
            </div>
          </div>
          <template v-if="ready">
            <div class="atlas-world atlas-board">
              <component
                :is="world"
                :key="run.rounds + '-' + run.current"
                mode="play"
                v-bind="bindings"
                @choose="choose"
                @clear="choose()"
                @submit="submit"
              />
            </div>
            <div ref="feedback" class="atlas-feedback" aria-live="polite">
              <div v-if="turn.passed" class="wharf-response">
                <span><strong>过关！</strong>{{ data.why }}</span>
                <button class="wharf-primary" data-advance @click="navigate(run.current + 1)">
                  {{ last ? '揭晓结局' : '下一关' }}<ArrowRight />
                </button>
              </div>
              <div v-else class="wharf-row">
                <span v-if="hint" :class="['wharf-response', { 'wharf-warn': failure }]"
                  >{{ failure ? '再试一次。' : '' }}{{ data.hint }}</span
                >
                <button v-else class="wharf-ghost" @click="hint = true">需要提示？</button>
                <span class="wharf-caption" v-if="turn.errors">已尝试 {{ turn.errors }} 次</span>
              </div>
            </div>
          </template>
        </template>
        <div v-if="review" class="atlas-review">
          <div class="wharf-row">
            <span
              >回忆一下 <strong>{{ review.word }}</strong></span
            >
            <button
              v-if="revealed !== review.word"
              class="wharf-secondary"
              @click="revealed = review.word"
            >
              核对词义
            </button>
          </div>
          <div v-if="revealed === review.word" class="wharf-row">
            <span>{{ review.meaning }}</span>
            <div class="wharf-buttons">
              <button class="wharf-secondary" @click="remember(review, false)">稍后再练</button>
              <button class="wharf-primary" @click="remember(review, true)"><Check />已掌握</button>
            </div>
          </div>
        </div>
        <div role="status" v-if="speechError" class="wharf-caption">
          当前浏览器暂时无法朗读单词。
        </div>
      </div>
      <footer class="wharf-foot">
        <button :aria-expanded="log" @click="log = !log">
          <Notebook />随身词簿 · {{ run.terms.length }}
        </button>
        <button v-if="solved === run.total && !run.ending && !last" @click="navigate(run.total)">
          回到结局
        </button>
        <button v-if="!run.ending" @click="retry = !retry"><RefreshRight />重新开始</button>
      </footer>
      <div v-if="retry" class="wharf-log">
        <div class="wharf-row">
          <span>重开本轮会清空本轮进度，已收集的纪念章和单词会保留。</span>
          <div class="wharf-buttons">
            <button class="wharf-secondary" @click="retry = false">取消</button
            ><button class="wharf-primary" @click="restart">确认重开</button>
          </div>
        </div>
      </div>
      <div v-if="log" class="wharf-log">
        <span v-if="!run.terms.length">暂无查词记录。</span>
        <div v-for="note in run.terms" :key="note.word" class="wharf-row">
          <strong>{{ note.word }} · {{ note.meaning }}</strong>
          <HarborWordActions
            :book="book"
            :note="note"
            :saved="words.has(note.word)"
            @speak="speak(note.word)"
            @saved="words.add(note.word)"
          />
          <span class="atlas-example">{{ note.example }}</span>
        </div>
      </div>
    </section>
  </main>
</template>
