import { readAudioIdentity } from "@/lib/audio-identity"
import { MetadataExtractor } from "@/lib/metadata-extractor"
import { copyKey, isSameByName, type SongCopy, type SongName } from "@/lib/song-copies"
import { normalizeName } from "@/lib/sync/song-match"

import { readJson } from "./json-object"
import { parseLibraryIndex } from "./library-index-schema"
import { INDEX_KEY, LIBRARY_PREFIX, fileNameOfKey, isAudioKey } from "./library-keys"
import type { R2Object } from "./list-parse"
import type { R2Client } from "./r2"
import { R2HeaderSource, R2RangeSource } from "./r2-source"

/**
 * Looks for a song among the ones the cloud library holds, so that saving it
 * again stores nothing. Server only.
 *
 * Most songs are known from the index. One stored moments ago is not in it
 * yet, as songs are indexed when a device next lists the library, so any such
 * file that goes by the song's name is read here and now. Without that, a
 * song asked for twice in a row was stored twice.
 *
 * A copy that is cut short does not count: a whole one is worth storing.
 */

export interface HeldSong extends SongCopy {
  key: string
}

/** The library as it stands, with what is known of each song that could be one of `fileNames`. */
export async function readHeldSongs(client: R2Client, fileNames: readonly string[], signal: AbortSignal): Promise<HeldSong[]> {
  const [objects, { value: index }] = await Promise.all([
    client.list(LIBRARY_PREFIX),
    readJson(client, INDEX_KEY, parseLibraryIndex, signal),
  ])

  const names = new Set(fileNames.map(normalizeName))
  const held: HeldSong[] = []
  const unread: R2Object[] = []
  for (const object of objects) {
    if (!isAudioKey(object.key)) continue
    const entry = index.entries[object.key]
    if (entry?.etag === object.etag) {
      if (!entry.rejected) held.push({ ...entry.tags, audioId: entry.audioId, incomplete: entry.incomplete, key: object.key })
    } else if (names.has(normalizeName(fileNameOfKey(object.key)))) {
      unread.push(object)
    }
  }
  const read = await Promise.all(unread.map((object) => readSong(client, object, signal)))
  return [...held, ...read.filter((song) => song !== null)]
}

/** A song not in the index yet, or null when its file cannot be read now. That is no reason to refuse a save. */
async function readSong(client: R2Client, { key, size }: R2Object, signal: AbortSignal): Promise<HeldSong | null> {
  try {
    const [{ metadata }, identity] = await Promise.all([
      MetadataExtractor.extractFromSource(new R2RangeSource(client, key, fileNameOfKey(key), size, signal)),
      readAudioIdentity(new R2HeaderSource(client, key, size, signal), size),
    ])
    return { ...metadata, ...identity, key }
  } catch (error) {
    if (signal.aborted) throw error
    console.warn(`Could not read ${key} to compare it:`, error)
    return null
  }
}

/** The song in `held` that goes by the same name, artist, album and length. */
export function findByName(held: readonly HeldSong[], song: SongName): HeldSong | undefined {
  return held.find((other) => !other.incomplete && isSameByName(other, song))
}

/** The song in `held` with the same audio on the same album. */
export function findByAudio(held: readonly HeldSong[], copy: SongCopy): HeldSong | undefined {
  const key = copyKey(copy)
  return key === null ? undefined : held.find((other) => copyKey(other) === key)
}
