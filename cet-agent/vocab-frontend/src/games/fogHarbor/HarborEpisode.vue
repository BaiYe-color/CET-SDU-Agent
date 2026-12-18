<script setup lang="ts">
import { trackLearning } from '@/utils/learningTrail'
import { computed, reactive, ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import {
  ArrowRight,
  Bell,
  Check,
  Headset,
  MuteNotification,
  Notebook,
  RefreshRight,
  Service,
  Suitcase,
  Reading,
  Location,
  CollectionTag,
  ChatLineRound,
  Flag
} from '@element-plus/icons-vue'
import type { Book } from '@/composables/vocabSession'
import audioManager from '@/utils/audio'
import { fetchSavedWords } from '@/api/savedWords'
import { definitions, isHarborWord, type HarborWord } from './content'
import { investigation } from './investigation'
import { broadcasts } from './broadcasts'
import { chapterCount } from './missions'
import {
  challenges,
  dueNotes,
  newTrail,
  noteWord,
  prepare,
  readJourney,
  saveJourney,
  solvedCount,
  startJourney,
  submit,
  visit,
  wins,
  type Challenge,
  type Journey,
  type Page,
  type WordNote
} from './journey'
import { useHarborSound } from './sound'
import HarborLine from './HarborLine.vue'
import HarborRadio from './HarborRadio.vue'
import HarborScene from './HarborScene.vue'
import HarborPuzzle from './HarborPuzzle.vue'
import HarborWordActions from './HarborWordActions.vue'
import './harbor.css'

const { book } = defineProps<{ book: Book }>()
const game = reactive<Journey>(readJourney(book) ?? startJourney())
const storageError = ref(false)
const { enabled, tone, stop } = useHarborSound()
const radio = ref<InstanceType<typeof HarborRadio>>()
const gamePanel = ref<HTMLElement>()
const logOpen = ref(false)
const showHint = ref(false)
const missed = ref(false)
const confirmRestart = ref(false)
const speechError = ref(false)
const saved = reactive(new Set<HarborWord>())
const openNote = ref<HarborWord>()
const due = computed(() => dueNotes(game.notes))
const detective = computed(() => investigation(book, game.trails[0].alternate))
const radioList = computed(() => broadcasts(book, game.trails[1].alternate))
const tracks = computed(() => [detective.value, radioList.value] as const)
const completed = computed(() => wins(game))
const count = computed(() => game.trails.reduce((total, t) => total + solvedCount(t), 0))
const stats = computed(() =>
  game.trails.map((trail) => ({
    first: trail.steps.filter((s) => s.solved && !s.mistakes).length,
    help: trail.steps.filter((s) => s.assisted).length
  }))
)
const perfect = computed(() => stats.value.every((s) => s.first === chapterCount && !s.help))
const current = computed(() => (game.page === 1 ? 1 : 0))
const trail = computed(() => game.trails[current.value])
const step = computed(() => trail.value.steps[trail.value.index])
const chapters = computed(() => tracks.value[current.value])
const chapter = computed(() => chapters.value[trail.value.index])
const cluesNeeded = computed(() => {
  const task = chapter.value
  if (!('clues' in task)) return 0
  // The clerk and the receipt are interchangeable sources on the first case.
  return task.puzzle.kind === 'cases' ? 2 : task.clues.length
})
const clue = computed(() =>
  'clues' in chapter.value ? chapter.value.clues[step.value.source] : undefined
)
const scene = computed(() => {
  if (game.page === 'final') return 'show'
  if ('clues' in chapter.value) return clue.value?.scene ?? 'dock'
  return chapter.value.scene
})
const nextPage = computed(() => completed.value.findIndex((v) => !v))
const last = computed(() => trail.value.index === chapterCount - 1)
const feedback = computed(() => {
  const p = chapter.value.puzzle
  if (p.kind === 'cases')
    return step.value.input[0] === 0
      ? '一捆电缆！再看看乐器盒用什么锁。'
      : '盒里是长笛。回看 Mia 说的标签颜色。'
  if (p.kind === 'clock')
    return step.value.input[0] < p.answer
      ? '设置早了，再听一次最新的延误时间。'
      : '设置晚了，区分最后登船时间和开船时间。'
  if (p.kind === 'channel') return '耳机里只有杂音，重新确认分配给这座舞台的频道。'
  if (p.kind === 'order') return '顺序还没对上。点已选项可以撤下它，也可以重排。'
  if (p.kind === 'code') return '柜门没开。核对数字的顺序和来源，再拨一次。'
  if (p.kind === 'pass') return '领证人没能对上，请同时核对丝带颜色和交接地点。'
  return '这条线索对不上，已帮你排除这个选项。'
})
const activeKey = computed(() => [game.page, trail.value.alternate, trail.value.index].join('-'))

function initialize() {
  if (game.page !== 'final') prepare(step.value, chapter.value.puzzle)
}
initialize()
watch(game, () => {
  storageError.value = !saveJourney(book, game)
})
onMounted(async () => {
  try {
    for (const item of await fetchSavedWords(book)) {
      if (isHarborWord(item.word)) saved.add(item.word)
    }
  } catch {
    /* Vocabulary sync is optional when offline. */
  }
})

function silence() {
  radio.value?.pause()
  audioManager.stopOnlineAudio()
  stop()
}
onBeforeUnmount(silence)
function go(page: Page, index?: number) {
  silence()
  if (page !== 'final' && index !== undefined) visit(game.trails[page], index)
  game.page = page
  initialize()
  logOpen.value = false
  openNote.value = undefined
  speechError.value = false
  missed.value = false
  showHint.value = false
  confirmRestart.value = false
  nextTick(() => {
    const panel = gamePanel.value
    if (panel && panel.getBoundingClientRect().top < 0) panel.scrollIntoView?.({ block: 'start' })
  })
  tone(page === 'final' ? 'concert' : 'tap')
}
function advance() {
  if (!last.value) go(current.value, trail.value.index + 1)
  else if (nextPage.value === -1) go('final')
  else {
    const other = nextPage.value as Challenge
    go(other, solvedCount(game.trails[other]))
  }
}
function restart() {
  if (game.page === 'final') return
  game.trails[game.page] = newTrail(trail.value)
  go(game.page)
}
function newRound() {
  Object.assign(game, startJourney(game))
  go(0)
}
function replayConcert() {
  stop()
  tone('concert')
}
async function speak(word: HarborWord) {
  radio.value?.pause()
  speechError.value = false
  try {
    await audioManager.playOnlineAudio(word)
  } catch {
    speechError.value = true
  }
}
function lookup(word: HarborWord, example: string) {
  noteWord(game.notes, word, example)
}
function findNote(word: HarborWord) {
  return game.notes.find((n) => n.word === word)!
}
function review(note: WordNote) {
  openNote.value = openNote.value === note.word ? undefined : note.word
}
function openClue(index: number) {
  audioManager.stopOnlineAudio()
  const s = step.value
  if (!s.seen.includes(index)) s.seen.push(index)
  s.source = index
  tone('tap')
}
function change(input: number[]) {
  step.value.input = input
  missed.value = false
}
function check() {
  const s = step.value
  if (s.solved) return
  radio.value?.pause()
  audioManager.stopOnlineAudio()
  submit(game, s, chapter.value.puzzle)
  if (s.solved) trackLearning('games','complete',book,{
    material_id:'harbor',mode:current.value===1?'listen':'read',index:trail.value.index,total:chapterCount,
    assisted:s.assisted || s.mistakes>0 || showHint.value,
  })
  missed.value = !s.solved
  if (s.solved) showHint.value = false
  tone(s.solved ? (last.value ? 'win' : 'ok') : 'miss')
}
function assist() {
  if (!step.value.solved) step.value.assisted = true
}
function hint() {
  assist()
  showHint.value = !showHint.value
}
</script>

<template>
  <main id="fog-harbor" ref="gamePanel">
    <article class="wharf-game">
      <header class="wharf-head">
        <h1 class="wharf-title"><Service />雾港音乐节</h1>
        <div class="wharf-settings">
          <span
            >第 {{ game.round }} 轮 · {{ count }} / {{ chapterCount * challenges.length }} 节</span
          >
          <button
            id="fog-mute"
            :title="enabled ? '关闭游戏音效' : '打开游戏音效'"
            :aria-pressed="enabled"
            aria-label="游戏音效"
            @click="enabled = !enabled"
          >
            <Bell v-if="enabled" /><MuteNotification v-else />
          </button>
        </div>
      </header>
      <nav id="fog-menu" aria-label="选择关卡">
        <button
          v-for="(name, i) in challenges"
          :key="name"
          :aria-current="game.page === i ? 'step' : undefined"
          @click="go(i as Challenge)"
        >
          <Check v-if="completed[i]" /><Suitcase v-else-if="i === 0" /><Headset v-else />{{ name }}
          <small aria-hidden="true">{{ solvedCount(game.trails[i]) }}/{{ chapterCount }}</small>
        </button>
      </nav>
      <HarborScene :scene="scene" />
      <section class="wharf-play" v-if="game.page !== 'final'">
        <div class="wharf-row">
          <h2 class="wharf-goal">
            <small>{{ String(trail.index + 1).padStart(2, '0') }}</small
            >{{ chapter.title }}
          </h2>
          <nav class="wharf-steps" aria-label="小节进度">
            <button
              v-for="(item, i) in chapters"
              :key="item.title"
              :title="item.title"
              :aria-label="'第' + (i + 1) + '节 ' + item.title"
              :disabled="i > solvedCount(trail)"
              :class="{ done: trail.steps[i]?.solved }"
              :aria-current="i === trail.index ? 'step' : undefined"
              @click="go(current, i)"
            >
              <Check v-if="trail.steps[i]?.solved" /><template v-else>{{ i + 1 }}</template>
            </button>
          </nav>
        </div>
        <template v-if="'clues' in chapter && clue">
          <HarborLine
            :key="activeKey + step.source"
            :text="clue.text"
            :speaker="clue.name"
            :staff="clue.person === 'noah'"
            :document="!clue.person"
            @lookup="lookup"
            v-slot="{ word }"
          >
            <HarborWordActions
              :key="word"
              :book="book"
              :note="findNote(word)"
              :saved="saved.has(word)"
              @speak="speak(word)"
              @saved="saved.add(word)"
            />
          </HarborLine>
          <div class="wharf-buttons wharf-clues">
            <button
              v-for="(item, i) in chapter.clues"
              :key="item.name"
              :aria-pressed="step.source === i"
              class="wharf-secondary"
              @click="openClue(i)"
            >
              <Check v-if="step.seen.includes(i)" /><ChatLineRound
                v-else-if="item.person"
              /><Location v-else />
              {{ item.person ? item.name.split(' · ')[0] : item.name }}
            </button>
            <span class="wharf-caption"
              >{{ step.seen.length }} / {{ chapter.clues.length }} 条线索</span
            >
          </div>
          <span class="wharf-caption" v-if="!step.solved && step.seen.length < cluesNeeded">{{
            trail.index === 0
              ? '问问 Noah 或查看寄存单。'
              : '还需查看 ' +
                (cluesNeeded - step.seen.length) +
                ' 条线索。'
          }}</span>
        </template>
        <template v-else-if="'recording' in chapter">
          <HarborRadio
            :key="activeKey"
            ref="radio"
            :src="chapter.recording"
            @heard="step.heard = true"
            @assist="assist"
          >
            <div class="wharf-transcript">
              <div v-for="(line, i) in chapter.lines" :key="line">
                <b v-if="chapter.lines.length > 1" class="wharf-speaker">{{ i % 2 ? 'B' : 'A' }}</b>
                <HarborLine :text="line" @lookup="lookup" v-slot="{ word }">
                  <HarborWordActions
                    :key="word"
                    :book="book"
                    :note="findNote(word)"
                    :saved="saved.has(word)"
                    @speak="speak(word)"
                    @saved="saved.add(word)"
                  />
                </HarborLine>
              </div>
            </div>
          </HarborRadio>
          <div v-if="!step.solved && !step.heard && !step.assisted" class="wharf-radio-wait">
            <div class="wharf-question">{{ chapter.question }}</div>
            <span class="wharf-caption">听完广播或查看原文后作答。</span>
          </div>
        </template>
        <template
          v-if="
            !step.solved &&
            (game.page === 0 ? step.seen.length >= cluesNeeded : step.heard || step.assisted)
          "
        >
          <HarborPuzzle
            :key="activeKey"
            :step="step"
            :puzzle="chapter.puzzle"
            :question="chapter.question"
            @update="change"
            @submit="check"
          />
          <div class="wharf-response wharf-warn" v-if="missed" role="status">{{ feedback }}</div>
          <div class="wharf-row" v-if="step.mistakes || showHint">
            <span class="wharf-caption">{{
              showHint ? chapter.hint : '还可以回看线索或重听广播。'
            }}</span>
            <button class="wharf-ghost" @click="hint">
              {{ showHint ? '收起提示' : '给我提示' }}
            </button>
          </div>
        </template>
        <div v-if="step.solved" class="wharf-response" role="status">
          <span
            ><strong>{{ step.mistakes ? '线索已核对' : '一次成功' }}</strong> ·
            {{ chapter.outcome }}</span
          >
          <button class="wharf-primary" @click="advance">
            {{
              !last
                ? current === 0
                  ? '继续调查'
                  : '接收下一段'
                : nextPage === -1
                  ? '去听返场曲'
                  : '前往' + challenges[nextPage]
            }}<ArrowRight />
          </button>
        </div>
      </section>
      <section v-else class="wharf-play">
        <div class="wharf-row">
          <h2 class="wharf-goal">
            {{ perfect ? '完美演出 · 全场起立！' : '演出成功 · 雾港的灯都亮了！' }}
          </h2>
          <button class="wharf-ghost" v-if="enabled" @click="replayConcert">
            <Headset />重听返场曲
          </button>
        </div>
        <div class="wharf-english" lang="en">
          “That last piece almost stayed on the other side of the harbor. This one’s for you.” — Mia
        </div>
        <div class="wharf-buttons">
          <button class="wharf-primary" @click="newRound"><RefreshRight />再玩一轮</button>
        </div>
      </section>
      <footer class="wharf-foot">
        <button :aria-expanded="logOpen" @click="logOpen = !logOpen">
          <Notebook />音乐节词簿 · {{ game.notes.length
          }}<span v-if="due.length"> · {{ due.length }} 可回顾</span>
        </button>
        <button v-if="game.page !== 'final' && completed.every(Boolean)" @click="go('final')">
          <Flag />演出结算
        </button>
        <button v-if="game.page !== 'final'" @click="confirmRestart = !confirmRestart">
          <RefreshRight />重玩本关
        </button>
      </footer>
      <div v-if="confirmRestart" class="wharf-log">
        <div class="wharf-row">
          <span
            >重新开始「{{ challenges[current] }}」的
            {{ chapterCount }} 节？另一关和词簿会保留。</span
          >
          <div class="wharf-buttons">
            <button class="wharf-secondary" @click="confirmRestart = false">取消</button>
            <button class="wharf-primary" @click="restart">重新开始</button>
          </div>
        </div>
      </div>
      <div v-if="logOpen" class="wharf-log">
          <span v-if="!game.notes.length">暂无查词记录。</span>
        <div v-for="note in game.notes" :key="note.word" class="wharf-note">
          <div class="wharf-row">
            <button
              class="wharf-ghost"
              :aria-expanded="openNote === note.word"
              @click="review(note)"
            >
              <Reading /><strong>{{ note.word }}</strong> ·
              {{
                note.remaining === null
                  ? '已回顾'
                  : note.remaining === 0
                    ? '回忆词义'
                    : '再过 ' + note.remaining + ' 节'
              }}
            </button>
            <HarborWordActions
              :book="book"
              :note="note"
              :saved="saved.has(note.word)"
              @saved="saved.add(note.word)"
              @speak="speak(note.word)"
            />
          </div>
          <div class="wharf-example" v-if="openNote === note.word">
            <span lang="en">{{ note.example }}</span>
            <button v-if="note.remaining === 0" class="wharf-ghost" @click="note.remaining = null">
              <CollectionTag />查看释义
            </button>
            <strong v-else>{{ definitions[note.word] }}</strong>
          </div>
        </div>
      </div>
      <div v-if="speechError || storageError" class="wharf-log" role="alert">
        {{
          speechError
            ? '当前浏览器无法朗读单词。'
            : '浏览器存储不可用，本次进度仅在离开页面前有效。'
        }}
      </div>
    </article>
  </main>
</template>
