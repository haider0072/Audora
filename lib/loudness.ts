/**
 * Programme loudness and true peak of decoded audio, per ITU-R BS.1770-4.
 *
 * Loudness: each channel goes through the K-weighting filter (a high shelf
 * for the head's effect, then a high-pass), is measured in 400 ms blocks
 * that overlap by 75%, and the blocks are gated twice: below −70 LUFS
 * (silence), then more than 10 LU under the loudness of what is left (quiet
 * passages). What passes is averaged into the integrated loudness.
 *
 * True peak: the signal oversampled to at least 176.4 kHz, whose highest
 * sample catches the peaks that fall between the original samples — the
 * ones a DAC's reconstruction, or a resample to the output rate, brings out.
 *
 * Pure math over sample arrays, so it is testable without a browser.
 */

/** A biquad, normalized so a0 = 1. */
export interface Biquad {
  b0: number
  b1: number
  b2: number
  a1: number
  a2: number
}

/** BS.1770's offset from mean square to loudness. */
const LOUDNESS_OFFSET_DB = -0.691
const BLOCK_SECONDS = 0.4
/** 75% overlap: a new block every quarter block. */
const STEPS_PER_BLOCK = 4
const ABSOLUTE_GATE_LUFS = -70
const RELATIVE_GATE_LU = -10

// The analogue prototypes of the K-weighting stages, as libebur128 derives
// them from BS.1770's 48 kHz coefficient table.
const SHELF_F0_HZ = 1681.974450955533
const SHELF_GAIN_DB = 3.999843853973347
const SHELF_Q = 0.7071752369554196
const SHELF_VB_EXPONENT = 0.4996667741545416
const HIGH_PASS_F0_HZ = 38.13547087602444
const HIGH_PASS_Q = 0.5003270373238773

/** Interpolator length for the true-peak oversampler, as libebur128 uses. */
const INTERPOLATOR_TAPS = 49
/** Coefficients this small are a sinc's zero crossings, not taps. */
const NEGLIGIBLE_COEFFICIENT = 1e-12

/**
 * The K-weighting filter at any sample rate: bilinear transforms of the
 * prototypes above, which give BS.1770's table exactly at 48 kHz.
 */
export function kWeightingFilters(sampleRate: number): readonly [shelf: Biquad, highPass: Biquad] {
  const K = Math.tan((Math.PI * SHELF_F0_HZ) / sampleRate)
  const Vh = Math.pow(10, SHELF_GAIN_DB / 20)
  const Vb = Math.pow(Vh, SHELF_VB_EXPONENT)
  const a0 = 1 + K / SHELF_Q + K * K
  const shelf: Biquad = {
    b0: (Vh + (Vb * K) / SHELF_Q + K * K) / a0,
    b1: (2 * (K * K - Vh)) / a0,
    b2: (Vh - (Vb * K) / SHELF_Q + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / SHELF_Q + K * K) / a0,
  }

  const hK = Math.tan((Math.PI * HIGH_PASS_F0_HZ) / sampleRate)
  const hA0 = 1 + hK / HIGH_PASS_Q + hK * hK
  const highPass: Biquad = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (hK * hK - 1)) / hA0,
    a2: (1 - hK / HIGH_PASS_Q + hK * hK) / hA0,
  }
  return [shelf, highPass]
}

/**
 * Each channel's weight in the loudness sum. BS.1770 weighs the surrounds
 * by 1.41 and leaves the LFE out. A mono file is weighed as two channels:
 * Web Audio plays it on both speakers, so what is heard is that pair.
 * Channel order is Web Audio's: quad L R SL SR; 5.1 L R C LFE SL SR.
 */
export function channelWeights(channelCount: number): number[] {
  switch (channelCount) {
    case 1:
      return [2]
    case 4:
      return [1, 1, 1.41, 1.41]
    case 6:
      return [1, 1, 1, 0, 1.41, 1.41]
    default:
      return Array.from({ length: channelCount }, () => 1)
  }
}

