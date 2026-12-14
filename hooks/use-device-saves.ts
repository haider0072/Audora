"use client"

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react"

import { toast } from "@/hooks/use-toast"
import { isCloudOnlySong } from "@/lib/cloud/merge"
import { saveCloudSong } from "@/lib/cloud/save-to-device"
import type { Song } from "@/lib/song"
import { StorageFullError } from "@/lib/storage-quota"
import { formatCount } from "@/lib/utils"

/** Songs brought down at once. */
const CONCURRENCY = 2

/** The songs asked for since nothing was under way: how many, and the titles of those that are here now. */
interface Batch {
  asked: number
  saved: string[]
}

export interface DeviceSaves {
  /** Songs still to be saved, the ones coming down among them. */
  remaining: number
  /** How far the ones asked for have come, 0 to 1, counting each song the same. */
  progress: number
  /** Save songs that live only in the cloud to this device. Others, and ones already asked for, are left out. */
  save: (songs: readonly Song[]) => void
}

const IDLE = { remaining: 0, progress: 0 }

/**
 * The library with a song just saved in place of its cloud-only entry. Should
 * the entry be gone by now (signed out of the cloud, say), the song is added.
 */
function withSaved(songs: Song[], saved: Song): Song[] {
  const entry = songs.find((song) => song.id === saved.id)
  if (!entry) return [...songs, saved]
  return isCloudOnlySong(entry) ? songs.map((song) => (song === entry ? saved : song)) : songs
}

/** Songs in a message: the one's title, or how many. */
function named(titles: readonly string[]): string {
  return titles.length === 1 ? titles[0] : formatCount(titles.length, "song")
}

function titleOf(song: Song): string {
  return song.title ?? song.fileName ?? "Untitled"
}

/**
 * Saving songs from the cloud library to this device, a couple at a time.
 * Each joins the library in place of its cloud-only entry as it is done. One
 * that fails is named and the rest go on, except when there is no room left,
 * which stops them all.
 */
export function useDeviceSaves(setSongs: Dispatch<SetStateAction<Song[]>>): DeviceSaves {
  const [status, setStatus] = useState(IDLE)
  const waiting = useRef<Song[]>([])
  /** Songs coming down, by id, and how far each has come, 0 to 1. */
  const running = useRef(new Map<string, number>())
  const batch = useRef<Batch>({ asked: 0, saved: [] })
  const workers = useRef(0)
  const unmounted = useRef(new AbortController())

  useEffect(() => {
    // Made here as well: in development an effect is torn down once and run again.
    const controller = new AbortController()
    unmounted.current = controller
    return () => controller.abort()
  }, [])

  const publish = useCallback(() => {
    const total = batch.current.asked
    const remaining = waiting.current.length + running.current.size
    if (remaining === 0) return setStatus(IDLE)
    const underWay = [...running.current.values()].reduce((sum, part) => sum + part, 0)
    setStatus({ remaining, progress: (total - remaining + underWay) / total })
  }, [])

  const run = useCallback(
    async (song: Song) => {
      const { signal } = unmounted.current
      const title = titleOf(song)
      try {
        const saved = await saveCloudSong(song, {
          signal,
          onProgress: ({ percent }) => {
            running.current.set(song.id, percent / 100)
            publish()
          },
        })
        batch.current.saved.push(title)
        setSongs((songs) => withSaved(songs, saved))
      } catch (error) {
        if (signal.aborted) return
        console.error(`Could not save ${title} to this device:`, error)
        if (error instanceof StorageFullError) waiting.current = []
        toast({
          title: error instanceof StorageFullError ? "No room left on this device" : `Couldn't save ${title}`,
          description: error instanceof StorageFullError ? error.detail : error instanceof Error ? error.message : undefined,
          variant: "destructive",
        })
      }
    },
    [publish, setSongs],
  )

  /** Save waiting songs one after another until none is left. The last worker to finish says how it went. */
  const work = useCallback(async () => {
    workers.current++
    for (let song = waiting.current.shift(); song; song = waiting.current.shift()) {
      running.current.set(song.id, 0)
      publish()
      await run(song)
      running.current.delete(song.id)
      if (unmounted.current.signal.aborted) return
    }
    publish()
    if (--workers.current > 0) return

    const { saved } = batch.current
    batch.current = { asked: 0, saved: [] }
    if (saved.length === 0) return
    toast({ title: `Saved to this device: ${named(saved)}` })
  }, [publish, run])

  const save = useCallback(
    (songs: readonly Song[]) => {
      const known = new Set([...running.current.keys(), ...waiting.current.map((song) => song.id)])
      const wanted = songs.filter((song) => isCloudOnlySong(song) && !known.has(song.id))
      if (wanted.length === 0) return
      toast({ title: `Saving to this device: ${named(wanted.map(titleOf))}` })
      waiting.current.push(...wanted)
      batch.current.asked += wanted.length
      for (let i = Math.min(CONCURRENCY - workers.current, wanted.length); i > 0; i--) void work()
      publish()
    },
    [publish, work],
  )

  return { ...status, save }
}
