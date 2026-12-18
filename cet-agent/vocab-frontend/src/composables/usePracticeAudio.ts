import { onBeforeUnmount, ref, shallowRef } from 'vue'

type Area = 'reference' | 'input' | 'learner' | 'comparison' | 'synthesis'

export function usePracticeAudio(allowed: () => boolean, warn: (text: string) => void) {
  const player = shallowRef<HTMLAudioElement | null>(null)
  const area = ref<Area | ''>('')
  const position = ref(0)
  const rate = ref(1)
  let request = 0
  let frame = 0
  let until: number | undefined

  function stop() {
    request++
    cancelAnimationFrame(frame)
    player.value?.pause()
    area.value = ''
    position.value = 0
    until = undefined
  }

  function detach() {
    stop()
    if (player.value) {
      player.value.removeAttribute('src')
      player.value.load()
    }
  }

  function tick() {
    const audio = player.value
    cancelAnimationFrame(frame)
    if (!audio || !area.value) return
    if (audio.ended || audio.paused || (until != null && audio.currentTime >= until)) {
      stop()
      return
    }
    position.value = audio.currentTime
    frame = requestAnimationFrame(tick)
  }

  async function play(source: string, key: Area, from = 0, to?: number, speed = 1) {
    const audio = player.value
    if (!allowed() || !source || !audio) return
    const url = new URL(source, document.baseURI).href
    stop()
    const ticket = request
    area.value = key
    until = to
    rate.value = speed
    audio.dataset.replay = key
    warn('')
    try {
      if (audio.src !== url) {
        audio.src = url
        audio.load()
      }
      audio.playbackRate = speed
      audio.currentTime = Math.max(0, from)
      await audio.play()
      if (ticket === request) tick()
    } catch {
      if (ticket !== request) return
      stop()
      warn('这段音频暂时无法播放，请检查音频文件或重新加载。')
    }
  }

  onBeforeUnmount(detach)
  return { player, area, position, rate, stop, detach, tick, play }
}
