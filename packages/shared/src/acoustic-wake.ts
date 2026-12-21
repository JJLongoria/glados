/**
 * Pure TypeScript local acoustic Wake Word engine (MFCC + Dynamic Time Warping).
 * Zero native deps, zero API keys, ~15ms CPU runtime on 16kHz PCM audio.
 * Lets the user record 3 short samples of their own voice saying "Oye GLaDOS"
 * and matches future utterances directly by voice spectrogram rather than Whisper's dictionary.
 */

export interface AcousticWakeTemplate {
  id: string;
  label: string;
  createdAt: string;
  durationSec: number;
  /** Downsampled sequence of normalized 12-dim MFCC feature frames (C1..C12) */
  frames: number[][];
}

export interface AcousticWakeMatchResult {
  matched: boolean;
  bestDistance: number;
  bestTemplateId: string | null;
}

const FFT_SIZE = 512;
const NUM_MEL_FILTERS = 26;
const NUM_MFCC = 12; // C1..C12 (skipping C0 energy for volume invariance)
const FRAME_LEN_16K = 400; // 25ms at 16kHz
const HOP_LEN_16K = 240; // 15ms hop (~66 fps -> fast DTW, ~50-80 frames per wake phrase)

function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

function melToHz(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

let cachedMelFilterbank: Float32Array[] | null = null;
let cachedHamming: Float32Array | null = null;
let cachedDctMatrix: Float32Array[] | null = null;

function getHammingWindow(): Float32Array {
  if (cachedHamming) return cachedHamming;
  const w = new Float32Array(FRAME_LEN_16K);
  for (let i = 0; i < FRAME_LEN_16K; i++) {
    w[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME_LEN_16K - 1));
  }
  cachedHamming = w;
  return w;
}

function getMelFilterbank(sampleRate = 16000): Float32Array[] {
  if (cachedMelFilterbank) return cachedMelFilterbank;
  const lowMel = hzToMel(80);
  const highMel = hzToMel(Math.min(7600, sampleRate / 2));
  const melPoints = new Float32Array(NUM_MEL_FILTERS + 2);
  for (let i = 0; i < melPoints.length; i++) {
    melPoints[i] = lowMel + ((highMel - lowMel) * i) / (NUM_MEL_FILTERS + 1);
  }
  const bins = new Int32Array(melPoints.length);
  for (let i = 0; i < melPoints.length; i++) {
    const hz = melToHz(melPoints[i]!);
    bins[i] = Math.floor(((FFT_SIZE + 1) * hz) / sampleRate);
  }

  const numSpectrumBins = FFT_SIZE / 2 + 1;
  const bank: Float32Array[] = [];
  for (let m = 1; m <= NUM_MEL_FILTERS; m++) {
    const filter = new Float32Array(numSpectrumBins);
    const left = bins[m - 1]!;
    const center = bins[m]!;
    const right = bins[m + 1]!;

    for (let k = left; k < center; k++) {
      if (center > left && k >= 0 && k < numSpectrumBins) {
        filter[k] = (k - left) / (center - left);
      }
    }
    for (let k = center; k <= right; k++) {
      if (right > center && k >= 0 && k < numSpectrumBins) {
        filter[k] = (right - k) / (right - center);
      }
    }
    bank.push(filter);
  }
  cachedMelFilterbank = bank;
  return bank;
}

function getDctMatrix(): Float32Array[] {
  if (cachedDctMatrix) return cachedDctMatrix;
  const mat: Float32Array[] = [];
  // C1..C12 (skip C0)
  for (let c = 1; c <= NUM_MFCC; c++) {
    const row = new Float32Array(NUM_MEL_FILTERS);
    for (let m = 0; m < NUM_MEL_FILTERS; m++) {
      row[m] = Math.cos((Math.PI * c * (m + 0.5)) / NUM_MEL_FILTERS);
    }
    mat.push(row);
  }
  cachedDctMatrix = mat;
  return mat;
}

/** In-place iterative radix-2 Cooley-Tukey FFT */
function fftRadix2(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const angleStep = (-2 * Math.PI) / size;
    const wStepRe = Math.cos(angleStep);
    const wStepIm = Math.sin(angleStep);

    for (let start = 0; start < n; start += size) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const evenIdx = start + k;
        const oddIdx = evenIdx + half;
        const oddRe = re[oddIdx]!;
        const oddIm = im[oddIdx]!;
        const tRe = wRe * oddRe - wIm * oddIm;
        const tIm = wRe * oddIm + wIm * oddRe;

        re[oddIdx] = re[evenIdx]! - tRe;
        im[oddIdx] = im[evenIdx]! - tIm;
        re[evenIdx] = re[evenIdx]! + tRe;
        im[evenIdx] = im[evenIdx]! + tIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }
}

