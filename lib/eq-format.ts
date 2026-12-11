/** The equalizer's values as the Sound sheet sets them: decibels, frequencies, and the headroom they take. */

import { designEq } from "@/lib/eq-design"
import type { EqualizerBand } from "@/lib/eq-presets"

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
 * The sample rate the Sound panel describes the headroom at. The engine
 * designs at the device's own rate; between 44.1, 48 and 96 kHz the curve's
 * peak moves by hundredths of a dB, under the tenth the panel shows.
 */
const DESCRIBED_SAMPLE_RATE = 48000

/**
 * What the engine does to keep the equalizer from clipping, in a line: it
 * turns the signal down before the equalizer by the highest point of the
 * curve the filters play, and normalization lifts a quiet song no further
 * than its own peaks allow (hooks/use-audio-engine.ts,
 * `updateGainStructure`). The preamp is applied on top of that, so a
 * positive one is the one thing that can still clip.
 */
export function describeHeadroom(bands: readonly EqualizerBand[], preampDb: number, normalization: boolean): string {
  // In the tenths the panel shows: a peak that rounds to 0.0 takes no headroom worth naming.
  const peak = Math.round(designEq(bands, DESCRIBED_SAMPLE_RATE).peakDb * 10) / 10
  const parts = [peak > 0 ? `Headroom ${formatDb(-peak)} dB for the curve's highest point` : "No boost, so no headroom taken"]
  if (normalization) parts.push("a quiet song lifted only as far as its peaks allow")
  parts.push(preampDb > 0 ? `the preamp's ${formatDb(preampDb)} dB can clip` : "no clipping, no limiter")
  return parts.join(" · ")
}
