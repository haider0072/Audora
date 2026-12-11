/** The equalizer's values as the Sound sheet sets them: decibels, frequencies, and the headroom they take. */

import { designEq } from "@/lib/eq-design"
import { isFlat, type EqualizerBand } from "@/lib/eq-presets"
import { NORMALIZATION_TARGET_LUFS } from "@/lib/normalization"

const MINUS = "−"

/** A gain in dB to one decimal, signed the way audio gear marks it: +1.5, −1.5, 0.0. */
export function formatDb(db: number): string {
  const rounded = Math.round(db * 10) / 10
  if (rounded > 0) return `+${rounded.toFixed(1)}`
  if (rounded < 0) return `${MINUS}${Math.abs(rounded).toFixed(1)}`
  return "0.0"
}

/** A gain typed in, with a typed or a typographic minus; null for anything that isn't a number. */
export function parseDb(raw: string): number | null {
  const text = raw.trim().replace(/[−–]/g, "-").replace(/\s*dB$/i, "")
  if (text === "") return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

/** A band's frequency as a fader's label: 32, 500, 1k, 16k. */
export function formatFrequency(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : String(hz)
}

/**
 * The sample rate the Sound panel describes the equalizer at: the headroom
 * always, and the curve until the output exists and gives its own. The
 * engine designs at the device's own rate; between 44.1, 48 and 96 kHz the
 * curve's peak moves by hundredths of a dB, under the tenth the panel shows.
 */
export const DESCRIBED_SAMPLE_RATE = 48000

/** The loudness normalization brings songs to, as the Sound panel names it. */
export const NORMALIZATION_TARGET_LABEL = `${formatDb(NORMALIZATION_TARGET_LUFS)} LUFS`

/**
 * What the engine does to keep the equalizer from clipping, in a line
 * (hooks/use-audio-engine.ts, `updateGainStructure`):
 * - Normalization off: it turns the signal down before the equalizer by the
 *   highest point of the curve the filters play.
 * - Normalization on: it measures each song through the curve and sets one
 *   gain that brings it to the target as far as its true peak allows, so
 *   the curve takes no headroom of its own.
 * The preamp is applied on top of either, so a positive one is the one thing
 * that can still clip.
 */
export function describeHeadroom(bands: readonly EqualizerBand[], preampDb: number, normalization: boolean): string {
  const parts: string[] = []
  if (normalization) {
    const measured = isFlat(bands) ? "Each song" : "Each song measured through this curve, then"
    parts.push(`${measured} brought to ${NORMALIZATION_TARGET_LABEL} as far as its peaks allow`)
  } else {
    // In the tenths the panel shows: a peak that rounds to 0.0 takes no headroom worth naming.
    const peak = Math.round(designEq(bands, DESCRIBED_SAMPLE_RATE).peakDb * 10) / 10
    parts.push(peak > 0 ? `Headroom ${formatDb(-peak)} dB for the curve's highest point` : "No boost, so no headroom taken")
  }
  parts.push(preampDb > 0 ? `the preamp's ${formatDb(preampDb)} dB can clip` : "no clipping, no limiter")
  return parts.join(" · ")
}
