'use strict';

const $ = (id) => document.getElementById(id);

const state = {
  ctx: null,
  original: null,      // AudioBuffer of the loaded song
  originalLufs: 0,
  result: null,        // { buffer, lufs, truePeak, reduction, preset }
  cache: new Map(),
  preset: null,
  mode: 'original',
  source: null,
  gain: null,
  playing: false,
  startedAt: 0,        // context time that matches offset 0
  offset: 0,
  fileName: '',
  job: 0,
  songId: 0,
  songLevels: null,    // band levels of the song
  reference: null,     // { name, levels, id }
  refRequest: 0,
  analysis: null,      // tells whether the song was already mastered
};

const isRemaster = () => ($('kind').value === 'auto'
  ? Boolean(state.analysis && state.analysis.mastered)
  : $('kind').value === 'remaster');

function humNote(noise, hum) {
  if (!noise.hum) return '';
  return hum
    ? ` Zumbido de ${hum.base} Hz: ${hum.tones.length} tono(s) atenuados.`
    : ' No detecté zumbido, así que no toqué nada por ese lado.';
}

function showKind() {
  const found = state.analysis;
  $('kind').options[0].textContent = found
    ? `Automático: ${found.mastered ? 'remasterizar' : 'masterizar'}` : 'Automático';
  if (!found) return '';
  if (!found.mastered) return 'Parece una mezcla sin masterizar.';
  return found.clipped > 2e-4
    ? 'Ya está masterizado y tiene picos recortados.'
    : 'Parece un tema ya masterizado.';
}

// ---------- Worker that runs the DSP off the main thread ----------

const dsp = createDSP();

function workerMain(api) {
  self.onmessage = ({ data }) => {
    try {
      const progress = (value, label) => self.postMessage({ progress: value, label });
      const result = api.master(data.channels, data.rate, data.preset, data.intensity, data.target, progress, data.remaster, data.noise);
      self.postMessage({ result }, result.channels.map((c) => c.buffer));
    } catch (error) {
      self.postMessage({ error: error.message });
    }
  };
}

const workerUrl = URL.createObjectURL(new Blob(
  [`(${workerMain})((${createDSP})());`], { type: 'text/javascript' }));
let worker = null;
let cancelWorker = () => {};

function runWorker(message, onProgress) {
  cancelWorker();   // a newer request replaces the previous one
  const current = new Worker(workerUrl);
  worker = current;
  return new Promise((resolve, reject) => {
    const finish = (fn, value) => {
      current.terminate();
      if (worker === current) worker = null;
      fn(value);
    };
    cancelWorker = () => finish(resolve, null);
    current.onmessage = ({ data }) => {
      if (data.error) finish(reject, new Error(data.error));
      else if (data.result) finish(resolve, data.result);
      else onProgress(data.progress, data.label);
    };
    current.onerror = (e) => finish(reject, new Error(e.message));
    current.postMessage(message);
  });
}

// ---------- Loading ----------

// Keep the sample rate of WAV files; other formats are decoded at 44.1 kHz
function wavSampleRate(bytes) {
  const view = new DataView(bytes);
  const tag = (o) => String.fromCharCode(...new Uint8Array(bytes, o, 4));
  if (view.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return 44100;
  for (let o = 12; o + 16 <= view.byteLength; o += 8 + view.getUint32(o + 4, true) + (view.getUint32(o + 4, true) & 1)) {
    if (tag(o) === 'fmt ') {
      const rate = view.getUint32(o + 12, true);
      return rate >= 8000 && rate <= 192000 ? rate : 44100;
    }
  }
  return 44100;
}

const channelsOf = (buffer) =>
  Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i));

async function decodeFile(file) {
  const bytes = await file.arrayBuffer();
  return new OfflineAudioContext(2, 1, wavSampleRate(bytes)).decodeAudioData(bytes);
}

async function loadReference(file) {
  const request = ++state.refRequest;
  $('refName').textContent = `Analizando ${file.name}…`;
  try {
    const buffer = await decodeFile(file);
    const levels = dsp.bandLevels(channelsOf(buffer), buffer.sampleRate);
    if (request !== state.refRequest) return;
    state.reference = { name: file.name, levels, id: request };
    // Results made with the previous reference are no longer valid
    for (const key of state.cache.keys()) if (key.startsWith('referencia')) state.cache.delete(key);
    $('refName').textContent = file.name;
    $('refName').title = file.name;
    $('refPick').textContent = 'Cambiar referencia';
    refresh();
    if (state.original) await choosePreset(REFERENCE_PRESET);
  } catch (error) {
    console.error(error);
    if (request !== state.refRequest) return;
    $('refName').textContent = state.reference
      ? `No pude leer ese archivo. Sigue ${state.reference.name}`
      : 'No pude leer ese archivo';
  }
}

