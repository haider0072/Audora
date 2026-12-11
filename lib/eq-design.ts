/**
 * How the equalizer's sliders become biquad filters.
 *
 * A slider names the gain the listener wants at its band's frequency. The
 * filters cannot simply take those gains: neighbouring bands overlap and add
 * up in dB, and a shelf only gives half its gain at its corner. So the
 * sliders are a target, and `designEq` works out the filter gains that make
 * the combined response meet every slider at its own frequency (a "matched"
 * graphic EQ), plus the peak of that response, which is the headroom the
 * engine takes so nothing the equalizer adds can clip.
 *
 * Ten filters can meet ten sliders exactly, and between them the curve
 * follows a smooth line, but nothing is left over to pin it anywhere else.
 * So the matching shows at the far ends and between opposite moves: below
 * the lowest band and above the highest, the response holds the edge band's
 * value give or take what cancelling its neighbour left (a −2 dB cut at
 * 64 Hz, with 32 Hz held at 0, rises to +0.8 dB under 25 Hz), and a run of
 * cuts can leave a ripple of a few tenths above 0 dB beside it. The peak
 * search sees those too, so the headroom covers them.
 *
 * The magnitude math is the Web Audio spec's BiquadFilterNode formulas
 * (Audio EQ Cookbook, shelf slope S = 1), so what is designed here is what
 * the browser's filters play. Verified against Chromium's
 * `getFrequencyResponse` to 0.01 dB.
 */

import type { EqualizerBand } from "@/lib/eq-presets"

/**
 * Q of the peaking bands. The bands sit an octave apart; Q = 1 is a little
 * wider than one octave (1.39), so with matching the response between two
 * sliders follows a smooth line instead of dipping between their peaks.
 * Measured: the worst gap between the heard curve and a smooth line through
 * the sliders is 0.7 dB for the built-in presets, against 1.4 dB at Q = 1.41.
 */
export const PEAKING_Q = 1

/**
 * The shelves' corners sit half an octave outside the edge bands (32 Hz →
 * 45 Hz, 16 kHz → 11.3 kHz). A shelf gives half its gain at its corner, so
 * with the corner on the band's own frequency the band only reached half its
 * value there. Half an octave out is the edge of the band's own octave: the
 * shelf has all but arrived at the band's frequency and holds the value
 * beyond it, to DC and to Nyquist.
 */
const SHELF_CORNER_OFFSET = Math.SQRT2

/**
 * The most any one filter is asked for, in dB: twice a slider's reach. Every
 * curve a one-octave bank can follow needs far less (a single band at the
 * full 12 dB needs 15). Past this the target changes faster than octave-wide
 * filters can, and chasing it would only spend headroom without getting
 * closer.
 */
const MAX_FILTER_GAIN_DB = 24

/** Match every slider to within this, in dB. */
const MATCH_TOLERANCE_DB = 0.001

/** Refinement steps after the first linear solve; it settles in two or three. */
const MAX_REFINEMENTS = 10

/** Steps per octave when searching the response for its peak, before refining. */
const PEAK_SEARCH_STEPS_PER_OCTAVE = 24

/** Lowest frequency searched for the peak; a low shelf is flat from here to DC. */
const PEAK_SEARCH_FLOOR_HZ = 1

/**
 * A bump this close under the highest step can still hide the true peak
 * between steps. Between 1/24-octave steps a response this smooth rises far
 * less than this, so lower bumps are skipped.
 */
const PEAK_CANDIDATE_RANGE_DB = 0.5

/** Golden-section steps; each narrows the bracket to 0.618 of itself, so 30 is far below 0.001 dB. */
const GOLDEN_SECTION_STEPS = 30
const GOLDEN_RATIO_CONJUGATE = (Math.sqrt(5) - 1) / 2

export type EqFilterType = "lowshelf" | "peaking" | "highshelf"

/** One filter of the bank: its type, its corner or centre frequency, and Q (peaking only; shelves ignore it). */
export interface EqFilterSpec {
  type: EqFilterType
  frequency: number
  Q?: number
}

/** The filter gains that play the sliders' curve, and that curve's highest point. */
export interface EqDesign {
  /** Gain for each filter, in dB, in band order. */
  filterGains: number[]
  /** Highest point of the combined response over the whole band, DC to Nyquist, in dB. */
  peakDb: number
}

