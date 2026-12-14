import type { AudioIdentity } from "@/lib/audio-identity"

/**
 * Copies of one song: the same audio on the same album, however each file is
 * tagged, named or sized. The library shows a song once, as its best copy,
 * and the app does not store a second one.
 *
 * The album counts because one recording can be a track of two: an album and
 * its repackage, a single and the album it led to. Those stay two songs, so
 * neither album is left with a gap.
 *
 * Pure, for the server and the browser alike.
 */

/** What names a song: its tags, or a catalog's details of it. */
export interface SongName {
  title?: string
  artist?: string
  artists?: string[]
  album?: string
  /** Seconds. */
  duration?: number
}

/** A song that may have copies. */
export interface SongCopy extends SongName, AudioIdentity {
  file?: File
  fileSize?: number
}

/** Two sources time the same song within this many seconds of each other. */
const LENGTH_TOLERANCE_SECONDS = 2

/** Words alone: sources differ in case, spacing and which quotes or dashes they type. */
function words(text: string | undefined): string {
  return (text ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
}

/** The first artist credited. Some sources list every one in a single name. */
function mainArtist({ artist, artists }: SongName): string {
  return (artists?.[0] ?? artist ?? "").split(/[;,/]/)[0]
}

/** A song by its title, main artist and album, or null without a title. */
function nameKey(song: SongName): string | null {
  const title = words(song.title)
  return title ? `${title}|${words(mainArtist(song))}|${words(song.album)}` : null
}

/**
 * Whether two songs go by the same title, artist and album, and last as long
 * where both say. Takes a song in the library and one in an online catalog
 * as the same without hearing either.
 */
export function isSameByName(a: SongName, b: SongName): boolean {
  const key = nameKey(a)
  if (key === null || key !== nameKey(b)) return false
  return !a.duration || !b.duration || Math.abs(a.duration - b.duration) <= LENGTH_TOLERANCE_SECONDS
}

/** Songs to look one up in by name, as `isSameByName` compares them. */
export class SongNames {
  private readonly songs = new Map<string, SongName[]>()

  constructor(songs: Iterable<SongName>) {
    for (const song of songs) {
      const key = nameKey(song)
      if (key) this.songs.set(key, [...(this.songs.get(key) ?? []), song])
    }
  }

  has(song: SongName): boolean {
    const key = nameKey(song)
    return key !== null && !!this.songs.get(key)?.some((other) => isSameByName(other, song))
  }
}

/** What tells copies apart: their audio, the album it is on, and whether it is all there. */
type CopyFields = AudioIdentity & Pick<SongName, "album">

/** The same for every copy of a song, whole or cut short. Null for a file whose audio is not known. */
function songKey(copy: CopyFields): string | null {
  return copy.audioId ? `${copy.audioId}|${words(copy.album)}` : null
}

/**
 * The same for every copy of a song that has as much of it: one cut short is
 * not the same as a whole one, as having it is no reason not to store the
 * song. Null for a file whose audio is not known.
 */
export function copyKey(copy: CopyFields): string | null {
  const key = songKey(copy)
  return key && copy.incomplete ? `${key}|cut` : key
}

/** Whether `a` is the copy to show over `b`: a whole one, then one on this device, then the one with more in it. */
function isBetter(a: SongCopy, b: SongCopy): boolean {
  if (!a.incomplete !== !b.incomplete) return !a.incomplete
  if (!a.file !== !b.file) return !!a.file
  return (a.fileSize ?? a.file?.size ?? 0) > (b.fileSize ?? b.file?.size ?? 0)
}

/**
 * The library with each song once: its best copy, in that copy's place.
 * A song cut short is left out when a whole one goes by the same name, even
 * one whose audio says nothing of being the same, as from another source.
 * Returns `songs` itself when every song is there once.
 */
export function onePerSong<T extends SongCopy>(songs: T[]): T[] {
  const best = new Map<string, T>()
  for (const song of songs) {
    const key = songKey(song)
    const shown = key && best.get(key)
    if (key && (!shown || isBetter(song, shown))) best.set(key, song)
  }

  // Worked out only when something is cut short, which is rare.
  const whole = songs.some((song) => song.incomplete) ? new SongNames(songs.filter((song) => !song.incomplete)) : null
  const isReplaced = (song: T) => !!song.incomplete && !!whole?.has(song)

  const shown = songs.filter((song) => {
    const key = songKey(song)
    return (!key || best.get(key) === song) && !isReplaced(song)
  })
  return shown.length === songs.length ? songs : shown
}

/** Whether `whole` stands in for `cut`, which is cut short, by its name alone. */
function replaces(whole: SongCopy, cut: SongCopy): boolean {
  return !whole.incomplete && isSameByName(whole, cut)
}

/**
 * The copies of `song` on this device that the library leaves out in its
 * favour. Removing the song has to remove them too, or one takes its place.
 */
export function hiddenCopiesOf<T extends SongCopy>(song: T, songs: readonly T[]): T[] {
  const key = songKey(song)
  return songs.filter((other) => {
    if (other === song || !other.file) return false
    return (key !== null && songKey(other) === key) || (!!other.incomplete && replaces(song, other))
  })
}

/** Where `song` is in `songs`: the song itself, or the copy shown in its place. -1 when neither is there. */
export function indexOfSong<T extends SongCopy & { id: string }>(songs: readonly T[], song: T): number {
  const index = songs.findIndex((other) => other.id === song.id)
  const key = index === -1 ? songKey(song) : null
  return key === null ? index : songs.findIndex((other) => songKey(other) === key)
}

/**
 * The songs already stored somewhere, so that another copy of one is not
 * stored beside it.
 */
export class HeldCopies {
  private readonly keys = new Set<string>()

  constructor(songs: Iterable<SongCopy>) {
    for (const song of songs) this.hold(song)
  }

  /** Take `copy` as stored. */
  hold(copy: CopyFields): void {
    const key = copyKey(copy)
    if (key) this.keys.add(key)
  }

  /** Whether storing `copy` would add nothing: it is held, or it is cut short and a whole one is. */
  has(copy: CopyFields): boolean {
    return [copyKey(copy), songKey(copy)].some((key) => key !== null && this.keys.has(key))
  }
}
