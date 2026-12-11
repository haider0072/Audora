/**
 * Which songs loudness normalization can act on, and with what. The
 * measuring is `lib/loudness-analyzer`; the gain itself is applied by the
 * audio engine (`applyNormalization`).
 *
 * A song has up to two measures. The source measure is of the file as it
 * is. The equalized measure is of the song through the equalizer curve
 * that is on, since an equalizer changes both how loud a song is and how
 * high its peaks reach. With the equalized measure the engine brings the
 * song exactly to the target, as heard. Until it is in, the engine works
 * from the source measure and turns the signal down by the curve's own
 * peak first, which is safe but leaves the song short of the target.
 */

import { isFlat, type EqualizerBand } from "@/lib/eq-presets"
import type { Song } from "@/lib/song"

/** The loudness every song is brought to, as streaming services use. */
export const NORMALIZATION_TARGET_LUFS = -14

/** A correction to the target in dB, and the true peak in dBTP of what it was measured on. */
export interface NormalizationLevel {
  gainDb: number
  /** Absent for digital silence, or when no peak is known; such a song is never lifted. */
  truePeakDb?: number
}

/** What the engine can normalize a song with. */
export interface NormalizationLevels {
  /** The song as it is; absent until it has a current measure. */
  source?: NormalizationLevel
  /** The song through the equalizer curve named by `eqKey`. */
  equalized?: NormalizationLevel & { eqKey: string }
}

/**
 * The name of an equalizer curve at an output rate, for matching a song's
 * equalized measure to what is playing. The same sliders shape a slightly
 * different curve at each rate, so the rate is part of it. Null for a flat
 * equalizer, which leaves the song as it is.
 */
export function equalizerKey(bands: readonly EqualizerBand[], sampleRate: number): string | null {
  if (isFlat(bands)) return null
  return `${sampleRate}:${bands.map((band) => `${band.frequency}=${band.gain}`).join(",")}`
}

/**
 * Whether a song still needs its source measure. A true peak is the mark of
 * the current measurement: a song measured before it (a plain RMS, not
 * BS.1770) has a loudness but no peak, and is measured again.
 */
export function needsLoudnessMeasure(song: Song): boolean {
  return song.truePeakDb === undefined
}

/** Whether a song still needs measuring through the curve named `eqKey`; never for a flat one. */
export function needsEqualizedMeasure(song: Song, eqKey: string | null): boolean {
  return eqKey !== null && song.equalizedLoudness?.eqKey !== eqKey
}

const levelOf = (gainDb: number, truePeakDb: number | null): NormalizationLevel => ({
  gainDb,
  truePeakDb: truePeakDb ?? undefined,
})

/** What the engine should normalize a song with: the measures it has, and nothing stale. */
export function normalizationFor(song: Song): NormalizationLevels {
  const levels: NormalizationLevels = {}
  if (!needsLoudnessMeasure(song)) levels.source = levelOf(song.gainCorrection ?? 0, song.truePeakDb ?? null)
  if (song.equalizedLoudness) {
    const { eqKey, gainCorrection, truePeakDb } = song.equalizedLoudness
    levels.equalized = { ...levelOf(gainCorrection, truePeakDb), eqKey }
  }
  return levels
}