type Coefficients = readonly [b0: number, b1: number, b2: number, a0: number, a1: number, a2: number]

/** The filter bank for bands at these frequencies: a low shelf, peaking bands, a high shelf. */
export function eqFilterSpecs(frequencies: readonly number[]): EqFilterSpec[] {
  const last = frequencies.length - 1
  return frequencies.map((frequency, index) => {
    if (last > 0 && index === 0) return { type: "lowshelf", frequency: frequency * SHELF_CORNER_OFFSET }
    if (last > 0 && index === last) return { type: "highshelf", frequency: frequency / SHELF_CORNER_OFFSET }
    return { type: "peaking", frequency, Q: PEAKING_Q }
  })
}

/** A biquad's coefficients, exactly as the Web Audio spec computes them for BiquadFilterNode. */
function coefficients(spec: EqFilterSpec, gainDb: number, sampleRate: number): Coefficients {
  const A = Math.pow(10, gainDb / 40)
  const w0 = (2 * Math.PI * spec.frequency) / sampleRate
  const cos = Math.cos(w0)
  const sin = Math.sin(w0)

  if (spec.type === "peaking") {
    const alpha = sin / (2 * (spec.Q ?? PEAKING_Q))
    return [1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A]
  }

  // Shelf slope S = 1, which the spec fixes for both shelves.
  const alphaS = (sin / 2) * Math.SQRT2
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alphaS
  if (spec.type === "lowshelf") {
    return [
      A * (A + 1 - (A - 1) * cos + twoSqrtAAlpha),
      2 * A * (A - 1 - (A + 1) * cos),
      A * (A + 1 - (A - 1) * cos - twoSqrtAAlpha),
      A + 1 + (A - 1) * cos + twoSqrtAAlpha,
      -2 * (A - 1 + (A + 1) * cos),
      A + 1 + (A - 1) * cos - twoSqrtAAlpha,
    ]
  }
  return [
    A * (A + 1 + (A - 1) * cos + twoSqrtAAlpha),
    -2 * A * (A - 1 + (A + 1) * cos),
    A * (A + 1 + (A - 1) * cos - twoSqrtAAlpha),
    A + 1 - (A - 1) * cos + twoSqrtAAlpha,
    2 * (A - 1 - (A + 1) * cos),
    A + 1 - (A - 1) * cos - twoSqrtAAlpha,
  ]
}

/** |H| of one biquad at `frequency`, in dB. */
function magnitudeDb([b0, b1, b2, a0, a1, a2]: Coefficients, frequency: number, sampleRate: number): number {
  const w = (2 * Math.PI * frequency) / sampleRate
  const cos1 = Math.cos(w)
  const sin1 = Math.sin(w)
  const cos2 = Math.cos(2 * w)
  const sin2 = Math.sin(2 * w)
  const numRe = b0 + b1 * cos1 + b2 * cos2
  const numIm = b1 * sin1 + b2 * sin2
  const denRe = a0 + a1 * cos1 + a2 * cos2
  const denIm = a1 * sin1 + a2 * sin2
  return 10 * Math.log10((numRe * numRe + numIm * numIm) / (denRe * denRe + denIm * denIm))
}

function bankCoefficients(specs: readonly EqFilterSpec[], gains: readonly number[], sampleRate: number): Coefficients[] {
  return specs.map((spec, index) => coefficients(spec, gains[index] ?? 0, sampleRate))
}

function bankResponseDb(bank: readonly Coefficients[], frequency: number, sampleRate: number): number {
  return bank.reduce((sum, filter) => sum + magnitudeDb(filter, frequency, sampleRate), 0)
}

/** The combined response of the bank at `frequency`, in dB, with each filter at its gain in `filterGains`. */
export function eqResponseDb(
  specs: readonly EqFilterSpec[],
  filterGains: readonly number[],
  frequency: number,
  sampleRate: number,
): number {
  return bankResponseDb(bankCoefficients(specs, filterGains, sampleRate), frequency, sampleRate)
}

