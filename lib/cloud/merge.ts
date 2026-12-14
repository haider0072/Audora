import type { Song } from "@/lib/song"
import { copyKey } from "@/lib/song-copies"
import { trackSyncKey } from "@/lib/sync/song-match"

import type { CloudSong, CloudSongRef } from "./types"

/**
 * Folding the cloud library into this device's song list.
 *
 * The list the player works from holds both kinds of song, because the queue,
 * shuffle, and every view operate on one array. Two rules keep that safe:
 *
 * - A track this device already has stays the local song and merely gains a
 *   `cloud` reference. It keeps playing from the local copy — instant, no
 *   network — and appears once.
 * - A track only the cloud has becomes a song with no `file`. Such songs are
 *   never persisted (see `isCloudOnlySong`): restore drops any song whose audio
 *   blob is missing, so persisting one would delete it on the next reload.
 *
 * Tracks are matched by `trackSyncKey` — normalized file name plus byte size —
 * the same identity two-device playback uses, so an identical file matches no
 * matter which device or folder it came from. Failing that they are matched by
 * `copyKey`, the audio itself, so a copy that was tagged or named differently
 * is still the same track.
 *
 * The list may still hold several copies of a song, on this device or in the
 * cloud; `onePerSong` picks the one that is shown.
 */

export function isCloudOnlySong(song: Pick<Song, "file" | "cloud">): boolean {
  return !song.file && !!song.cloud
}

function cloudRef(cloud: CloudSong): CloudSongRef {
  return { key: cloud.key, streamUrl: cloud.streamUrl }
}

function sameRef(a: CloudSongRef | undefined, b: CloudSongRef | undefined): boolean {
  return a?.key === b?.key && a?.streamUrl === b?.streamUrl
}

export function cloudSongToSong(cloud: CloudSong): Song {
  return {
    id: cloud.id,
    url: "",
    fileName: cloud.fileName,
    fileSize: cloud.fileSize,
    title: cloud.title,
    artist: cloud.artist,
    artists: cloud.artists,
    albumArtist: cloud.albumArtist,
    album: cloud.album,
    year: cloud.year,
    genre: cloud.genre,
    trackNumber: cloud.trackNumber,
    discNumber: cloud.discNumber,
    duration: cloud.duration,
    bitrate: cloud.bitrate,
    sampleRate: cloud.sampleRate,
    bitDepth: cloud.bitDepth,
    format: cloud.format,
    audioId: cloud.audioId,
    incomplete: cloud.incomplete,
    albumArt: cloud.artUrl,
    albumArtThumb: cloud.thumbUrl,
    cloud: cloudRef(cloud),
  }
}

/** Fields of a cloud-only song that the player sets, not its index entry. */
const PLAYER_FIELDS: ReadonlySet<keyof Song> = new Set(["url", "cloud"])

function sameField(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, i) => value === b[i])
  return a === b
}

/**
 * Whether a cloud-only song already shows everything its entry says: the same
 * object, covers and tags. One that differs is rebuilt, so an entry the
 * indexer has re-read (new tags, stream info) reaches the list.
 */
function sameCloudOnlySong(song: Song, cloud: CloudSong): boolean {
  const fresh = cloudSongToSong(cloud)
  if (!sameRef(song.cloud, fresh.cloud)) return false
  return (Object.keys(fresh) as (keyof Song)[]).every(
    (field) => PLAYER_FIELDS.has(field) || sameField(song[field], fresh[field]),
  )
}

/** What a track is known by: its file's name and size, then its audio. */
function keysOf(track: Pick<Song, "file" | "fileName" | "fileSize" | "album" | "audioId" | "incomplete">): string[] {
  return [trackSyncKey(track), copyKey(track)].filter((key): key is string => key !== null)
}

/** Every key the tracks in `cloud` are known by, to tell whether a file is already there. */
export function cloudTrackKeys(cloud: readonly CloudSong[]): Set<string> {
  return new Set(cloud.flatMap(keysOf))
}

/**
 * The song list with `cloud` merged in.
 *
 * Returns `current` itself when nothing changes, so it can run on every local
 * list change without making React re-render — or loop.
 */
export function mergeCloudLibrary(current: Song[], cloud: readonly CloudSong[]): Song[] {
  const cloudByKey = new Map<string, CloudSong>()
  const cloudTracks: CloudSong[] = []
  for (const entry of cloud) {
    const track = trackSyncKey(entry)
    // The same bytes uploaded under two keys are one track; the first key wins.
    if (!track || cloudByKey.has(track)) continue
    cloudTracks.push(entry)
    for (const key of keysOf(entry)) if (!cloudByKey.has(key)) cloudByKey.set(key, entry)
  }

  const previousCloudOnly = new Map<string, Song>()
  const localKeys = new Set<string>()
  const localIds = new Set<string>()
  const merged: Song[] = []

  for (const song of current) {
    if (isCloudOnlySong(song)) {
      previousCloudOnly.set(song.id, song)
      continue
    }

    const keys = keysOf(song)
    for (const key of keys) localKeys.add(key)
    localIds.add(song.id)

    const match = keys.map((key) => cloudByKey.get(key)).find((entry) => entry !== undefined)
    const wanted = match ? cloudRef(match) : undefined
    // Songs saved on this device before track numbers were kept came back
    // without theirs; the cloud copy of the same file still has it.
    const trackNumber = song.trackNumber ?? match?.trackNumber
    merged.push(
      sameRef(song.cloud, wanted) && trackNumber === song.trackNumber ? song : { ...song, cloud: wanted, trackNumber },
    )
  }

  for (const entry of cloudTracks) {
    // A song saved from the cloud keeps its id, so the id alone says it is here.
    if (localIds.has(entry.id) || keysOf(entry).some((key) => localKeys.has(key))) continue
    const previous = previousCloudOnly.get(entry.id)
    merged.push(previous && sameCloudOnlySong(previous, entry) ? previous : cloudSongToSong(entry))
  }

  const unchanged =
    merged.length === current.length && merged.every((song, index) => song === current[index])
  return unchanged ? current : merged
}