async function loadFile(file) {
  stop();
  state.job++;
  const songId = ++state.songId;
  cancelWorker();
  $('player').hidden = false;
  setStatus(`Abriendo ${file.name}…`);
  try {
    const buffer = await decodeFile(file);
    if (songId !== state.songId) return;
    Object.assign(state, {
      original: buffer,
      originalLufs: dsp.loudness(channelsOf(buffer), buffer.sampleRate),
      songLevels: dsp.bandLevels(channelsOf(buffer), buffer.sampleRate),
      analysis: dsp.analyze(channelsOf(buffer), buffer.sampleRate),
      result: null,
      preset: null,
      mode: 'original',
      offset: 0,
      fileName: file.name.replace(/\.[^.]+$/, ''),
    });
    state.cache.clear();
    $('dropTitle').textContent = file.name;
    $('dropHint').textContent = 'Clic o arrastrá para cambiar de canción';
    setStatus(`${showKind()} Elegí un estilo.`);
    refresh();
  } catch (error) {
    console.error(error);
    setStatus('No pude leer ese archivo. Probá con WAV, MP3, FLAC o M4A.');
  }
}

// ---------- Mastering ----------

async function choosePreset(preset) {
  if (!state.original) return;
  if (preset.id === 'referencia' && !state.reference) return;
  const job = ++state.job;
  cancelWorker();
  state.preset = preset;
  const intensity = $('intensity').value / 100;
  const target = Number($('target').value);
  let settings = preset;
  let id = preset.id;
  if (preset.id === 'referencia') {
    settings = { ...preset, curve: dsp.matchCurve(state.songLevels, state.reference.levels) };
    id += state.reference.id;
  }
  const remaster = isRemaster();
  const noise = { hiss: $('hiss').value / 100, hum: $('hum').value / 100 };
  const key = `${id}|${intensity}|${target}|${remaster}|${noise.hiss}|${noise.hum}`;
  let result = state.cache.get(key);
  refresh();

  if (!result) {
    try {
      const rate = state.original.sampleRate;
      const raw = await runWorker(
        { channels: channelsOf(state.original), rate, preset: settings, intensity, target, remaster, noise },
        (value, label) => setStatus(`${preset.name}: ${label}… ${Math.round(value * 100)}%`));
      if (job !== state.job) return;
      const buffer = new AudioBuffer({ numberOfChannels: 2, length: raw.channels[0].length, sampleRate: rate });
      raw.channels.forEach((c, i) => buffer.copyToChannel(c, i));
      result = { buffer, lufs: raw.lufs, truePeak: raw.truePeak, reduction: raw.reduction, hum: raw.hum, preset };
      state.cache.set(key, result);
      // Each version of a song takes a lot of memory, so keep only a few
      if (state.cache.size > 4) state.cache.delete(state.cache.keys().next().value);
    } catch (error) {
      console.error(error);
      if (job === state.job) setStatus('Falló el proceso: ' + error.message);
      return;
    }
  }

  state.result = result;
  state.mode = 'master';
  const short = target - result.lufs > 0.8 ? ' No llegué al volumen pedido sin aplastar el tema.' : '';
  setStatus(`${preset.name} listo (${remaster ? 'remasterización' : 'masterización'}).${short}${humNote(noise, result.hum)}`);
  restartIfPlaying();
  refresh();
}

// ---------- Playback ----------

const currentBuffer = () =>
  state.mode === 'master' && state.result ? state.result.buffer : state.original;

const position = () => {
  const t = state.playing ? state.ctx.currentTime - state.startedAt : state.offset;
  return Math.max(0, Math.min(t, state.original ? state.original.duration : 0));
};

// Turn down whichever version is louder, so the comparison is fair and never clips
function playbackGain() {
  if (!$('match').checked || !state.result) return 1;
  const own = state.mode === 'master' ? state.result.lufs : state.originalLufs;
  const quietest = Math.min(state.result.lufs, state.originalLufs);
  return Number.isFinite(own - quietest) ? Math.pow(10, (quietest - own) / 20) : 1;
}

