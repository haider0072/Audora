import { storedArtRef } from "@/lib/album-art-ref"
import { readFileIdentity } from "@/lib/audio-identity"
import { MetadataExtractor } from "@/lib/metadata-extractor"
import { PlaylistStorage } from "@/lib/playlist-storage"
import type { Song } from "@/lib/song"
import type { HeldCopies } from "@/lib/song-copies"

/**
 * Keep a file on this device as a song of the library: read its tags and
 * which audio it holds, store the file and its cover, and return the song to
 * add. Client only.
 *
 * Given the songs already `held` here, returns null for another copy of one,
 * storing nothing, and otherwise holds this one from then on. Throws what
 * reading or storing throws, `StorageFullError` among them.
 */
export async function storeLocalSong(songId: string, file: File): Promise<Song>
export async function storeLocalSong(songId: string, file: File, held: HeldCopies): Promise<Song | null>
export async function storeLocalSong(songId: string, file: File, held?: HeldCopies): Promise<Song | null> {
  // Pure binary reading, no Audio element, so it works in background tabs.
  // Loudness is measured at first play instead: OfflineAudioContext is
  // throttled in background tabs and would hold an import up.
  const [identity, metadata] = await Promise.all([readFileIdentity(file), MetadataExtractor.extractMetadata(file)])
  const cover = metadata.albumArt
  try {
    const copy = { ...identity, album: metadata.album }
    if (held?.has(copy)) return null
    held?.hold(copy)

    await PlaylistStorage.storeSongFile(songId, file)
    if (cover) await PlaylistStorage.storeAlbumArt(songId, cover)
  } finally {
    // The extractor's object URL was only a vehicle for the bytes. The song
    // keeps a reference instead, so an import of a thousand files leaves a
    // thousand references behind rather than a thousand live URLs, each
    // pinning its blob.
    if (cover) URL.revokeObjectURL(cover)
  }
  return { ...metadata, ...identity, id: songId, file, url: "", albumArt: cover && storedArtRef(songId) }
}
