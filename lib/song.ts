import type { AudioIdentity } from "@/lib/audio-identity"
import type { CloudSongRef } from "@/lib/cloud/types"
import type { AudioMetadata } from "@/lib/metadata-extractor"

/**
 * A song's loudness as heard through one equalizer curve, measured while
 * normalization is on (lib/normalization). Only the curve that is on is kept.
 */
export interface EqualizedLoudness {
  /** The curve and output rate it was measured for (`equalizerKey`). */
  eqKey: string
  /** dB that brings the equalized song to the normalization target. */
  gainCorrection: number
  /** True peak of the equalized song in dBTP; null for digital silence. */
  truePeakDb: number | null
}

/** A song in the library: its tags and stream info, which audio it is, and where that lives. */
export interface Song extends AudioMetadata, AudioIdentity {
  id: string
  /** The audio itself. Absent for a song that lives only in the cloud library. */
  file?: File
  url: string
  /** Original file name. Set on restored and cloud songs; fresh imports read `file.name`. */
  fileName?: string
  /** Present when this song is in the cloud library, whether or not it is also local. */
  cloud?: CloudSongRef
  /** Cover sized for list rows. Cloud songs only; everything else draws `albumArt` at every size. */
  albumArtThumb?: string
  /** Loudness through the equalizer, for normalization with a curve on. */
  equalizedLoudness?: EqualizedLoudness
}

/** `songs` with `song` added, in place of any it already has under that id. */
export function withSong(songs: readonly Song[], song: Song): Song[] {
  return [...songs.filter((other) => other.id !== song.id), song]
}