function play() {
  if (!state.original) return;
  state.ctx = state.ctx || new AudioContext();
  state.ctx.resume();
  if (state.offset >= state.original.duration - 0.05) state.offset = 0;
  const source = state.ctx.createBufferSource();
  const gain = state.ctx.createGain();
  source.buffer = currentBuffer();
  gain.gain.value = playbackGain();
  source.connect(gain).connect(state.ctx.destination);
  source.onended = () => {
    if (state.source !== source) return;
    stop();
    state.offset = 0;
    refresh();
  };
  source.start(0, state.offset);
  Object.assign(state, { source, gain, playing: true, startedAt: state.ctx.currentTime - state.offset });
  refresh();
  requestAnimationFrame(tick);
}

function stop() {
  if (!state.playing) return;
  state.offset = position();
  state.playing = false;
  const source = state.source;
  state.source = null;
  source.stop();
  refresh();
}

function restartIfPlaying() {
  if (!state.playing) return;
  stop();
  play();
}

function tick() {
  if (!state.playing) return;
  drawWave();
  requestAnimationFrame(tick);
}

// ---------- Screen ----------

const setStatus = (text) => { $('status').textContent = text; };
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const num = (v) => (Number.isFinite(v) ? v.toFixed(1) : '—');

function drawWave() {
  const canvas = $('wave');
  const width = canvas.clientWidth;
  if (!width || !state.original) return;
  if (canvas.width !== width) canvas.width = width;
  const g = canvas.getContext('2d');
  const h = canvas.height;
  const buffer = currentBuffer();
  const data = buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(data.length / width));
  const head = position() / state.original.duration * width;
  const color = state.mode === 'master' && state.result ? state.result.preset.color : '#c3c8d6';
  g.clearRect(0, 0, width, h);
  for (let x = 0; x < width; x++) {
    let max = 0;
    for (let i = x * step; i < (x + 1) * step && i < data.length; i += 8) max = Math.max(max, Math.abs(data[i]));
    const height = Math.max(1, Math.min(1, max) * h);
    g.fillStyle = x < head ? color : '#4a5061';
    g.fillRect(x, (h - height) / 2, 1, height);
  }
  $('time').textContent = `${clock(position())} / ${clock(state.original.duration)}`;
}

function refresh() {
  for (const card of $('presets').children) {
    // Without a reference, its card opens the file picker, so it stays enabled
    card.disabled = !state.original && !(card.dataset.id === 'referencia' && !state.reference);
    card.classList.toggle('active', state.preset !== null && card.dataset.id === state.preset.id);
  }
  for (const button of $('ab').children) {
    button.classList.toggle('on', button.dataset.mode === state.mode);
    button.disabled = button.dataset.mode === 'master' && !state.result;
  }
  $('play').textContent = state.playing ? '❚❚ Pausa' : '▶ Reproducir';
  $('play').disabled = !state.original;
  $('download').disabled = !state.result;
  const r = state.result;
  $('stats').textContent = r
    ? `Original ${num(state.originalLufs)} LUFS → Master ${num(r.lufs)} LUFS · pico ${num(r.truePeak)} dBTP · limitador ${num(r.reduction)} dB`
    : '';
  drawReferenceCurve();
  drawWave();
}

const curveSvg = (points, color) => `<svg viewBox="0 0 200 70" preserveAspectRatio="none" aria-hidden="true">
    <line x1="0" y1="35" x2="200" y2="35" stroke="#2b303c" stroke-dasharray="3 4"/>
    <polyline points="${points.join(' ')}" fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round"/>
  </svg>`;

// The reference card shows the correction for the loaded song (flat until there is one)
function drawReferenceCurve() {
  const gains = state.songLevels && state.reference
    ? dsp.matchCurve(state.songLevels, state.reference.levels)
    : dsp.BANDS.map(() => 0);
  const points = gains.map((db, i) =>
    `${(i * 200 / (gains.length - 1)).toFixed(1)},${(35 - db * 4).toFixed(1)}`);
  const card = $('presets').querySelector('[data-id="referencia"]');
  card.querySelector('svg').outerHTML = curveSvg(points, REFERENCE_PRESET.color);
}

