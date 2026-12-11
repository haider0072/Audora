/**
 * Where things sit on the Sound panel's equalizer graph
 * (components/sound/eq-graph.tsx), which is drawn over the faders.
 *
 * Across, a place is counted in bands: 0 is the first band's fader, n − 1
 * the last one's, and the frequency between two neighbours runs on a log
 * scale, so every band's frequency sits over its own fader. Beyond the ends
 * it runs on an octave to a fader's width, so the graph spans half a fader
 * either side: 32/√2 ≈ 23 Hz to 16k·√2 ≈ 23 kHz.
 *
 * Up and down, the curve is in dB as the faders move, so it runs through
 * every knob; the spectrum behind it is in dBFS over a range of its own.
 *
 * Coordinates are in a square of GRAPH_SIZE units that the drawing
 * stretches over the faders.
 */

/** The side of the square the graph is drawn in. */
export const GRAPH_SIZE = 1000

/** Points drawn across each fader's width. */
const POINTS_PER_BAND = 16

/** The spectrum's range, in dBFS of one analyser bin: the floor at the foot, the ceiling at the top. */
export const SPECTRUM_FLOOR_DB = -100
export const SPECTRUM_CEILING_DB = -20

/** The frequency at a place across the bands. */
export function frequencyAt(place: number, frequencies: readonly number[]): number {
  const last = frequencies.length - 1
  if (place <= 0) return frequencies[0] * 2 ** place
  if (place >= last) return frequencies[last] * 2 ** (place - last)
  const below = Math.floor(place)
  return frequencies[below] * (frequencies[below + 1] / frequencies[below]) ** (place - below)
}

/** The places the graph is drawn at, from half a fader before the first band to half a fader past the last. */
export function graphPlaces(bandCount: number): number[] {
  const count = bandCount * POINTS_PER_BAND
  return Array.from({ length: count + 1 }, (_, i) => i / POINTS_PER_BAND - 0.5)
}

/** A place's distance across the graph. */
export function xAt(place: number, bandCount: number): number {
  return ((place + 0.5) / bandCount) * GRAPH_SIZE
}

/** A gain's height, as a fader of ±`limit` dB places its knob: +limit at the top, 0 in the middle. */
export function yForGain(db: number, limit: number): number {
  return ((1 - db / limit) / 2) * GRAPH_SIZE
}

/** A spectrum level's height, held within the graph. */
export function yForLevel(dbfs: number): number {
  const share = (SPECTRUM_CEILING_DB - dbfs) / (SPECTRUM_CEILING_DB - SPECTRUM_FLOOR_DB)
  return Math.min(1, Math.max(0, share)) * GRAPH_SIZE
}

const point = (x: number, y: number) => `${x.toFixed(1)},${y.toFixed(1)}`

/** A line through heights, one per place of `graphPlaces`. */
export function linePath(heights: readonly number[], bandCount: number): string {
  const places = graphPlaces(bandCount)
  return `M${heights.map((y, i) => point(xAt(places[i], bandCount), y)).join("L")}`
}

/** The area between a line through heights and a level across the graph. */
export function areaPath(heights: readonly number[], bandCount: number, baseline: number): string {
  return `${linePath(heights, bandCount)}L${point(GRAPH_SIZE, baseline)}L${point(0, baseline)}Z`
}

/**
 * Which analyser bins each place of the graph reads. A place takes the
 * loudest bin within its share of the axis; in the lowest octaves, where
 * a place is narrower than a bin, it reads between the two bins around its
 * frequency instead. A place past Nyquist reads nothing.
 */
export interface SpectrumPlan {
  /** First and last bin inside each place's share; `from > to` when none is. */
  from: Int32Array
  to: Int32Array
  /** The place's frequency in bins, for reading between two; NaN past Nyquist. */
  at: Float64Array
}

export function planSpectrum(frequencies: readonly number[], sampleRate: number, binCount: number): SpectrumPlan {
  const places = graphPlaces(frequencies.length)
  const binHz = sampleRate / (2 * binCount)
  const half = 1 / (2 * POINTS_PER_BAND)
  const plan: SpectrumPlan = {
    from: new Int32Array(places.length),
    to: new Int32Array(places.length),
    at: new Float64Array(places.length),
  }
  places.forEach((place, i) => {
    const at = frequencyAt(place, frequencies) / binHz
    // Bin 0 is DC, which no music carries.
    plan.from[i] = Math.max(1, Math.ceil(frequencyAt(place - half, frequencies) / binHz))
    plan.to[i] = Math.min(binCount - 1, Math.floor(frequencyAt(place + half, frequencies) / binHz))
    plan.at[i] = at < binCount - 1 ? at : NaN
  })
  return plan
}

/** A level read between two bins' levels; silent (−∞) if either is, rather than undefined. */
function between(below: number, above: number, share: number): number {
  if (below === -Infinity || above === -Infinity) return -Infinity
  return below + (above - below) * share
}

/** Each place's level in dBFS from one frame of the analyser's bins, with `offsetDb` added; −∞ where there is none. */
export function spectrumLevels(plan: SpectrumPlan, bins: Float32Array, offsetDb: number): number[] {
  return Array.from(plan.at, (at, i) => {
    let level = -Infinity
    if (plan.from[i] <= plan.to[i]) {
      for (let bin = plan.from[i]; bin <= plan.to[i]; bin++) level = Math.max(level, bins[bin])
    } else if (!Number.isNaN(at)) {
      const below = Math.floor(at)
      level = between(bins[below], bins[below + 1], at - below)
    }
    return level + offsetDb
  })
}