/** Sum of squares of one channel's K-weighted signal, in steps of `stepLength` samples. */
function weightedStepEnergies(
  samples: Float32Array,
  [shelf, highPass]: readonly [Biquad, Biquad],
  stepLength: number,
  stepCount: number,
): Float64Array {
  const energies = new Float64Array(stepCount)
  // Direct form I. The shelf's output history is also the high-pass's input history.
  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  let z1 = 0
  let z2 = 0
  for (let step = 0; step < stepCount; step++) {
    let energy = 0
    const end = (step + 1) * stepLength
    for (let i = step * stepLength; i < end; i++) {
      const x = samples[i]
      const y = shelf.b0 * x + shelf.b1 * x1 + shelf.b2 * x2 - shelf.a1 * y1 - shelf.a2 * y2
      const z = highPass.b0 * y + highPass.b1 * y1 + highPass.b2 * y2 - highPass.a1 * z1 - highPass.a2 * z2
      x2 = x1
      x1 = x
      y2 = y1
      y1 = y
      z2 = z1
      z1 = z
      energy += z * z
    }
    energies[step] = energy
  }
  return energies
}

/**
 * Samples run through a chain of biquads, as a chain of Web Audio filter
 * nodes plays them: direct form I, with every filter's state in double
 * precision, and float samples out.
 */
export function filterSamples(samples: Float32Array, filters: readonly Biquad[]): Float32Array {
  const out = new Float32Array(samples.length)
  // Per filter: its last two inputs, then its last two outputs.
  const state = new Float64Array(filters.length * 4)
  for (let i = 0; i < samples.length; i++) {
    let x = samples[i]
    for (let f = 0; f < filters.length; f++) {
      const { b0, b1, b2, a1, a2 } = filters[f]
      const s = f * 4
      const y = b0 * x + b1 * state[s] + b2 * state[s + 1] - a1 * state[s + 2] - a2 * state[s + 3]
      state[s + 1] = state[s]
      state[s] = x
      state[s + 3] = state[s + 2]
      state[s + 2] = y
      x = y
    }
    out[i] = x
  }
  return out
}

const toLoudness = (meanSquare: number) => LOUDNESS_OFFSET_DB + 10 * Math.log10(meanSquare)

function mean(values: Float64Array): number {
  let sum = 0
  for (const value of values) sum += value
  return sum / values.length
}

/** The 100 ms steps the gating blocks are built from: four to a block. */
export function stepLengthFor(sampleRate: number): number {
  return Math.round((BLOCK_SECONDS / STEPS_PER_BLOCK) * sampleRate)
}

/** What one channel contributes: its K-weighted energy per step, and its true peak. */
export interface ChannelMeasure {
  /** Sum of squares of the K-weighted signal in each whole 100 ms step. */
  stepEnergies: Float64Array
  /** Highest absolute value of the oversampled signal, 1 = full scale. */
  truePeak: number
}

/**
 * Measure one channel. Channels are independent until their step energies
 * are weighed and summed (`combineChannels`), which is what lets the heavy
 * part run one channel at a time, off the main thread.
 */
export function measureChannel(samples: Float32Array, sampleRate: number): ChannelMeasure {
  const stepLength = stepLengthFor(sampleRate)
  const stepCount = Math.floor(samples.length / stepLength)
  return {
    stepEnergies: weightedStepEnergies(samples, kWeightingFilters(sampleRate), stepLength, stepCount),
    truePeak: channelTruePeak(samples, sampleRate),
  }
}

/** The whole file's loudness and true peak, from its channels' measures. */
export interface LoudnessMeasure {
  /** Integrated loudness in LUFS; null when nothing passes the gates (silence, or under 400 ms). */
  integratedLufs: number | null
  /** True peak over all channels, 1 = full scale. */
  truePeak: number
}

