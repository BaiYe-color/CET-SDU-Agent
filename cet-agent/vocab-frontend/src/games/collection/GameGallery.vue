<script setup lang="ts">
import { computed, ref } from 'vue'
import { TopRight, Trophy, RefreshRight, Check } from '@element-plus/icons-vue'
import type { Book } from '@/composables/vocabSession'
import { readJourney } from '../fogHarbor/journey'
import { chapterCount } from '../fogHarbor/missions'
import { library, difficulties, settings } from './catalog'
import { libraryProgress, passedCount } from './progress'
import StoryArt from './StoryArt.vue'
const props = defineProps<{ book: Book }>()
const summary = libraryProgress(props.book, library)
const wharf = readJourney(props.book)
const filter = ref(0)
const rows = computed(() =>
  summary.games.filter(({ game }) => !filter.value || game.difficulty === filter.value)
)
const featured = summary.recent
const link = (id: string) => '#/games/' + id
const featuredGame = featured?.game ?? library[0]
function randomGame() {
  const remaining = summary.games.filter((g) => !g.run?.completed)
  const pool = remaining.length ? remaining : summary.games
  window.location.hash = link(pool[Math.floor(Math.random() * pool.length)].game.id)
}
</script>
<template>
  <main class="atlas-home">
    <section class="atlas-cover">
      <StoryArt id="atlas" />
      <div>
        <span class="atlas-eyebrow">CET-{{ book === 'cet4' ? 4 : 6 }} / STORY ARCADE</span>
        <h1>故事游戏厅</h1>
        <a :href="link(featuredGame.id)">
          {{ featured?.run ? (featured.run.ending ? '回顾' : '继续') : '出发' }} · {{ featuredGame.title }}
        </a>
      </div>
    </section>
    <section class="atlas-shelf">
      <header>
        <div class="atlas-filters" role="group" aria-label="筛选游戏难度">
          <button
            v-for="(text, id) in difficulties"
            :key="id"
            :aria-pressed="id === filter"
            @click="filter = id"
          >
            {{ text }}
          </button>
        </div>
        <span class="atlas-awards"
          ><Trophy />已收集 {{ summary.finished }} / {{ library.length }} 枚纪念章</span
        >
      </header>
      <div class="atlas-grid">
        <a
          v-for="{ game, run } in rows"
          :href="link(game.id)"
          :key="game.id"
          class="atlas-game"
          :style="{ '--accent': settings[game.id].color }"
        >
          <div class="atlas-poster">
            <StoryArt :id="game.id" :step="run?.current" :total="game.stages.length" />
            <span>{{ difficulties[game.difficulty] }} · {{ run?.ending ? '已通关' : run ? '第 ' + (run.current + 1) + ' 关' : game.stages.length + ' 关' }}</span>
            <strong v-if="run?.completed"><Check />{{ settings[game.id].prize }}</strong>
          </div>
          <div class="atlas-body">
            <div class="atlas-card-title">
              <h2>{{ game.title }}</h2>
              <TopRight aria-hidden="true" />
            </div>
            <p>{{ game.intro }}</p>
            <div v-if="run" class="atlas-meter">
              <i :style="{ width: (100 * passedCount(run)) / run.total + '%' }" />
            </div>
          </div>
        </a>
        <a
          v-if="filter === 0 || filter === 2"
          href="#/games/harbor"
          class="atlas-game atlas-original"
        >
          <div class="atlas-poster">
            <StoryArt id="harbor" /><span>经典 · {{ wharf?.page === 'final' ? '已通关' : wharf ? '第 ' + wharf.round + ' 轮' : chapterCount * 2 + ' 关' }}</span>
          </div>
          <div class="atlas-body">
            <div class="atlas-card-title">
              <h2>雾港音乐节</h2>
              <TopRight aria-hidden="true" />
            </div>
            <p>找回小提琴手丢失的乐谱，接通神秘电台，赶上通往音乐节的末班渡轮。</p>
          </div>
        </a>
        <div class="atlas-random" v-if="filter === 0">
          <h2>今天去哪儿？</h2>
          <button @click="randomGame"><RefreshRight />随机出发</button>
        </div>
      </div>
    </section>
  </main>
</template>