// Each card shows the real EQ curve of its style
function curve(preset) {
  const rate = 48000;
  const filters = preset.eq.map((b) => dsp.design(b.type, rate, b.freq, b.q, b.gain));
  const points = [];
  for (let x = 0; x <= 200; x += 4) {
    const w = 2 * Math.PI * 25 * Math.pow(16000 / 25, x / 200) / rate;
    let db = 0;
    for (const [b0, b1, b2, a1, a2] of filters) {
      const power = (p0, p1, p2) => (p0 + p1 * Math.cos(w) + p2 * Math.cos(2 * w)) ** 2
        + (p1 * Math.sin(w) + p2 * Math.sin(2 * w)) ** 2;
      db += 10 * Math.log10(power(b0, b1, b2) / power(1, a1, a2));
    }
    points.push(`${x},${(35 - db * 6).toFixed(1)}`);
  }
  return curveSvg(points, preset.color);
}

for (const preset of [...PRESETS, REFERENCE_PRESET]) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'preset';
  card.dataset.id = preset.id;
  card.style.setProperty('--accent', preset.color);
  card.innerHTML = `<div class="tags">${preset.tags.map((t) => `<span>${t}</span>`).join('')}</div>
    ${curve(preset)}<strong>${preset.name}</strong><span class="desc">${preset.desc}</span>`;
  card.onclick = () => {
    if (preset.id === 'referencia' && !state.reference) $('refFile').click();
    else choosePreset(preset);
  };
  $('presets').appendChild(card);
}

// ---------- Export ----------

function encodeWav(buffer, bits) {
  const channels = channelsOf(buffer);
  const bytes = bits / 8;
  const size = buffer.length * channels.length * bytes;
  const view = new DataView(new ArrayBuffer(44 + size));
  const text = (o, s) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + size, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true); view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * channels.length * bytes, true);
  view.setUint16(32, channels.length * bytes, true); view.setUint16(34, bits, true);
  text(36, 'data'); view.setUint32(40, size, true);
  const max = 2 ** (bits - 1) - 1;
  let o = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (const ch of channels) {
      // TPDF dither hides the rounding noise of 16-bit files
      const dither = bits === 16 ? Math.random() - Math.random() : 0;
      const v = Math.max(-max - 1, Math.min(max, Math.round(ch[i] * max + dither)));
      if (bits === 16) view.setInt16(o, v, true);
      else {
        view.setUint8(o, v & 255);
        view.setUint8(o + 1, (v >> 8) & 255);
        view.setUint8(o + 2, (v >> 16) & 255);
      }
      o += bytes;
    }
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}

// ---------- Events ----------

$('file').onchange = (e) => { if (e.target.files[0]) loadFile(e.target.files[0]); e.target.value = ''; };

$('refPick').onclick = () => $('refFile').click();
$('refFile').onchange = (e) => { if (e.target.files[0]) loadReference(e.target.files[0]); e.target.value = ''; };

const drop = $('drop');
window.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('over'); });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  if (e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]);
});

$('play').onclick = () => (state.playing ? stop() : play());

function setMode(mode) {
  if (mode === 'master' && !state.result) return;
  state.mode = mode;
  restartIfPlaying();
  refresh();
}
for (const button of $('ab').children) button.onclick = () => setMode(button.dataset.mode);

$('match').onchange = () => { if (state.gain) state.gain.gain.value = playbackGain(); };

$('wave').onclick = (e) => {
  if (!state.original) return;
  const wasPlaying = state.playing;
  stop();
  state.offset = e.offsetX / $('wave').clientWidth * state.original.duration;
  if (wasPlaying) play();
  else drawWave();
};

$('intensity').oninput = () => { $('intensityOut').textContent = $('intensity').value + '%'; };
for (const id of ['hiss', 'hum']) {
  $(id).oninput = () => { $(`${id}Out`).textContent = Number($(id).value) ? `${$(id).value}%` : 'No'; };
}
for (const id of ['intensity', 'target', 'kind', 'hiss', 'hum']) {
  $(id).onchange = () => { if (state.preset) choosePreset(state.preset); };
}

$('download').onclick = () => {
  if (!state.result) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(encodeWav(state.result.buffer, Number($('bits').value)));
  link.download = `${state.fileName} - ${state.result.preset.name}.wav`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
};

document.addEventListener('keydown', (e) => {
  if (/INPUT|SELECT|BUTTON/.test(e.target.tagName) || !state.original) return;
  if (e.code === 'Space') { e.preventDefault(); $('play').click(); }
  if (e.code === 'KeyB') setMode(state.mode === 'master' ? 'original' : 'master');
});

window.addEventListener('resize', drawWave);
refresh();
