<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { snap, type Snap } from '../../../src/motion/index'
import sun from './covers/sun.svg'
import blue from './covers/blue.svg'
import sand from './covers/sand.svg'
import loop from './covers/loop.svg'

const albums = [
  { title: 'Солнцеворот', artist: 'Тёплый ток', cover: sun, notes: [50, 57, 65, 69, 60, 65, 57, 62] },
  { title: 'Синяя даль', artist: 'Дрейф', cover: blue, notes: [42, 49, 56, 61, 64, 59, 54, 49] },
  { title: 'Песчинки', artist: 'Лёгкий шум', cover: sand, notes: [41, 53, 60, 64, 67, 57, 64, 60] },
  { title: 'Витки', artist: 'Петля', cover: loop, notes: [45, 52, 60, 64, 67, 72, 64, 55] },
]
const selected = ref(0)
const album = computed(() => albums[selected.value]!)
const expanded = ref(false)
const playing = ref(false)
const shelf = ref<HTMLElement>()
const panel = ref<HTMLElement>()
const handle = ref<HTMLButtonElement>()
const cover = ref<HTMLImageElement>()
const caption = ref<HTMLElement>()
const play = ref<HTMLButtonElement>()
let sheet: Snap | undefined
let audio: AudioContext | undefined

// Короткие мелодии звучат по нажатию. Сеть и аудиофайлы не нужны.
function toggleAudio() {
  if (audio) {
    if (playing.value) void audio.suspend()
    else void audio.resume()
    playing.value = !playing.value
    return
  }
  const ctx = audio = new AudioContext()
  void ctx.resume()
  playing.value = true
  const start = ctx.currentTime + .025
  const notes = album.value.notes
  for (let i = 0; i < 32; i++) {
    const at = start + i * .38
    const voice = ctx.createOscillator(), gain = ctx.createGain()
    voice.frequency.value = 440 * 2 ** ((notes[i % notes.length]! - 69) / 12)
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(.14, at + .015)
    gain.gain.exponentialRampToValueAtTime(.0001, at + 1.6)
    voice.connect(gain).connect(ctx.destination)
    voice.start(at)
    voice.stop(at + 1.6)
    if (i === 31) voice.onended = () => { if (ctx === audio) stop() }
  }
}

function stop() {
  void audio?.close()
  audio = undefined
  playing.value = false
}

function choose(index: number) {
  const resume = playing.value
  stop()
  selected.value = (index + albums.length) % albums.length
  if (resume) toggleAudio()
}

onMounted(() => {
  sheet = snap(handle.value!, [
    [panel.value!, { y: [526, 0] }],
    [cover.value!, { x: [160, 32], y: [-30, 55], scale: [60 / 316, 1] }],
    [caption.value!, { x: [24, 32], y: [40, 399], scale: [.735, 1] }],
    [play.value!, { x: [307, 157], y: [33, 490], scale: [48 / 66, 1] }],
    [shelf.value!, { scale: [1, .92] }],
  ], {
    onChange(open) {
      if (!open && panel.value!.querySelector('.skip:focus')) handle.value!.focus({ preventScroll: true })
      expanded.value = Boolean(open)
    },
  })
})
onUnmounted(() => {
  sheet?.dispose()
  stop()
})
</script>

