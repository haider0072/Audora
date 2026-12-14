"use client"

import { useEffect, useRef, type Dispatch, type SetStateAction } from "react"

import { readAudioIdentity, type AudioIdentity } from "@/lib/audio-identity"
import type { Song } from "@/lib/song"
import { runBounded } from "@/lib/run-bounded"
import { readStreamDetails, STREAM_INFO_FORMATS } from "@/lib/stream-info"

/** Files read at once. Each read is a few headers from local storage; the bound only keeps them from queuing all together. */
const CONCURRENCY = 8

/** What a song's file says that was not read when the song was stored. */
type FileFacts = AudioIdentity & Pick<Song, "sampleRate" | "bitDepth" | "bitrate">

function formatOf(song: Song): string {
  return song.format?.toUpperCase() ?? ""
}

function lacksStreamInfo(song: Song): boolean {
  return (song.sampleRate === undefined || song.bitDepth === undefined) && STREAM_INFO_FORMATS.has(formatOf(song))
}

/** Only FLAC says which audio it holds. */
function lacksIdentity(song: Song): boolean {
  return song.audioId === undefined && formatOf(song) === "FLAC"
}

async function readFacts(song: Song, file: File): Promise<FileFacts> {
  const stream = lacksStreamInfo(song) ? await readStreamDetails(file, file.size, song.duration) : null
  const identity = lacksIdentity(song) ? await readAudioIdentity(file, file.size) : {}
  return {
    ...identity,
    ...(stream && {
      sampleRate: stream.sampleRate,
      bitDepth: stream.bitDepth,
      bitrate: stream.bitrate ?? song.bitrate,
    }),
  }
}

async function readFactsOf(songs: readonly Song[]): Promise<Map<string, FileFacts>> {
  const found = new Map<string, FileFacts>()
  await runBounded(songs, CONCURRENCY, async (song) => {
    const file = song.file!
    try {
      const facts = await readFacts(song, file)
      if (Object.keys(facts).length > 0) found.set(song.id, facts)
    } catch (error) {
      // The stored file could not be read now; it is tried again on the next visit.
      console.warn(`Could not read the stream info of ${file.name}:`, error)
    }
  })
  return found
}

/**
 * Songs stored before stream info was read, or before copies of a song were
 * known by their audio, lack one or both. Read them from the headers of each
 * one's stored file and fold them into the list, which saves them with the
 * rest of the playlist, so each song is read once. A song is tried once per
 * visit: one whose headers say nothing is left as it is.
 */
export function useStreamInfoBackfill(songs: Song[], setSongs: Dispatch<SetStateAction<Song[]>>) {
  const attempted = useRef(new Set<string>())

  useEffect(() => {
    const due = songs.filter(
      (song) => song.file && (lacksStreamInfo(song) || lacksIdentity(song)) && !attempted.current.has(song.id),
    )
    if (due.length === 0) return
    for (const song of due) attempted.current.add(song.id)

    void readFactsOf(due).then((found) => {
      if (found.size === 0) return
      setSongs((list) =>
        list.map((song) => {
          const facts = found.get(song.id)
          return facts ? { ...song, ...facts } : song
        }),
      )
    })
  }, [songs, setSongs])
}
