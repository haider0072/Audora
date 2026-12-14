import { readAudioIdentity } from "@/lib/audio-identity"
import { MetadataExtractor } from "@/lib/metadata-extractor"
import type { SongCopy } from "@/lib/song-copies"

/**
 * What tells a file's song from others (see lib/song-copies): which audio it
 * holds, whether all of it is there, and the album its tags put it on. A file
 * that cannot say which audio it holds is not read further.
 */
export async function readSongCopy(file: File): Promise<SongCopy> {
  const identity = await readAudioIdentity(file, file.size)
  if (!identity.audioId) return identity
  const { metadata } = await MetadataExtractor.extractFromSource(file)
  return { ...identity, album: metadata.album }
}