/**
 * Trims leading and trailing silence from a 16kHz PCM Float32 clip using relative RMS energy.
 */
export function trimSilence16k(samples: Float32Array): Float32Array {
  if (samples.length < 1600) return samples;
  const win = 320; // 20ms
  const frameCount = Math.floor(samples.length / win);
  if (frameCount < 3) return samples;

  const energies = new Float32Array(frameCount);
  let maxEnergy = 0;
  for (let f = 0; f < frameCount; f++) {
    let sum = 0;
    const start = f * win;
    for (let i = 0; i < win; i++) {
      const s = samples[start + i]!;
      sum += s * s;
    }
    const rms = Math.sqrt(sum / win);
    energies[f] = rms;
    if (rms > maxEnergy) maxEnergy = rms;
  }

  if (maxEnergy < 0.004) return new Float32Array(0);
  const thresh = Math.max(0.006, maxEnergy * 0.14);

  let first = 0;
  while (first < frameCount && energies[first]! < thresh) first++;
  let last = frameCount - 1;
  while (last > first && energies[last]! < thresh) last--;

  const padFrames = 2; // 40ms padding on each side
  const startSample = Math.max(0, (first - padFrames) * win);
  const endSample = Math.min(samples.length, (last + 1 + padFrames) * win);
  if (endSample - startSample < 1600) return new Float32Array(0);
  return samples.subarray(startSample, endSample);
}

/**
 * Extracts a CMVN-normalized MFCC feature matrix from a 16kHz Float32 audio clip.
 * Returns up to ~120 frames (each 12 floats rounded to 3 decimals for compact storage).
 */
export function extractMfccSequence(samples16k: Float32Array): number[][] {
  const trimmed = trimSilence16k(samples16k);
  if (trimmed.length < FRAME_LEN_16K * 2) return [];

  // Pre-emphasis filter (boosts high-frequency consonants like G/L/D/S)
  const pre = new Float32Array(trimmed.length);
  pre[0] = trimmed[0]!;
  for (let i = 1; i < trimmed.length; i++) {
    pre[i] = trimmed[i]! - 0.97 * trimmed[i - 1]!;
  }

  const hamming = getHammingWindow();
  const melBank = getMelFilterbank(16000);
  const dct = getDctMatrix();
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const power = new Float32Array(FFT_SIZE / 2 + 1);
  const logMel = new Float32Array(NUM_MEL_FILTERS);

  const rawFrames: number[][] = [];
  for (let offset = 0; offset + FRAME_LEN_16K <= pre.length && rawFrames.length < 180; offset += HOP_LEN_16K) {
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < FRAME_LEN_16K; i++) {
      re[i] = pre[offset + i]! * hamming[i]!;
    }

    fftRadix2(re, im);

    for (let k = 0; k < power.length; k++) {
      power[k] = (re[k]! * re[k]! + im[k]! * im[k]!) / FFT_SIZE;
    }

    for (let m = 0; m < NUM_MEL_FILTERS; m++) {
      const filt = melBank[m]!;
      let sum = 0;
      for (let k = 0; k < power.length; k++) {
        sum += power[k]! * filt[k]!;
      }
      logMel[m] = Math.log(Math.max(1e-10, sum));
    }

    const mfcc = new Array<number>(NUM_MFCC);
    for (let c = 0; c < NUM_MFCC; c++) {
      const row = dct[c]!;
      let sum = 0;
      for (let m = 0; m < NUM_MEL_FILTERS; m++) {
        sum += logMel[m]! * row[m]!;
      }
      mfcc[c] = sum;
    }
    rawFrames.push(mfcc);
  }

  if (rawFrames.length < 5) return [];

  // Cepstral Mean & Variance Normalization (CMVN) + L2 unit normalization per frame
  const means = new Float64Array(NUM_MFCC);
  const stds = new Float64Array(NUM_MFCC);

  for (const frame of rawFrames) {
    for (let c = 0; c < NUM_MFCC; c++) means[c] = (means[c] ?? 0) + frame[c]!;
  }
  for (let c = 0; c < NUM_MFCC; c++) means[c] = (means[c] ?? 0) / rawFrames.length;

  for (const frame of rawFrames) {
    for (let c = 0; c < NUM_MFCC; c++) {
      const diff = frame[c]! - means[c]!;
      stds[c] = (stds[c] ?? 0) + diff * diff;
    }
  }
  for (let c = 0; c < NUM_MFCC; c++) {
    stds[c] = Math.sqrt((stds[c] ?? 0) / rawFrames.length) + 1e-6;
  }

  return rawFrames.map((frame) => {
    const norm = new Array<number>(NUM_MFCC);
    let magSq = 0;
    for (let c = 0; c < NUM_MFCC; c++) {
      const v = (frame[c]! - means[c]!) / stds[c]!;
      norm[c] = v;
      magSq += v * v;
    }
    const mag = Math.sqrt(magSq) || 1;
    for (let c = 0; c < NUM_MFCC; c++) {
      norm[c] = Math.round((norm[c]! / mag) * 1000) / 1000;
    }
    return norm;
  });
}