export function combineChannels(measures: readonly ChannelMeasure[], sampleRate: number): LoudnessMeasure {
  const truePeak = measures.reduce((peak, measure) => Math.max(peak, measure.truePeak), 0)
  const stepCount = Math.min(...measures.map((measure) => measure.stepEnergies.length))
  const blockCount = stepCount - STEPS_PER_BLOCK + 1
  if (measures.length === 0 || blockCount < 1) return { integratedLufs: null, truePeak }

  const weights = channelWeights(measures.length)
  const stepEnergy = new Float64Array(stepCount)
  measures.forEach(({ stepEnergies }, channel) => {
    for (let step = 0; step < stepCount; step++) stepEnergy[step] += weights[channel] * stepEnergies[step]
  })

  const blockLength = stepLengthFor(sampleRate) * STEPS_PER_BLOCK
  const blockPowers = new Float64Array(blockCount)
  for (let block = 0; block < blockCount; block++) {
    let energy = 0
    for (let step = block; step < block + STEPS_PER_BLOCK; step++) energy += stepEnergy[step]
    blockPowers[block] = energy / blockLength
  }

  const aboveSilence = blockPowers.filter((power) => toLoudness(power) > ABSOLUTE_GATE_LUFS)
  if (aboveSilence.length === 0) return { integratedLufs: null, truePeak }
  const relativeGate = toLoudness(mean(aboveSilence)) + RELATIVE_GATE_LU
  // Never empty: the loudest block is always above the mean minus 10 LU.
  const integratedLufs = toLoudness(mean(aboveSilence.filter((power) => toLoudness(power) > relativeGate)))
  return { integratedLufs, truePeak }
}

/** Measure every channel on the calling thread. The analyzer hands channels to a worker instead; this is for callers that can wait, such as tests. */
export function measureLoudness(channels: readonly Float32Array[], sampleRate: number): LoudnessMeasure {
  return combineChannels(
    channels.map((samples) => measureChannel(samples, sampleRate)),
    sampleRate,
  )
}

/** Oversampling that reaches at least 176.4 kHz, up to 4×, as BS.1770-4 Annex 2 asks. */
function oversamplingFactor(sampleRate: number): number {
  if (sampleRate < 96000) return 4
  if (sampleRate < 192000) return 2
  return 1
}

/**
 * The oversampler's phases between the original samples, one row of taps
 * each: a Hann-windowed sinc, split by phase. The on-sample phase is the
 * samples themselves and is left out; the sample peak covers it. Each row
 * is scaled to unity gain at DC, so a constant stays exactly constant.
 *
 * Output of a row at sample n: Σ taps[k] · x[n − k]. Splitting the sinc by
 * phase leaves every in-between row with taps at consecutive delays.
 */
function interpolatorPhases(factor: number): Float64Array[] {
  const centre = (INTERPOLATOR_TAPS - 1) / 2
  const rows: number[][] = Array.from({ length: factor }, () => [])
  for (let j = 0; j < INTERPOLATOR_TAPS; j++) {
    const m = j - centre
    const sinc = m === 0 ? 1 : Math.sin((m * Math.PI) / factor) / ((m * Math.PI) / factor)
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * j) / (INTERPOLATOR_TAPS - 1)))
    rows[j % factor].push(sinc * hann)
  }
  return rows
    .filter((row) => row.filter((tap) => Math.abs(tap) > NEGLIGIBLE_COEFFICIENT).length > 1)
    .map((row) => {
      const dcGain = row.reduce((sum, tap) => sum + tap, 0)
      return Float64Array.from(row, (tap) => tap / dcGain)
    })
}

/** True peak of one channel, 1 = full scale. */
function channelTruePeak(samples: Float32Array, sampleRate: number): number {
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const magnitude = Math.abs(samples[i])
    if (magnitude > peak) peak = magnitude
  }
  const factor = oversamplingFactor(sampleRate)
  if (factor === 1 || peak === 0) return peak

  const phases = interpolatorPhases(factor)
  const length = samples.length
  const taps = phases[0].length
  // The filter rings on past the last sample, into the silence after it.
  for (let n = 0; n < length + taps - 1; n++) {
    const interior = n >= taps - 1 && n < length
    for (const row of phases) {
      let value = 0
      if (interior) {
        for (let k = 0; k < taps; k++) value += row[k] * samples[n - k]
      } else {
        for (let k = 0; k < taps; k++) {
          const index = n - k
          if (index >= 0 && index < length) value += row[k] * samples[index]
        }
      }
      const magnitude = value < 0 ? -value : value
      if (magnitude > peak) peak = magnitude
    }
  }
  return peak
}
