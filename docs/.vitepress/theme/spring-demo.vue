<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { animate, type Playback } from '../../../src/motion/index';
import { springCSS } from '../../../src/compositor/css';

const response = ref(420);
const bounce = ref(0.2);
const spring = computed(() => ({ response: response.value, bounce: bounce.value }));
const timing = computed(() => springCSS(spring.value));
const css = ref(false);
const code = computed(() => css.value
  ? `transition: transform ${timing.value};`
  : `import { animate } from '@labpics/motion'\n\nanimate('.card', { x: 120 }, {\n  spring: { response: ${response.value}, bounce: ${bounce.value} },\n})`);

const periods = ['День', 'Неделя', 'Год'];
const selected = ref(0);
const indicator = ref<HTMLElement>();
let playback: Playback | undefined;
function move(index: number) {
  selected.value = index;
  const bar = indicator.value!;
  playback = animate(bar, { x: index * bar.offsetWidth }, { spring: spring.value });
}
onUnmounted(() => playback?.stop());

const message = ref('');
watch(code, () => { message.value = ''; });
async function copy() {
  const text = code.value;
  try {
    await navigator.clipboard.writeText(text);
    if (text === code.value) message.value = 'Скопировано';
  } catch {
    message.value = 'Выделите код и скопируйте вручную.';
  }
}
</script>

<template>
  <div class="spring-demo">
    Нажмите «Год», а на полпути — «Неделя». Подсветка развернётся с текущей скоростью.
    <div class="periods">
      <span ref="indicator" aria-hidden="true"></span>
      <button v-for="(period, i) in periods" :key="period" :aria-pressed="selected === i" @click="move(i)">{{ period }}</button>
    </div>
    <div class="sliders">
      <label>Период · response <b>{{ response }} мс</b>
        <input v-model.number="response" type="range" min="100" max="1000" step="10" :aria-valuetext="`${response} мс`" @change="move(selected === 0 ? 2 : 0)">
      </label>
      <label>Отскок · bounce <b>{{ bounce }}</b>
        <input v-model.number="bounce" type="range" min="0" max="0.8" step="0.05" @change="move(selected === 0 ? 2 : 0)">
      </label>
    </div>
    <div class="formats">
      <button :aria-pressed="!css" @click="css = false">JavaScript</button>
      <button :aria-pressed="css" @click="css = true">CSS</button>
      <button class="copy-code" @click="copy">Копировать</button>
    </div>
    <pre><code>{{ code }}</code></pre>
    <div role="status">{{ message }}</div>
    <div v-if="css">Переход из покоя — {{ timing.split('ms')[0] }} мс. Для смены цели с сохранением скорости используйте JavaScript.</div>
  </div>
</template>

<style scoped>
.spring-demo { font-size: 14px; font-variant-numeric: tabular-nums; }
.periods, .formats { display: flex; align-items: center; }
.periods { position: relative; margin: 24px auto; width: min(100%, 312px); background: var(--vp-c-bg-soft); border-radius: 12px; overflow: hidden; }
.periods span { position: absolute; width: 33.3333%; inset: 0 auto 0 0; border-radius: inherit; background: var(--vp-c-brand-soft); border-bottom: 3px solid var(--vp-c-brand-1); }
.periods button { position: relative; flex: 1; outline-offset: -3px; border-radius: inherit; }
button { min-height: 44px; color: var(--vp-c-text-2); font-weight: 600; }
button[aria-pressed=true], button:hover, .copy-code { color: var(--vp-c-brand-1); }
.sliders { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 8px 32px; }
b { float: right; }
input { display: block; width: 100%; height: 40px; margin: 0; accent-color: var(--vp-c-brand-1); cursor: pointer; }
.formats { gap: 16px; }
.formats [aria-pressed=true] { box-shadow: inset 0 -2px; }
.copy-code { margin-left: auto; }
.spring-demo pre { background: var(--vp-c-bg-soft); padding: 16px; border-radius: 12px; max-height: 12rem; overflow: auto; }
.spring-demo pre code { white-space: pre-wrap; overflow-wrap: anywhere; user-select: all; }
</style>
