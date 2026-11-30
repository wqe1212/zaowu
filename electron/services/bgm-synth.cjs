'use strict';
/**
 * 纯 Node 程序化多轨卡点 BGM 合成器（44100Hz 立体声 16-bit PCM WAV）：
 * 零外部音频资源依赖，内置底鼓（Kick）、军鼓（Snare）、反拍闭镲（Hi-Hat）、
 * 温暖弹性贝斯线（含侧链让渡）、科技感琶音主旋律（含立体声延迟回声），
 * 以及基于 beatDrops 时间戳的 Riser 上扫与 Sub-Bass Drop 转场重音冲击。
 */
const fs = require('fs');
const path = require('path');

const SAMPLE_RATE = 44100;
const CHANNELS = 2;

const STYLE_PRESETS = {
  cyber_pop: {
    defaultBpm: 124,
    // A minor / C major 明亮潮酷和弦根音（Hz）：A1, F1, C2, G1
    chords: [
      { root: 55.0, arp: [220.0, 261.63, 329.63, 392.0, 440.0, 523.25] },
      { root: 43.65, arp: [174.61, 220.0, 261.63, 329.63, 440.0, 523.25] },
      { root: 65.41, arp: [261.63, 329.63, 392.0, 493.88, 523.25, 659.25] },
      { root: 49.0, arp: [196.0, 246.94, 293.66, 392.0, 493.88, 587.33] },
    ],
    kickLevel: 0.78,
    snareLevel: 0.56,
    hatLevel: 0.24,
    bassLevel: 0.44,
    arpLevel: 0.28,
    arpDensity: 2, // 每拍 2 个音（8分音符）
    bassGroove: [1, 0, 0.55, 0.75, 0, 0.65, 0.85, 0.4],
  },
  tech_pulse: {
    defaultBpm: 128,
    // D minor 冷峻脉冲科技和弦：D1, Bb1, C2, A1
    chords: [
      { root: 73.42, arp: [293.66, 349.23, 440.0, 523.25, 587.33, 698.46] },
      { root: 58.27, arp: [233.08, 293.66, 349.23, 440.0, 587.33, 698.46] },
      { root: 65.41, arp: [261.63, 329.63, 392.0, 493.88, 523.25, 659.25] },
      { root: 55.0, arp: [220.0, 277.18, 329.63, 440.0, 554.37, 659.25] },
    ],
    kickLevel: 0.82,
    snareLevel: 0.52,
    hatLevel: 0.26,
    bassLevel: 0.46,
    arpLevel: 0.26,
    arpDensity: 4, // 每拍 4 个音（16分脉冲）
    bassGroove: [1, 0.5, 0.85, 0.5, 1, 0.4, 0.8, 0.6],
  },
  cinematic_beat: {
    defaultBpm: 108,
    // E minor 史诗感大动态：E1, C2, G1, D2
    chords: [
      { root: 41.2, arp: [164.81, 196.0, 246.94, 329.63, 392.0, 493.88] },
      { root: 65.41, arp: [261.63, 329.63, 392.0, 493.88, 523.25, 659.25] },
      { root: 49.0, arp: [196.0, 246.94, 293.66, 392.0, 493.88, 587.33] },
      { root: 73.42, arp: [293.66, 369.99, 440.0, 587.33, 659.25, 739.99] },
    ],
    kickLevel: 0.85,
    snareLevel: 0.62,
    hatLevel: 0.18,
    bassLevel: 0.48,
    arpLevel: 0.25,
    arpDensity: 2,
    bassGroove: [1, 0, 0.4, 0, 0.8, 0, 0.5, 0.35],
  },
};

function createDeterministicNoise(seed = 20260712) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };
}

function softClip(x) {
  return Math.tanh(x);
}

function normalizeStyle(style) {
  const key = String(style || 'cyber_pop').trim().toLowerCase();
  if (STYLE_PRESETS[key]) return key;
  if (/tech|pulse|code|geek/i.test(key)) return 'tech_pulse';
  if (/cinema|epic|film|story/i.test(key)) return 'cinematic_beat';
  return 'cyber_pop';
}

