/**
 * Equalizer presets for the 10-band EQ
 * (32, 64, 125, 250, 500, 1k, 2k, 4k, 8k, 16k Hz).
 *
 * `gains` are per-band dB values in band order; `preamp` is the manual
 * pre-EQ gain in dB (auto-headroom is applied on top by the audio engine,
 * so boost-heavy presets don't clip).
 */

/** One band of the equalizer: its centre frequency in Hz, its gain in dB, and its name. */
export interface EqualizerBand {
  frequency: number
  gain: number
  label: string
}

/** The furthest a band, or the preamp, moves either way, in dB. */
export const EQ_GAIN_LIMIT = 12

/** A gain held within the equalizer's reach, ±EQ_GAIN_LIMIT dB. */
export function clampGain(db: number): number {
  return Math.max(-EQ_GAIN_LIMIT, Math.min(EQ_GAIN_LIMIT, db))
}

/** Whether every band sits at 0 dB, so the equalizer leaves the sound as it is. */
export function isFlat(bands: readonly EqualizerBand[]): boolean {
  return bands.every((band) => band.gain === 0)
}

export interface EqPreset {
  id: string
  name: string
  /** Per-band gain in dB, same order as DEFAULT_EQUALIZER_BANDS (10 entries). */
  gains: number[]
  /** Manual preamp in dB. */
  preamp: number
  /** Built-in presets can't be deleted or overwritten. */
  builtIn?: boolean
  /** What a built-in preset is made for, where it is made for one listener or device. */
  description?: string
}

export const EQ_BAND_COUNT = 10

export const BUILT_IN_PRESETS: EqPreset[] = [
  { id: "flat", name: "Flat", gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], preamp: 0, builtIn: true },
  {
    id: "my-eq",
    name: "My EQ",
    gains: [1.5, 2, 3, 0, -1.5, -1.5, 0, 1.5, 5.8, 5.8],
    preamp: 0,
    builtIn: true,
    description: "Your own curve, carried over from Poweramp.",
  },
  // Sony SRS-XB100 standing upright, driver firing up. No measurement of it is
  // published, so this is inferred from reviews and the driver's geometry, not
  // fitted. Bass stays flat below ~100 Hz: the speaker reaches only ~60 Hz and
  // compresses its bass at high volume, so a boost there just feeds the
  // limiter; 125 Hz gets 1 dB of body instead. Mids stay flat. The 4-16 kHz lift makes up for listening far off
  // the axis of a small upward driver, kept small because on-axis reviews call
  // the treble sizzly and every dB of boost lowers the preamp.
  {
    id: "xb100",
    name: "XB100 Speaker",
    gains: [0, 0, 1, 0, 0, 0, 0, 1, 1.5, 1],
    preamp: 0,
    builtIn: true,
    description: "Made for the Sony XB100 standing upright, from reviews rather than a measurement.",
  },
  // Correction for Soundcore Liberty 5 earbuds on their default "Anker
  // Signature" sound, fitted through this EQ's own curve to the DHRME
  // measurement in AutoEq, against AutoEq's in-ear target plus 2 dB of bass
  // below ~100 Hz. It pulls down the 50-125 Hz boom, partly fills the dip
  // near 200 Hz and tames the early 2 kHz ear-gain peak. Above 6 kHz the
  // measurement depends on coupler and fit, so the treble stays near flat.
  {
    id: "liberty-5",
    name: "Liberty 5 Earbuds",
    gains: [-0.2, -3.4, -0.5, 2.2, -1.3, 0, -1.6, 0.3, 0.8, 0.6],
    preamp: 0,
    builtIn: true,
    description: "Made for Soundcore Liberty 5 earbuds on their default sound, from a measurement.",
  },
  { id: "bass-boost", name: "Bass Boost", gains: [5.5, 4.5, 3.5, 2.5, 1.5, 0, 0, 0, 0, 0], preamp: 0, builtIn: true },
  { id: "bass-reducer", name: "Bass Reducer", gains: [-5.5, -4.5, -3.5, -2.5, -1.5, 0, 0, 0, 0, 0], preamp: 0, builtIn: true },
  { id: "treble-boost", name: "Treble Boost", gains: [0, 0, 0, 0, 0, 1.5, 2.5, 3.5, 4.5, 5.5], preamp: 0, builtIn: true },
  { id: "vocal", name: "Vocal", gains: [-2, -3, -3, 1.5, 4, 4, 3, 1.5, 0, -1.5], preamp: 0, builtIn: true },
  { id: "rock", name: "Rock", gains: [5, 4, 3, 1.5, -0.5, -1, 0.5, 2.5, 3.5, 4.5], preamp: 0, builtIn: true },
  { id: "pop", name: "Pop", gains: [-1.5, -1, 0, 2, 4, 4, 2, 0, -1, -1.5], preamp: 0, builtIn: true },
  { id: "jazz", name: "Jazz", gains: [4, 3, 1.5, 2, -1.5, -1.5, 0, 1.5, 3, 4], preamp: 0, builtIn: true },
  { id: "classical", name: "Classical", gains: [4.5, 3.5, 3, 2.5, -1.5, -1.5, 0, 2.5, 3.5, 4], preamp: 0, builtIn: true },
  { id: "electronic", name: "Electronic", gains: [4.5, 4, 1.5, 0, -2, 2, 1, 1.5, 4, 5], preamp: 0, builtIn: true },
  { id: "acoustic", name: "Acoustic", gains: [5, 5, 4, 1, 2, 2, 3.5, 4, 3.5, 2], preamp: 0, builtIn: true },
]

/** Built-ins first, then the user's custom presets. */
export function getAllPresets(customPresets: EqPreset[]): EqPreset[] {
  return [...BUILT_IN_PRESETS, ...customPresets]
}

/** Sanitize a stored custom preset (defensive against hand-edited storage). */
export function isValidPreset(preset: unknown): preset is EqPreset {
  if (typeof preset !== "object" || preset === null) return false
  const p = preset as Partial<EqPreset>
  return (
    typeof p.id === "string" &&
    typeof p.name === "string" &&
    typeof p.preamp === "number" &&
    Array.isArray(p.gains) &&
    p.gains.length === EQ_BAND_COUNT &&
    p.gains.every((g) => typeof g === "number" && Number.isFinite(g))
  )
}