/** Solve `matrix · x = rhs` by Gaussian elimination with partial pivoting. */
function solveLinear(matrix: readonly (readonly number[])[], rhs: readonly number[]): number[] {
  const n = rhs.length
  const rows = matrix.map((row, i) => [...row, rhs[i]])
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row
    }
    ;[rows[col], rows[pivot]] = [rows[pivot], rows[col]]
    for (let row = 0; row < n; row++) {
      if (row === col) continue
      const factor = rows[row][col] / rows[col][col]
      for (let k = col; k <= n; k++) rows[row][k] -= factor * rows[col][k]
    }
  }
  return rows.map((row, i) => row[n] / row[i])
}

const clampFilterGain = (db: number) => Math.max(-MAX_FILTER_GAIN_DB, Math.min(MAX_FILTER_GAIN_DB, db))

/**
 * How much each filter at 1 dB moves the response at each band's frequency.
 * The response in dB is close to linear in the filter gains, which makes
 * this the Jacobian for the refinement in `designEq`.
 */
function interactionMatrix(specs: readonly EqFilterSpec[], frequencies: readonly number[], sampleRate: number): number[][] {
  const unit = specs.map((spec) => coefficients(spec, 1, sampleRate))
  return frequencies.map((frequency) => unit.map((filter) => magnitudeDb(filter, frequency, sampleRate)))
}

/**
 * Highest point of the bank's response from 1 Hz to Nyquist. A sweep in
 * 1/24-octave steps finds the bumps; every bump that could hold the top is
 * then pinned down with a golden-section search within a step either side.
 */
function responsePeakDb(bank: readonly Coefficients[], sampleRate: number): number {
  const at = (logF: number) => bankResponseDb(bank, Math.exp(logF), sampleRate)
  const step = Math.LN2 / PEAK_SEARCH_STEPS_PER_OCTAVE
  const top = Math.log(sampleRate / 2)

  const grid: number[] = []
  for (let logF = Math.log(PEAK_SEARCH_FLOOR_HZ); logF < top; logF += step) grid.push(logF)
  grid.push(top)
  const values = grid.map(at)
  const highest = Math.max(...values)

  let peak = highest
  values.forEach((value, index) => {
    const isBump = value >= (values[index - 1] ?? -Infinity) && value >= (values[index + 1] ?? -Infinity)
    if (!isBump || value < highest - PEAK_CANDIDATE_RANGE_DB) return
    let lo = grid[Math.max(0, index - 1)]
    let hi = grid[Math.min(grid.length - 1, index + 1)]
    for (let i = 0; i < GOLDEN_SECTION_STEPS; i++) {
      const left = hi - GOLDEN_RATIO_CONJUGATE * (hi - lo)
      const right = lo + GOLDEN_RATIO_CONJUGATE * (hi - lo)
      if (at(left) >= at(right)) hi = right
      else lo = left
    }
    peak = Math.max(peak, at((lo + hi) / 2))
  })
  return peak
}

/**
 * The filter gains that make the bank play each band's slider value at the
 * band's frequency, and the peak of the response they make.
 *
 * Newton's method on the response in dB: the first step solves the
 * linearized interaction, and each refinement corrects what the filters'
 * slight non-linearity left over. A flat equalizer returns exact zeros, so
 * every biquad is an identity and the path stays bit-transparent.
 */
export function designEq(bands: readonly EqualizerBand[], sampleRate: number): EqDesign {
  const targets = bands.map((band) => band.gain)
  if (targets.every((gain) => gain === 0)) {
    return { filterGains: targets.map(() => 0), peakDb: 0 }
  }

  const frequencies = bands.map((band) => band.frequency)
  const specs = eqFilterSpecs(frequencies)
  const jacobian = interactionMatrix(specs, frequencies, sampleRate)

  let gains = solveLinear(jacobian, targets).map(clampFilterGain)
  for (let step = 0; step < MAX_REFINEMENTS; step++) {
    const bank = bankCoefficients(specs, gains, sampleRate)
    const errors = frequencies.map((frequency, i) => targets[i] - bankResponseDb(bank, frequency, sampleRate))
    if (errors.every((error) => Math.abs(error) < MATCH_TOLERANCE_DB)) break
    const correction = solveLinear(jacobian, errors)
    gains = gains.map((gain, i) => clampFilterGain(gain + correction[i]))
  }

  return { filterGains: gains, peakDb: responsePeakDb(bankCoefficients(specs, gains, sampleRate), sampleRate) }
}
