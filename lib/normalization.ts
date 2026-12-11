/**
 * Which songs loudness normalization can act on, and with what. The
 * measuring is `lib/loudness-analyzer`; the gain itself is applied by the
 * audio engine (`applyNormalization`).
 */

import type { Song } from "@/lib/song"

/**
 * Whether a song still needs measuring. A true peak is the mark of the
 * current measurement: a song measured before it (a plain RMS, not BS.1770)
 * has a loudness but no peak, and is measured again.
 */
export function needsLoudnessMeasure(song: Song): boolean {
  return song.truePeakDb === undefined
}

/** The correction and true peak the engine should apply for a song; nothing for one not measured the current way. */
export function normalizationFor(song: Song): { gainDb: number; truePeakDb?: number } {
  if (needsLoudnessMeasure(song)) return { gainDb: 0 }
  return { gainDb: song.gainCorrection ?? 0, truePeakDb: song.truePeakDb ?? undefined }
}
