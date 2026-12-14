"use client"

import { useCallback, useEffect, useRef } from "react"

import {
  readPendingSaves,
  removePendingSave,
  SAVE_LIFETIME_MS,
  type PendingSave,
  type PendingTrack,
} from "@/lib/cloud/pending-saves"

/** How often the library is listed again while a save is waited for. */
const CHECK_EVERY_MS = 20_000

/**
 * How a resumed save ended: the song is in the library, it never showed up,
 * or the tab that is saving it gave up on it.
 */
export type ResumedSaveOutcome = "saved" | "missing" | "dropped"

interface ResumedSavesOptions {
  /** The cloud library is signed in, so it can be listed. */
  cloudReady: boolean
  isSaved: (track: PendingTrack) => boolean
  /** List the cloud library again. */
  refresh: () => void
  /** Saves found under way as the page opened. */
  onResume: (tracks: PendingTrack[]) => void
  onSettle: (track: PendingTrack, outcome: ResumedSaveOutcome) => void
}

/**
 * Follow the saves to the cloud that were under way when the page last
 * closed. Nothing says when the server finishes one, so the library is listed
 * again every so often until the song is in it, or it has had its time.
 */
export function useResumedCloudSaves(options: ResumedSavesOptions): void {
  const { cloudReady, isSaved } = options
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })

  /** Saves still waited for. Nothing is drawn from it, so it is no state. */
  const waiting = useRef<PendingSave[]>([])

  const settle = useCallback((save: PendingSave, outcome: ResumedSaveOutcome) => {
    waiting.current = waiting.current.filter((other) => other !== save)
    removePendingSave(save.track.id)
    latest.current.onSettle(save.track, outcome)
  }, [])

  useEffect(() => {
    waiting.current = readPendingSaves()
    if (waiting.current.length > 0) latest.current.onResume(waiting.current.map((save) => save.track))
  }, [])

  // The library has changed: look for the songs in it.
  useEffect(() => {
    for (const save of waiting.current) if (isSaved(save.track)) settle(save, "saved")
  }, [isSaved, settle])

  useEffect(() => {
    if (!cloudReady || waiting.current.length === 0) return
    const timer = setInterval(() => {
      const pending = new Set(readPendingSaves().map((save) => save.track.id))
      for (const save of waiting.current) {
        if (!pending.has(save.track.id)) settle(save, "dropped")
        // One more listing follows the end of its time, and has been seen by the next check.
        else if (Date.now() - save.startedAt > SAVE_LIFETIME_MS + CHECK_EVERY_MS) settle(save, "missing")
      }
      // Once more after a save another tab has finished, so its song shows here too.
      latest.current.refresh()
      if (waiting.current.length === 0) clearInterval(timer)
    }, CHECK_EVERY_MS)
    return () => clearInterval(timer)
  }, [cloudReady, settle])
}