function normalizeBeatDrops(beatDrops, durationSec) {
  if (!Array.isArray(beatDrops)) return [];
  const clean = [];
  for (const raw of beatDrops) {
    const t = Number(raw);
    if (Number.isFinite(t) && t >= 0.2 && t <= durationSec - 0.15) {
      clean.push(Number(t.toFixed(3)));
    }
  }
  return Array.from(new Set(clean)).sort((a, b) => a - b);
}

function addStereoSample(left, right, idx, valL, valR) {
  if (idx < 0 || idx >= left.length) return;
  left[idx] += valL;
  right[idx] += valR;
}

/**
 * 合成底鼓（Kick）：指数扫频正弦 + 瞬态 Click
 */
function renderKick(left, right, startSample, gain = 0.78) {
  const len = Math.floor(SAMPLE_RATE * 0.32);
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const idx = startSample + i;
    if (idx >= left.length) break;
    const t = i / SAMPLE_RATE;
    const freq = 44 + 118 * Math.exp(-t * 28);
    phase += (2 * Math.PI * freq) / SAMPLE_RATE;
    const bodyEnv = Math.exp(-t * 9.5);
    const clickEnv = Math.exp(-t * 95);
    const sample = (Math.sin(phase) * bodyEnv + Math.sin(phase * 2.4) * 0.28 * clickEnv) * gain;
    addStereoSample(left, right, idx, sample, sample);
  }
}

/**
 * 合成军鼓（Snare）：鼓腔共振 + 清脆带通噪声
 */
function renderSnare(left, right, startSample, rand, gain = 0.56) {
  const len = Math.floor(SAMPLE_RATE * 0.22);
  let phase = 0;
  let hpPrev = 0;
  let prevRaw = 0;
  for (let i = 0; i < len; i++) {
    const idx = startSample + i;
    if (idx >= left.length) break;
    const t = i / SAMPLE_RATE;
    const toneFreq = 165 + 75 * Math.exp(-t * 36);
    phase += (2 * Math.PI * toneFreq) / SAMPLE_RATE;
    const tone = Math.sin(phase) * Math.exp(-t * 22) * 0.55;

    const rawNoise = rand();
    // 简易一阶高通滤掉轰鸣低频
    hpPrev = 0.84 * (hpPrev + rawNoise - prevRaw);
    prevRaw = rawNoise;
    const noise = hpPrev * Math.exp(-t * 16) * 0.72;

    const mono = (tone + noise) * gain;
    const stereoSpread = noise * 0.12 * gain;
    addStereoSample(left, right, idx, mono + stereoSpread, mono - stereoSpread);
  }
}

/**
 * 合成反拍闭镲（Hi-Hat）：金属多频非谐波叠加 + 高频噪声
 */
function renderHiHat(left, right, startSample, rand, gain = 0.24, pan = 0.15, open = false) {
  const dur = open ? 0.18 : 0.065;
  const decay = open ? 18 : 58;
  const len = Math.floor(SAMPLE_RATE * dur);
  let hp1 = 0;
  let prev1 = 0;
  for (let i = 0; i < len; i++) {
    const idx = startSample + i;
    if (idx >= left.length) break;
    const t = i / SAMPLE_RATE;
    const metallic = (
      Math.sin(2 * Math.PI * 3140 * t)
      + Math.sin(2 * Math.PI * 4620 * t)
      + Math.sin(2 * Math.PI * 6310 * t)
      + Math.sin(2 * Math.PI * 8450 * t)
    ) * 0.16;
    const n = rand();
    hp1 = 0.92 * (hp1 + n - prev1);
    prev1 = n;
    const env = Math.exp(-t * decay);
    const sig = (metallic + hp1 * 0.68) * env * gain;
    const lGain = 0.5 * (1 - pan);
    const rGain = 0.5 * (1 + pan);
    addStereoSample(left, right, idx, sig * lGain * 1.4, sig * rGain * 1.4);
  }
}

