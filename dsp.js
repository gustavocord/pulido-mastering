// Mastering engine. Everything lives inside createDSP() so that app.js can ship it
// to a Web Worker as source text (this also works when the page is opened from disk).
function createDSP() {
  'use strict';

  const db2lin = (db) => Math.pow(10, db / 20);
  const lin2db = (x) => 20 * Math.log10(Math.max(x, 1e-12));

  const CEILING_DB = -1;

  // ---------- Biquad filters (RBJ cookbook) ----------

  function design(type, fs, freq, q, gainDb = 0) {
    const w = 2 * Math.PI * Math.min(freq, fs * 0.45) / fs;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    const A = Math.pow(10, gainDb / 40);
    const s = 2 * Math.sqrt(A) * alpha;
    let b0, b1, b2, a0, a1, a2;
    if (type === 'lowpass') {
      b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = b0;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
    } else if (type === 'highpass') {
      b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = b0;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
    } else if (type === 'peak') {
      b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A;
    } else if (type === 'lowshelf') {
      b0 = A * (A + 1 - (A - 1) * cos + s);
      b1 = 2 * A * (A - 1 - (A + 1) * cos);
      b2 = A * (A + 1 - (A - 1) * cos - s);
      a0 = A + 1 + (A - 1) * cos + s;
      a1 = -2 * (A - 1 + (A + 1) * cos);
      a2 = A + 1 + (A - 1) * cos - s;
    } else if (type === 'highshelf') {
      b0 = A * (A + 1 + (A - 1) * cos + s);
      b1 = -2 * A * (A - 1 + (A + 1) * cos);
      b2 = A * (A + 1 + (A - 1) * cos - s);
      a0 = A + 1 - (A - 1) * cos + s;
      a1 = 2 * (A - 1 - (A + 1) * cos);
      a2 = A + 1 - (A - 1) * cos - s;
    } else {
      throw new Error('Unknown filter type: ' + type);
    }
    return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
  }

  function biquad(x, [b0, b1, b2, a1, a2], out = new Float32Array(x.length)) {
    let z1 = 0, z2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      const y = b0 * v + z1;
      z1 = b1 * v - a1 * y + z2;
      z2 = b2 * v - a2 * y;
      out[i] = y;
    }
    return out;
  }

  // ---------- Loudness (ITU-R BS.1770 integrated, gated) ----------

  function kWeighting(fs) {
    let K = Math.tan(Math.PI * 1681.974450955533 / fs);
    let Q = 0.7071752369554196;
    const Vh = Math.pow(10, 3.999843853973347 / 20);
    const Vb = Math.pow(Vh, 0.4996667741545416);
    let a0 = 1 + K / Q + K * K;
    const shelf = [
      (Vh + Vb * K / Q + K * K) / a0,
      2 * (K * K - Vh) / a0,
      (Vh - Vb * K / Q + K * K) / a0,
      2 * (K * K - 1) / a0,
      (1 - K / Q + K * K) / a0,
    ];
    K = Math.tan(Math.PI * 38.13547087602444 / fs);
    Q = 0.5003270373238773;
    a0 = 1 + K / Q + K * K;
    const highpass = [1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0];
    return [shelf, highpass];
  }

  function loudness(channels, fs) {
    const [shelf, highpass] = kWeighting(fs);
    const step = Math.round(fs * 0.1);
    const steps = Math.floor(channels[0].length / step);
    const energy = new Float64Array(Math.max(steps, 1));
    for (const ch of channels) {
      const y = biquad(biquad(ch, shelf), highpass);
      for (let s = 0; s < energy.length; s++) {
        let sum = 0;
        const end = Math.min((s + 1) * step, y.length);
        for (let i = s * step; i < end; i++) sum += y[i] * y[i];
        energy[s] += sum / step;
      }
    }
    // 400 ms blocks with 75 % overlap
    const size = Math.min(4, energy.length);
    const blocks = [];
    for (let s = 0; s + size <= energy.length; s++) {
      let sum = 0;
      for (let k = 0; k < size; k++) sum += energy[s + k];
      blocks.push(sum / size);
    }
    const toLufs = (e) => -0.691 + 10 * Math.log10(e + 1e-20);
    const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
    const audible = blocks.filter((e) => toLufs(e) > -70);
    if (!audible.length) return -Infinity;
    const gate = toLufs(mean(audible)) - 10;
    return toLufs(mean(audible.filter((e) => toLufs(e) > gate)));
  }

  // ---------- Inter-sample peaks ----------

  // Three fractional-delay filters that estimate the signal between two samples (4x)
  const PHASES = [0.25, 0.5, 0.75].map((frac) => {
    const taps = new Float64Array(12);
    let sum = 0;
    for (let k = 0; k < 12; k++) {
      const t = k - 5 - frac;
      const window = 0.5 + 0.5 * Math.cos(Math.PI * t / 6.5);
      taps[k] = Math.sin(Math.PI * t) / (Math.PI * t) * window;
      sum += taps[k];
    }
    return taps.map((v) => v / sum);
  });

  function peakEnvelope(channels) {
    const n = channels[0].length;
    const peak = new Float32Array(n);
    for (const ch of channels) {
      for (let i = 0; i < n; i++) {
        let p = Math.abs(ch[i]);
        if (i >= 5 && i + 6 < n) {
          for (const taps of PHASES) {
            let v = 0;
            for (let k = 0; k < 12; k++) v += taps[k] * ch[i - 5 + k];
            v = Math.abs(v);
            if (v > p) p = v;
          }
        }
        if (p > peak[i]) peak[i] = p;
        if (i + 1 < n && p > peak[i + 1]) peak[i + 1] = p;
      }
    }
    return peak;
  }

  function truePeakDb(channels) {
    let max = 0;
    for (const p of peakEnvelope(channels)) if (p > max) max = p;
    return lin2db(max);
  }

  // ---------- Look-ahead limiter ----------

  // Returns the gain curve that keeps (peak * drive) under the ceiling
  function limiterGain(peak, drive, fs) {
    const n = peak.length;
    const look = Math.max(1, Math.round(fs * 0.005));
    const ceil = db2lin(CEILING_DB);
    const need = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = peak[i] * drive;
      need[i] = p > ceil ? ceil / p : 1;
    }
    // Minimum over the next `look` samples (monotonic queue, right to left)
    const ahead = new Float32Array(n);
    const queue = new Int32Array(n);
    let head = 0, tail = 0;
    for (let i = n - 1; i >= 0; i--) {
      while (tail > head && need[queue[tail - 1]] >= need[i]) tail--;
      queue[tail++] = i;
      while (queue[head] > i + look) head++;
      ahead[i] = need[queue[head]];
    }
    // Slow release, then average for a click-free attack
    const release = 1 - Math.exp(-1 / (fs * 0.12));
    let g = 1;
    for (let i = 0; i < n; i++) {
      g = Math.min(ahead[i], g + (1 - g) * release);
      ahead[i] = g;
    }
    const gain = new Float32Array(n);
    let sum = ahead[0] * look;
    for (let i = 0; i < n; i++) {
      sum += ahead[i] - (i >= look ? ahead[i - look] : ahead[0]);
      gain[i] = Math.min(1, sum / look);
    }
    return gain;
  }

  // Push the level up to the target loudness without passing the ceiling
  function finalize(channels, fs, targetLufs) {
    const peak = peakEnvelope(channels);
    let gainDb = targetLufs - loudness(channels, fs);
    if (!Number.isFinite(gainDb)) gainDb = 0;
    let out, lufs, reduction;
    for (let pass = 0; pass < 4; pass++) {
      const drive = db2lin(gainDb);
      const gain = limiterGain(peak, drive, fs);
      let min = 1;
      out = channels.map((ch) => {
        const y = new Float32Array(ch.length);
        for (let i = 0; i < ch.length; i++) y[i] = ch[i] * drive * gain[i];
        return y;
      });
      for (const g of gain) if (g < min) min = g;
      reduction = -lin2db(min);
      lufs = loudness(out, fs);
      const missing = targetLufs - lufs;
      // Stop before the limiter starts to crush the material
      if (!Number.isFinite(missing) || Math.abs(missing) < 0.3 || reduction > 9) break;
      gainDb += missing;
    }
    return { channels: out, lufs, reduction };
  }

  // ---------- Three-band compressor ----------

  const BUTTER = Math.SQRT1_2;

  function lr4(x, type, fs, freq) {
    const c = design(type, fs, freq, BUTTER);
    return biquad(biquad(x, c), c);
  }

  function add(a, b) {
    const out = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = a[i] + b[i];
    return out;
  }

  // Linkwitz-Riley split whose bands add back to a flat response
  function split(x, fs) {
    const f1 = 160, f2 = 4000;
    const low = lr4(x, 'lowpass', fs, f1);
    const rest = lr4(x, 'highpass', fs, f1);
    return [
      add(lr4(low, 'lowpass', fs, f2), lr4(low, 'highpass', fs, f2)),
      lr4(rest, 'lowpass', fs, f2),
      lr4(rest, 'highpass', fs, f2),
    ];
  }

  // Stereo-linked soft-knee compressor, works in place
  function compress(channels, fs, { threshold, ratio, attack, release }) {
    const knee = 6;
    const rms = 1 - Math.exp(-1 / (fs * 0.01));
    const att = 1 - Math.exp(-1 / (fs * attack));
    const rel = 1 - Math.exp(-1 / (fs * release));
    const [l, r] = channels;
    let power = 0, reduction = 0, gain = 1;
    for (let i = 0; i < l.length; i++) {
      power += ((l[i] * l[i] + r[i] * r[i]) / 2 - power) * rms;
      // The level detector changes slowly, so the gain is refreshed every 8 samples
      if ((i & 7) === 0) {
        const over = 10 * Math.log10(power + 1e-20) - threshold;
        let target = 0;
        if (over > knee / 2) target = over * (1 - 1 / ratio);
        else if (over > -knee / 2) target = (1 - 1 / ratio) * (over + knee / 2) ** 2 / (2 * knee);
        const k = target > reduction ? att : rel;
        reduction += (target - reduction) * (1 - (1 - k) ** 8);
        gain = db2lin(-reduction);
      }
      l[i] *= gain;
      r[i] *= gain;
    }
  }

  // ---------- Saturation, 2x oversampled to limit aliasing ----------

  // Half-band low-pass: odd taps only, the centre tap is 0.5
  const HALF = 8;
  const HB = (() => {
    const taps = new Float64Array(HALF);
    let sum = 0;
    for (let k = 0; k < HALF; k++) {
      const n = 2 * k + 1;
      const window = 0.5 + 0.5 * Math.cos(Math.PI * n / (2 * HALF + 1));
      taps[k] = Math.sin(Math.PI * n / 2) / (Math.PI * n) * window;
      sum += taps[k];
    }
    return taps.map((v) => v * 0.25 / sum);
  })();

  function saturate(x, drive, mix) {
    if (mix <= 0) return x;
    const n = x.length;
    const up = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      up[2 * i] = x[i];
      let v = 0;
      for (let k = 0; k < HALF; k++) {
        v += HB[k] * ((i - k >= 0 ? x[i - k] : 0) + (i + 1 + k < n ? x[i + 1 + k] : 0));
      }
      up[2 * i + 1] = 2 * v;
    }
    for (let i = 0; i < up.length; i++) {
      up[i] += (Math.tanh(drive * up[i]) / drive - up[i]) * mix;
    }
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const c = 2 * i;
      let v = 0.5 * up[c];
      for (let k = 0; k < HALF; k++) {
        const d = 2 * k + 1;
        v += HB[k] * ((c - d >= 0 ? up[c - d] : 0) + (c + d < up.length ? up[c + d] : 0));
      }
      out[i] = v;
    }
    return out;
  }

  // ---------- Stereo image and ambience ----------

  function widen([l, r], fs, width) {
    const n = l.length;
    const mid = new Float32Array(n);
    const side = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      mid[i] = (l[i] + r[i]) / 2;
      side[i] = (l[i] - r[i]) / 2;
    }
    // High-pass on the side signal keeps the bass in mono
    const s = biquad(side, design('highpass', fs, 120, BUTTER));
    for (let i = 0; i < n; i++) {
      l[i] = mid[i] + s[i] * width;
      r[i] = mid[i] - s[i] * width;
    }
  }

  function reverb(channels, fs, mix) {
    if (mix <= 0) return;
    const [l, r] = channels;
    const n = l.length;
    const input = new Float32Array(n);
    for (let i = 0; i < n; i++) input[i] = (l[i] + r[i]) / 2;
    const send = biquad(input, design('highpass', fs, 300, BUTTER));
    channels.forEach((ch, side) => {
      const wet = new Float32Array(n);
      for (const ms of [29.7, 37.1, 41.1, 43.7]) {
        const buf = new Float32Array(Math.round(fs * (ms + side * 1.3) / 1000));
        let pos = 0, damp = 0;
        for (let i = 0; i < n; i++) {
          const out = buf[pos];
          damp += (out - damp) * 0.6;
          buf[pos] = send[i] + damp * 0.78;
          wet[i] += out / 4;
          if (++pos === buf.length) pos = 0;
        }
      }
      for (const ms of [5.0, 1.7]) {
        const buf = new Float32Array(Math.round(fs * (ms + side * 0.2) / 1000));
        let pos = 0;
        for (let i = 0; i < n; i++) {
          const delayed = buf[pos];
          const v = wet[i] + delayed * 0.5;
          buf[pos] = v;
          wet[i] = delayed - v * 0.5;
          if (++pos === buf.length) pos = 0;
        }
      }
      for (let i = 0; i < n; i++) ch[i] += wet[i] * mix;
    });
  }

  // ---------- Reference matching ----------

  // In-place radix-2 FFT
  function fft(re, im, inverse = false) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j |= bit;
      if (i < j) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let len = 2; len <= n; len *= 2) {
      const angle = (inverse ? 2 : -2) * Math.PI / len;
      const wr = Math.cos(angle), wi = Math.sin(angle);
      for (let start = 0; start < n; start += len) {
        let cr = 1, ci = 0;
        for (let a = start, b = start + len / 2; b < start + len; a++, b++) {
          const tr = re[b] * cr - im[b] * ci;
          const ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
          const next = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = next;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  // Third-octave band centres, about 40 Hz to 16 kHz
  const BANDS = Array.from({ length: 27 }, (_, i) => 1000 * 2 ** ((i - 14) / 3));
  const MAX_MATCH_DB = 8;

  // Average level in dB of each band; null where the file cannot hold that frequency
  function bandLevels(channels, fs) {
    const size = fs > 50000 ? 16384 : 8192;
    const power = new Float64Array(size / 2 + 1);
    const re = new Float64Array(size), im = new Float64Array(size);
    for (const ch of channels) {
      for (let start = 0; start === 0 || start + size <= ch.length; start += size / 2) {
        for (let i = 0; i < size; i++) {
          const window = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size);
          re[i] = (ch[start + i] || 0) * window;
          im[i] = 0;
        }
        fft(re, im);
        for (let k = 0; k < power.length; k++) power[k] += re[k] * re[k] + im[k] * im[k];
      }
    }
    return BANDS.map((centre) => {
      if (centre > fs * 0.45) return null;
      const from = Math.ceil(centre * 2 ** (-1 / 6) * size / fs);
      const to = Math.max(from + 1, Math.ceil(centre * 2 ** (1 / 6) * size / fs));
      let sum = 0;
      for (let k = from; k < to; k++) sum += power[k];
      return 10 * Math.log10(sum / (to - from) + 1e-20);
    });
  }

  // EQ gain per band that moves the tonal balance of the song towards the reference
  function matchCurve(song, reference) {
    const shared = BANDS.map((_, i) => i).filter((i) => song[i] !== null && reference[i] !== null);
    const mean = (levels) => shared.reduce((a, i) => a + levels[i], 0) / shared.length;
    const songMean = mean(song), refMean = mean(reference);
    const diff = BANDS.map((_, i) =>
      (shared.includes(i) ? (reference[i] - refMean) - (song[i] - songMean) : 0));
    return diff.map((v, i) => {
      const smooth = 0.25 * diff[Math.max(0, i - 1)] + 0.5 * v + 0.25 * diff[Math.min(diff.length - 1, i + 1)];
      return Math.max(-MAX_MATCH_DB, Math.min(MAX_MATCH_DB, smooth));
    });
  }

  // Linear-phase FIR that follows the band gains, interpolated on a log frequency axis
  function curveFilter(gains, fs) {
    const size = 32768, taps = 8191, half = (taps - 1) / 2;
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let k = 0; k <= size / 2; k++) {
      const freq = Math.max(k * fs / size, 1);
      const pos = Math.max(0, Math.min(BANDS.length - 1, 3 * Math.log2(freq / BANDS[0])));
      const i = Math.floor(pos), j = Math.min(i + 1, BANDS.length - 1);
      re[k] = db2lin(gains[i] + (gains[j] - gains[i]) * (pos - i));
      if (k > 0 && k < size / 2) re[size - k] = re[k];
    }
    fft(re, im, true);
    const fir = new Float64Array(taps);
    for (let n = 0; n < taps; n++) {
      const window = 0.5 - 0.5 * Math.cos(2 * Math.PI * (n + 1) / (taps + 1));
      fir[n] = re[(n - half + size) % size] * window;
    }
    return fir;
  }

  // Overlap-add convolution that keeps the length and removes the filter delay
  function convolve(x, fir) {
    const size = 32768, block = size - fir.length + 1, delay = (fir.length - 1) / 2;
    const hr = new Float64Array(size), hi = new Float64Array(size);
    hr.set(fir);
    fft(hr, hi);
    const re = new Float64Array(size), im = new Float64Array(size);
    const out = new Float32Array(x.length);
    for (let start = 0; start < x.length; start += block) {
      re.fill(0);
      im.fill(0);
      for (let i = 0; i < block && start + i < x.length; i++) re[i] = x[start + i];
      fft(re, im);
      for (let k = 0; k < size; k++) {
        const r = re[k] * hr[k] - im[k] * hi[k];
        im[k] = re[k] * hi[k] + im[k] * hr[k];
        re[k] = r;
      }
      fft(re, im, true);
      for (let i = 0; i < size; i++) {
        const t = start + i - delay;
        if (t >= 0 && t < out.length) out[t] += re[i];
      }
    }
    return out;
  }

  // ---------- Already mastered material ----------

  // Runs of 3+ samples stuck flat near the peak: the mark of digital clipping
  function clippedRuns(x, peak) {
    const runs = [];
    let start = -1;
    for (let i = 1; i <= x.length; i++) {
      const flat = i < x.length && Math.abs(x[i]) >= peak * 0.98
        && Math.abs(x[i] - x[i - 1]) <= peak * 3e-5;
      if (flat && start < 0) start = i - 1;
      if (!flat && start >= 0) {
        if (i - start >= 3) runs.push([start, i]);
        start = -1;
      }
    }
    return runs;
  }

  function samplePeak(channels) {
    let peak = 0;
    for (const ch of channels) for (const v of ch) if (Math.abs(v) > peak) peak = Math.abs(v);
    return peak;
  }

  // Tells a raw mix from a song that was already mastered
  function analyze(channels, fs) {
    const lufs = loudness(channels, fs);
    const peak = samplePeak(channels);
    let stuck = 0;
    if (peak > 0) {
      for (const ch of channels) for (const [a, b] of clippedRuns(ch, peak)) stuck += b - a;
    }
    const clipped = stuck / (channels.length * channels[0].length);
    const range = lin2db(peak) - lufs;   // peak to loudness ratio
    const mastered = Number.isFinite(lufs) && (lufs > -13 || range < 11 || clipped > 2e-4);
    return { lufs, range, clipped, mastered };
  }

  // Rebuilds short flat tops with a cubic curve that follows the slopes at both edges
  function declip(x, peak, fs) {
    const out = Float32Array.from(x);
    for (const [start, end] of clippedRuns(x, peak)) {
      if (end - start > fs * 0.003 || start < 2 || end > x.length - 2) continue;
      const i0 = start - 1, i1 = end, span = i1 - i0;
      const m0 = (x[i0] - x[i0 - 1]) * span;
      const m1 = (x[i1 + 1] - x[i1]) * span;
      const sign = Math.sign(x[start]);
      const floor = Math.abs(x[start]);
      for (let i = start; i < end; i++) {
        const t = (i - i0) / span, t2 = t * t, t3 = t2 * t;
        const v = (2 * t3 - 3 * t2 + 1) * x[i0] + (t3 - 2 * t2 + t) * m0
          + (-2 * t3 + 3 * t2) * x[i1] + (t3 - t2) * m1;
        // A rebuilt peak can only be louder than the level it was cut at
        out[i] = sign * Math.min(floor * 1.4, Math.max(floor, v * sign));
      }
    }
    return out;
  }

  // A remaster uses a lighter hand, because the song was compressed and limited before
  function soften(preset) {
    return {
      ...preset,
      eq: preset.eq.map((b) => ({ ...b, gain: b.gain * 0.7 })),
      comp: preset.comp.map((c) => ({ ...c, ratio: 1 + (c.ratio - 1) * 0.3 })),
      satMix: preset.satMix * 0.35,
    };
  }

  // ---------- Noise cleanup ----------

  // Low value of each frequency bin across time: what stays there when the music moves
  function percentile(frames, bin, share, scratch) {
    for (let f = 0; f < frames.length; f++) scratch[f] = frames[f][bin];
    scratch.sort();
    return scratch[Math.floor((frames.length - 1) * share)];
  }

  // Looks for steady tones at 50 or 60 Hz and their harmonics
  function findHum(channels, fs) {
    const size = 65536, length = channels[0].length;
    const count = Math.max(1, Math.min(40, Math.floor(length / (size / 2)) - 1));
    const limit = Math.ceil(520 * size / fs);
    const frames = [];
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let f = 0; f < count; f++) {
      const start = count > 1 ? Math.floor(f * (length - size) / (count - 1)) : 0;
      for (let i = 0; i < size; i++) {
        const window = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size);
        re[i] = ((channels[0][start + i] || 0) + (channels[channels.length - 1][start + i] || 0)) / 2 * window;
        im[i] = 0;
      }
      fft(re, im);
      const power = new Float32Array(limit);
      for (let k = 0; k < limit; k++) power[k] = re[k] * re[k] + im[k] * im[k];
      frames.push(power);
    }
    const scratch = new Float32Array(count);
    const steady = new Float64Array(limit);
    for (let k = 0; k < limit; k++) steady[k] = percentile(frames, k, 0.2, scratch);

    const hz = fs / size;
    const families = [50, 60].map((base) => {
      const tones = [];
      let score = 0;
      for (let h = 1; h <= 8; h++) {
        const centre = base * h;
        let best = Math.round((centre - 0.8) / hz);
        for (let k = best; k <= Math.round((centre + 0.8) / hz); k++) if (steady[k] > steady[best]) best = k;
        const around = Array.from(steady.slice(Math.round((centre - 8) / hz), Math.round((centre + 8) / hz)))
          .sort((a, b) => a - b);
        const prominence = 10 * Math.log10((steady[best] + 1e-20) / (around[around.length >> 1] + 1e-20));
        if (prominence > 15 && steady[best] > 1e-3) {
          // Parabola through the three highest bins: finer than the bin spacing
          const [a, b, c] = [best - 1, best, best + 1].map((k) => Math.log(steady[k] + 1e-20));
          const shift = a - 2 * b + c < 0 ? 0.5 * (a - c) / (a - 2 * b + c) : 0;
          tones.push((best + Math.max(-0.5, Math.min(0.5, shift))) * hz);
          score += prominence;
        }
      }
      return { base, tones, score };
    });
    const found = families[0].score >= families[1].score ? families[0] : families[1];
    return found.tones.length ? found : null;
  }

  function removeHum(channels, fs, hum, amount) {
    // Q is chosen so that the notch stays about 2.5 Hz wide at any depth
    const A = Math.pow(10, -36 * amount / 40);
    const filters = hum.tones.map((f) => design('peak', fs, f, f / (2.5 * A), -36 * amount));
    return channels.map((ch) => filters.reduce((x, c) => biquad(x, c), ch));
  }

  // Spectral noise reduction for steady hiss. Both channels travel in one complex FFT,
  // so they always get the same gain and the stereo image does not move.
  function denoise(channels, fs, amount) {
    const size = fs > 50000 ? 4096 : 2048, hop = size / 4, bins = size / 2 + 1;
    const left = channels[0], right = channels[channels.length - 1];
    const length = left.length;
    const window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));
    const re = new Float64Array(size), im = new Float64Array(size);
    const power = new Float64Array(bins);

    const analyse = (start) => {
      for (let i = 0; i < size; i++) {
        const t = start + i;
        re[i] = t >= 0 && t < length ? left[t] * window[i] : 0;
        im[i] = t >= 0 && t < length ? right[t] * window[i] : 0;
      }
      fft(re, im);
      let total = 0;
      for (let k = 0; k < bins; k++) {
        const m = (size - k) % size;
        power[k] = (re[k] * re[k] + im[k] * im[k] + re[m] * re[m] + im[m] * im[m]) / 4;
        total += power[k];
      }
      return total;
    };

    // Noise profile, from a sample of frames spread over the song (digital silence ignored)
    const step = Math.max(hop, Math.floor(length / 1500));
    const frames = [];
    for (let start = 0; start + size <= length; start += step) {
      const total = analyse(start);
      if (total > 1e-7) frames.push(Object.assign(Float32Array.from(power), { total }));
    }
    if (!frames.length) return channels;
    const quiet = [...frames].sort((a, b) => a.total - b.total)
      .slice(0, Math.max(1, Math.round(frames.length * 0.08)));
    const scratch = new Float32Array(frames.length);
    const noise = new Float64Array(bins);
    for (let k = 0; k < bins; k++) {
      const fromQuiet = quiet.reduce((a, f) => a + f[k], 0) / quiet.length;
      // The two channels are averaged, so the 20th percentile sits near 0.4 of the mean
      const fromTime = percentile(frames, k, 0.2, scratch) / 0.4;
      // The smaller estimate is the safer one: it removes less music
      noise[k] = Math.min(fromQuiet, fromTime) * (1 + amount) + 1e-20;
    }

    const floor = db2lin(-20 * amount);
    const clean = new Float64Array(bins);   // previous clean power, to avoid warbling
    const gain = new Float64Array(bins);
    const out = [new Float32Array(length), new Float32Array(length)];
    for (let start = hop - size; start < length; start += hop) {
      analyse(start);
      for (let k = 0; k < bins; k++) {
        const snr = 0.96 * clean[k] / noise[k] + 0.04 * Math.max(power[k] / noise[k] - 1, 0);
        gain[k] = Math.max(floor, snr / (1 + snr));
        clean[k] = gain[k] * gain[k] * power[k];
      }
      for (let k = 0; k < size; k++) {
        const g = gain[k < bins ? k : size - k];
        re[k] *= g;
        im[k] *= g;
      }
      fft(re, im, true);
      for (let i = 0; i < size; i++) {
        const t = start + i;
        if (t < 0 || t >= length) continue;
        // Squared Hann windows with 75 % overlap add up to 1.5
        out[0][t] += re[i] * window[i] / 1.5;
        out[1][t] += im[i] * window[i] / 1.5;
      }
    }
    return channels.length > 1 ? out : [out[0]];
  }

  // Both amounts go from 0 (off) to 1
  function cleanup(channels, fs, { hiss = 0, hum = 0 }) {
    let audio = channels;
    let found = null;
    if (hum > 0) {
      found = findHum(audio, fs);
      if (found) audio = removeHum(audio, fs, found, hum);
    }
    if (hiss > 0) audio = denoise(audio, fs, hiss);
    return { channels: audio, hum: found };
  }

  // ---------- Full chain ----------

  function master(channels, fs, preset, intensity, targetLufs, progress = () => {}, remaster = false, noise = {}) {
    progress(0.05, 'Analizando');
    const settings = remaster ? soften(preset) : preset;
    // Bring every song to the same level so the thresholds behave the same way
    const level = loudness(channels, fs);
    const pre = Number.isFinite(level) ? db2lin(-18 - level) : 1;
    const stereo = channels.length > 1 ? channels : [channels[0], channels[0]];
    const peak = remaster ? samplePeak(stereo) : 0;
    let source = remaster && peak > 0 ? stereo.map((ch) => declip(ch, peak, fs)) : stereo;
    if (noise.hiss > 0 || noise.hum > 0) progress(0.08, 'Limpiando ruido');
    const cleaned = cleanup(source.slice(0, 2), fs, noise);
    source = cleaned.channels;
    let audio = source.slice(0, 2).map((ch) => {
      const y = new Float32Array(ch.length);
      for (let i = 0; i < ch.length; i++) y[i] = ch[i] * pre;
      return y;
    });

    progress(0.15, 'Ecualizando');
    const filters = [design('highpass', fs, 25, BUTTER)].concat(
      settings.eq.map((b) => design(b.type, fs, b.freq, b.q, b.gain * intensity)));
    for (const ch of audio) for (const c of filters) biquad(ch, c, ch);
    if (preset.curve) {
      const fir = curveFilter(preset.curve.map((g) => g * intensity), fs);
      audio = audio.map((ch) => convolve(ch, fir));
    }

    progress(0.3, 'Comprimiendo');
    const bands = audio.map((ch) => split(ch, fs));
    settings.comp.forEach((comp, b) => {
      const pair = [bands[0][b], bands[1][b]];
      compress(pair, fs, { ...comp, ratio: 1 + (comp.ratio - 1) * intensity });
    });
    audio = bands.map(([low, mid, high]) => add(add(low, mid), high));

    progress(0.5, 'Saturando');
    audio = audio.map((ch) => saturate(ch, settings.drive, Math.min(1, settings.satMix * intensity)));

    progress(0.65, 'Imagen estéreo');
    widen(audio, fs, 1 + (preset.width - 1) * intensity);
    reverb(audio, fs, preset.reverb * intensity);

    progress(0.75, 'Limitando');
    const result = finalize(audio, fs, targetLufs);
    result.truePeak = truePeakDb(result.channels);
    result.inputLufs = level;
    result.hum = cleaned.hum;
    progress(1, 'Listo');
    return result;
  }

  return {
    BANDS, design, biquad, loudness, truePeakDb, split, saturate, finalize, master,
    bandLevels, matchCurve, curveFilter, convolve, analyze, declip,
    findHum, denoise, cleanup,
  };
}