function cosineDist(a: number[], b: number[]): number {
  let dot = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i]! * b[i]!;
  }
  return Math.max(0, 1 - dot);
}

/**
 * Sakoe-Chiba constrained Dynamic Time Warping distance between two MFCC sequences.
 * Returns normalized average cosine distance in [0, 2] (lower = closer acoustic match).
 */
export function dtwMfccDistance(seqA: number[][], seqB: number[][]): number {
  const n = seqA.length;
  const m = seqB.length;
  if (n < 5 || m < 5) return 2;

  // Reject wildly different durations (e.g. a 5-second sentence vs a 1-second wake phrase)
  const ratio = Math.max(n, m) / Math.min(n, m);
  if (ratio > 1.85) return 2;

  const band = Math.max(8, Math.ceil(Math.max(n, m) * 0.3));
  const INF = 1e9;
  const prev = new Float64Array(m + 1).fill(INF);
  const curr = new Float64Array(m + 1).fill(INF);
  prev[0] = 0;

  for (let i = 1; i <= n; i++) {
    curr.fill(INF);
    const jCenter = Math.round((i * m) / n);
    const jStart = Math.max(1, jCenter - band);
    const jEnd = Math.min(m, jCenter + band);
    const frameA = seqA[i - 1]!;

    for (let j = jStart; j <= jEnd; j++) {
      const cost = cosineDist(frameA, seqB[j - 1]!);
      const minPrev = Math.min(prev[j]!, curr[j - 1]!, prev[j - 1]!);
      curr[j] = cost + minPrev;
    }
    prev.set(curr);
  }

  return prev[m]! / (n + m);
}

/**
 * Compares a 16kHz Float32 utterance against recorded voice wake-word templates.
 */
export function matchAcousticWake(
  samples16k: Float32Array,
  templates: AcousticWakeTemplate[],
  threshold = 0.28
): AcousticWakeMatchResult {
  if (templates.length === 0) {
    return { matched: false, bestDistance: 2, bestTemplateId: null };
  }
  const queryFrames = extractMfccSequence(samples16k);
  if (queryFrames.length < 8) {
    return { matched: false, bestDistance: 2, bestTemplateId: null };
  }

  let bestDist = 2;
  let bestId: string | null = null;
  for (const tpl of templates) {
    const d = dtwMfccDistance(queryFrames, tpl.frames);
    if (d < bestDist) {
      bestDist = d;
      bestId = tpl.id;
    }
  }

  return {
    matched: bestDist <= threshold,
    bestDistance: Number(bestDist.toFixed(4)),
    bestTemplateId: bestId,
  };
}

/**
 * Computes pairwise DTW distance across user's recorded samples and recommends
 * an optimal threshold calibrated specifically to their microphone and speaking style.
 */
export function computeAcousticCalibration(templates: AcousticWakeTemplate[]): {
  pairCount: number;
  avgSelfDistance: number | null;
  maxSelfDistance: number | null;
  recommendedThreshold: number;
} {
  if (templates.length < 2) {
    return {
      pairCount: 0,
      avgSelfDistance: null,
      maxSelfDistance: null,
      recommendedThreshold: 0.34,
    };
  }
  const dists: number[] = [];
  for (let i = 0; i < templates.length; i++) {
    for (let j = i + 1; j < templates.length; j++) {
      const d = dtwMfccDistance(templates[i]!.frames, templates[j]!.frames);
      if (d < 1.9) dists.push(d);
    }
  }
  if (dists.length === 0) {
    return {
      pairCount: 0,
      avgSelfDistance: null,
      maxSelfDistance: null,
      recommendedThreshold: 0.34,
    };
  }
  const avg = dists.reduce((a, b) => a + b, 0) / dists.length;
  const max = Math.max(...dists);
  // Give a comfortable margin above the user's own intra-sample variability
  const recommended = Math.max(0.24, Math.min(0.55, Number((Math.max(avg * 1.32, max * 1.15)).toFixed(2))));
  return {
    pairCount: dists.length,
    avgSelfDistance: Number(avg.toFixed(3)),
    maxSelfDistance: Number(max.toFixed(3)),
    recommendedThreshold: recommended,
  };
}