/**
 * 合成科技感琶音主旋律（FM / 泛音清脆 Pluck）
 */
function renderArpNote(left, right, startSample, freq, durSec, gain = 0.26, pan = 0) {
  const len = Math.floor(SAMPLE_RATE * Math.min(0.42, Math.max(0.12, durSec * 1.15)));
  const attackLen = Math.max(1, Math.floor(SAMPLE_RATE * 0.006));
  for (let i = 0; i < len; i++) {
    const idx = startSample + i;
    if (idx >= left.length) break;
    const t = i / SAMPLE_RATE;
    const atk = i < attackLen ? i / attackLen : 1;
    const env = atk * Math.exp(-t * 9.2);
    const mod = Math.sin(2 * Math.PI * freq * 2 * t) * Math.exp(-t * 14) * 1.25;
    const wave = (
      Math.sin(2 * Math.PI * freq * t + mod) * 0.68
      + Math.sin(2 * Math.PI * freq * 2 * t) * 0.22 * Math.exp(-t * 12)
      + Math.sin(2 * Math.PI * freq * 0.5 * t) * 0.14
    );
    const sig = wave * env * gain;
    const lPan = Math.cos(((pan + 1) * Math.PI) / 4);
    const rPan = Math.sin(((pan + 1) * Math.PI) / 4);
    addStereoSample(left, right, idx, sig * lPan, sig * rPan);
  }
}

/**
 * 合成转场 Riser（上扫）与 Drop Impact（重低音冲击）
 */
function renderBeatDropTransition(left, right, dropSec, rand) {
  const dropSample = Math.round(dropSec * SAMPLE_RATE);

  // 1. 0.85 秒能量上扫 Riser
  const riserDur = Math.min(0.85, Math.max(0.25, dropSec - 0.05));
  const riserLen = Math.floor(riserDur * SAMPLE_RATE);
  let lp = 0;
  let riserPhase = 0;
  for (let i = 0; i < riserLen; i++) {
    const idx = dropSample - riserLen + i;
    if (idx < 0 || idx >= left.length) continue;
    const p = i / riserLen; // 0 -> 1
    const env = Math.pow(p, 2.2) * 0.42;
    const sweepFreq = 160 + 1800 * Math.pow(p, 2.1);
    riserPhase += (2 * Math.PI * sweepFreq) / SAMPLE_RATE;
    const raw = rand();
    const alpha = 0.06 + 0.55 * p;
    lp = lp + alpha * (raw - lp);
    const sig = (lp * 0.72 + Math.sin(riserPhase) * 0.35) * env;
    const panShift = Math.sin(p * Math.PI * 3) * 0.25;
    addStereoSample(left, right, idx, sig * (1 - panShift), sig * (1 + panShift));
  }

  // 2. Drop 落点 Sub-Bass Boom + 宽广金属 Crash
  const impactLen = Math.floor(SAMPLE_RATE * 1.15);
  let subPhase = 0;
  let crashHp = 0;
  let prevCrash = 0;
  for (let i = 0; i < impactLen; i++) {
    const idx = dropSample + i;
    if (idx >= left.length) break;
    const t = i / SAMPLE_RATE;
    const subFreq = 32 + 78 * Math.exp(-t * 11);
    subPhase += (2 * Math.PI * subFreq) / SAMPLE_RATE;
    const sub = Math.sin(subPhase) * Math.exp(-t * 3.4) * 0.72;

    const n = rand();
    crashHp = 0.90 * (crashHp + n - prevCrash);
    prevCrash = n;
    const crash = crashHp * Math.exp(-t * 4.8) * 0.34;
    addStereoSample(left, right, idx, sub + crash * 1.12, sub + crash * 0.88);
  }
}