<template>
  <div class="player" @keydown.esc="sheet?.to(0)">
    <div class="stage">
      <section ref="shelf" class="shelf" :inert="expanded" aria-label="Фонотека">
        <div class="head">Фонотека
          <svg aria-hidden="true" viewBox="0 0 28 28"><path d="M3 12v4M8.5 6v16M14 2v24M19.5 9v10M25 12v4"/></svg>
        </div>
        <button v-for="(track, i) of albums" :key="track.title" type="button" :aria-current="i === selected" @click="choose(i)">
          <img :src="track.cover" alt="" draggable="false">
          {{ track.title }}
        </button>
      </section>
      <section ref="panel" class="panel" aria-label="Плеер">
        <button ref="handle" class="handle" type="button" :aria-expanded="expanded"
          :aria-label="expanded ? 'Свернуть плеер' : 'Развернуть плеер'">
          <img ref="cover" :src="album.cover" alt="" draggable="false">
        </button>
        <div ref="caption" class="caption" aria-live="polite">{{ album.title }}<small>{{ album.artist }}</small></div>
        <button class="skip back" :inert="!expanded" type="button" aria-label="Предыдущий трек" @click="choose(selected - 1)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h3v16H5zM20 4 8 12l12 8Z"/></svg>
        </button>
        <button ref="play" class="play" type="button" :aria-label="playing ? 'Пауза' : 'Воспроизвести'" @click="toggleAudio">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="playing ? 'M6 4h4v16H6zm8 0h4v16h-4z' : 'M6 4Q6 1 9 3L21 10Q24 12 21 14L9 21Q6 23 6 20Z'"/></svg>
        </button>
        <button class="skip next" :inert="!expanded" type="button" aria-label="Следующий трек" @click="choose(selected + 1)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 4h3v16h-3zM4 4l12 8-12 8Z"/></svg>
        </button>
      </section>
    </div>
  </div>
</template>

<style scoped>
.player { container-type: inline-size; width: 100%; aspect-ratio: 380 / 636; position: relative; }
.stage {
  width: 380px; height: 636px; position: absolute; inset: 0; transform-origin: top left;
  transform: scale(calc(100cqw / 380px));
  border-radius: 33px; outline: 1px solid #1916091f;
  overflow: hidden; background: #232222; color: #242422; user-select: none; -webkit-user-select: none;
}
.shelf {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 19px 16px; align-content: start;
  height: 100%; padding: 27px 24px; background: #fff; transform-origin: 50% 40%; border-radius: 32px;
}
.head { display: flex; grid-column: span 2; justify-content: space-between; align-items: center;
  font-size: 26px; font-weight: 650; line-height: 34px; letter-spacing: -.04em; }
.head svg { width: 27px; stroke: currentColor; stroke-width: 2.5; stroke-linecap: round; }
button { font: inherit; color: inherit; cursor: pointer; }
button:focus-visible { outline: 3px solid #3475ff; outline-offset: 3px; }
.shelf button { text-align: left; font-size: 16px; line-height: 22px; font-weight: 550; border-radius: 12px; }
.shelf img { width: 100%; aspect-ratio: 1; border-radius: 12px; margin-bottom: 8px; }
.shelf button[aria-current=true]::after { content: ''; float: right; width: 7px; height: 7px;
  margin: 7px 3px; border-radius: 50%; background: currentColor; }
.shelf button:hover img { opacity: .9; }
.panel { position: absolute; inset: 0; background: #232222; color: #fff; border-radius: 31px; translate: 0 526px; }
.handle { position: absolute; inset: 0; width: 100%; height: 100%; cursor: grab; border-radius: 31px; }
.handle:active { cursor: grabbing; }
.handle:focus-visible { outline-offset: -6px; }
.handle::before { content: ''; position: absolute; top: 11px; left: 168px; background: #ffffff66; height: 4px; width: 44px; border-radius: 4px; }
.handle img, .caption, .play { position: absolute; top: 0; left: 0; transform-origin: top left; }
.handle img { width: 316px; aspect-ratio: 1; border-radius: 26px; translate: 160px -30px; scale: .19; }
.caption { pointer-events: none; font-size: 25px; line-height: 31px; font-weight: 600; letter-spacing: -.02em; translate: 24px 40px; scale: .735; }
.caption small { display: block; font-size: 18px; font-weight: 400; line-height: 25px; color: #c3c0bd; }
.play, .skip { display: grid; place-items: center; width: 66px; height: 66px; border-radius: 50%; }
.play { background: white; color: #1c1c1c; translate: 307px 33px; scale: .727; }
.play:hover { background: #eee; }
.skip { position: absolute; top: 490px; }
.skip:hover { background: #fff1; }
.back { left: 42px; }
.next { right: 42px; }
.panel svg { fill: currentColor; width: 30px; height: 30px; }
</style>