function encodeStereoWav(left, right, sampleRate = SAMPLE_RATE) {
  const numSamples = left.length;
  const dataBytes = numSamples * CHANNELS * 2;
  const buf = Buffer.allocUnsafe(44 + dataBytes);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(CHANNELS, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * CHANNELS * 2, 28);
  buf.writeUInt16LE(CHANNELS * 2, 32);
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const sL = Math.max(-0.98, Math.min(0.98, softClip(left[i] * 0.88)));
    const sR = Math.max(-0.98, Math.min(0.98, softClip(right[i] * 0.88)));
    buf.writeInt16LE(Math.round(sL * 32767), offset);
    buf.writeInt16LE(Math.round(sR * 32767), offset + 2);
    offset += 4;
  }
  return buf;
}

/**
 * 生成纯程序化多轨卡点 BGM WAV 文件
 */
async function synthesizeProceduralBgm({
  outWavPath = '',
  outDir = '',
  fileName = '',
  bpm = 0,
  durationSec = 15,
  style = 'cyber_pop',
  beatDrops = [],
} = {}) {
  const resolvedStyle = normalizeStyle(style);
  const preset = STYLE_PRESETS[resolvedStyle];
  const safeBpm = Math.max(60, Math.min(180, Number(bpm) || preset.defaultBpm));
  const safeDur = Math.max(2, Math.min(300, Number(durationSec) || 15));
  const drops = normalizeBeatDrops(beatDrops, safeDur);

  let targetPath = String(outWavPath || '').trim();
  if (!targetPath) {
    const safeName = path.basename(String(fileName || `bgm-${resolvedStyle}-${safeBpm}bpm.wav`).trim());
    const finalName = /\.wav$/i.test(safeName) ? safeName : `${safeName}.wav`;
    targetPath = path.join(outDir || process.cwd(), finalName);
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  const totalSamples = Math.ceil(safeDur * SAMPLE_RATE);
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);
  const rand = createDeterministicNoise(20260712);

  const beatSec = 60 / safeBpm;
  const totalBeats = Math.ceil(safeDur / beatSec);

  // 1. 鼓组轨道（Kick / Snare / Hi-Hat）+ 温暖弹性贝斯线（含 Kick 侧链让渡）
  const bassBuffer = new Float32Array(totalSamples);
  let bassPhase = 0;
  let bassStepIndex = 0;
  const eighthSec = beatSec / 2;
  const totalEighths = Math.ceil(safeDur / eighthSec);

  for (let e = 0; e < totalEighths; e++) {
    const tStart = e * eighthSec;
    const sStart = Math.round(tStart * SAMPLE_RATE);
    const barIdx = Math.floor(e / 8);
    const chord = preset.chords[barIdx % preset.chords.length];
    const stepInBar = e % 8;
    const vel = preset.bassGroove[stepInBar] || 0;
    if (vel > 0) {
      const len = Math.floor(eighthSec * 0.92 * SAMPLE_RATE);
      const octaveBoost = stepInBar === 6 ? 2 : 1;
      const freq = chord.root * octaveBoost;
      for (let i = 0; i < len; i++) {
        const idx = sStart + i;
        if (idx >= totalSamples) break;
        const localT = i / SAMPLE_RATE;
        bassPhase += (2 * Math.PI * freq) / SAMPLE_RATE;
        const atk = Math.min(1, localT / 0.008);
        const rel = Math.exp(-localT * 6.8);
        const harmonic = Math.sin(bassPhase) * 0.72 + Math.sin(bassPhase * 2) * 0.24 + Math.sin(bassPhase * 3) * 0.08;
        // 侧链压缩：在每拍 Kick 起音点前 110ms 自动让渡 45% 音量
        const posInBeat = (tStart + localT) % beatSec;
        const sidechain = 1 - 0.45 * Math.exp(-posInBeat * 18);
        bassBuffer[idx] += harmonic * atk * rel * vel * preset.bassLevel * sidechain;
      }
    }
    bassStepIndex++;
  }
  for (let i = 0; i < totalSamples; i++) {
    left[i] += bassBuffer[i];
    right[i] += bassBuffer[i];
  }

  for (let b = 0; b < totalBeats; b++) {
    const beatTime = b * beatSec;
    const beatSample = Math.round(beatTime * SAMPLE_RATE);
    const beatInBar = b % 4;
    const chord = preset.chords[Math.floor(b / 4) % preset.chords.length];

    // 四拍驱动底鼓（cinematic_beat 在第 1、3 拍及切分加强，cyber/tech 稳定四拍）
    if (resolvedStyle !== 'cinematic_beat' || beatInBar === 0 || beatInBar === 2) {
      renderKick(left, right, beatSample, preset.kickLevel);
    } else if (beatInBar === 3 && (b % 8 === 7)) {
      renderKick(left, right, beatSample + Math.round(beatSec * 0.5 * SAMPLE_RATE), preset.kickLevel * 0.78);
    }

    // 第 2、4 拍军鼓
    if (beatInBar === 1 || beatInBar === 3) {
      renderSnare(left, right, beatSample, rand, preset.snareLevel);
    }

    // 反拍与切分闭镲
    const offbeatSample = beatSample + Math.round(beatSec * 0.5 * SAMPLE_RATE);
    renderHiHat(left, right, beatSample, rand, preset.hatLevel * 0.55, -0.18, false);
    renderHiHat(left, right, offbeatSample, rand, preset.hatLevel, 0.22, beatInBar === 3);

    // 科技感琶音主旋律（支持 8 分或 16 分脉冲）
    const density = preset.arpDensity || 2;
    const subDur = beatSec / density;
    for (let s = 0; s < density; s++) {
      const subSample = beatSample + Math.round(s * subDur * SAMPLE_RATE);
      const noteIdx = (b * density + s) % chord.arp.length;
      const freq = chord.arp[noteIdx];
      const pan = ((b * density + s) % 2 === 0) ? -0.35 : 0.35;
      renderArpNote(left, right, subSample, freq, subDur, preset.arpLevel, pan);
    }
  }

  // 2. 轻量立体声 Ping-Pong 延迟回声（仅增强空间感与律动厚度）
  const delaySamples = Math.round(beatSec * 0.75 * SAMPLE_RATE);
  if (delaySamples > 0 && delaySamples < totalSamples) {
    const dryL = new Float32Array(left);
    const dryR = new Float32Array(right);
    for (let i = delaySamples; i < totalSamples; i++) {
      left[i] += dryR[i - delaySamples] * 0.16;
      right[i] += dryL[i - delaySamples] * 0.16;
    }
  }

  // 3. 转场重音 Riser / Drop Impact
  for (const dropSec of drops) {
    renderBeatDropTransition(left, right, dropSec, rand);
  }

  // 4. 温暖高保真氛围底铺 Pad + 首尾平滑淡入淡出防爆音
  const fadeInSamples = Math.min(totalSamples, Math.floor(SAMPLE_RATE * 0.05));
  const fadeOutSamples = Math.min(totalSamples, Math.floor(SAMPLE_RATE * 0.8));
  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    const chord = preset.chords[Math.floor(t / (beatSec * 4)) % preset.chords.length];
    const padFreq = chord.root * 4;
    const pad = (Math.sin(2 * Math.PI * padFreq * t) + Math.sin(2 * Math.PI * padFreq * 1.498 * t) * 0.65) * 0.045;
    left[i] += pad;
    right[i] += pad;

    if (i < fadeInSamples) {
      const g = i / fadeInSamples;
      left[i] *= g;
      right[i] *= g;
    }
    if (i >= totalSamples - fadeOutSamples) {
      const g = (totalSamples - i) / fadeOutSamples;
      left[i] *= g;
      right[i] *= g;
    }
  }

  const wavBuf = encodeStereoWav(left, right, SAMPLE_RATE);
  fs.writeFileSync(targetPath, wavBuf);

  return {
    ok: true,
    wavPath: targetPath,
    fileName: path.basename(targetPath),
    durationSec: safeDur,
    bpm: safeBpm,
    style: resolvedStyle,
    beatDrops: drops,
    sampleRate: SAMPLE_RATE,
    channels: CHANNELS,
    fileSizeBytes: wavBuf.length,
  };
}

module.exports = {
  SAMPLE_RATE,
  CHANNELS,
  STYLE_PRESETS,
  synthesizeProceduralBgm,
};
