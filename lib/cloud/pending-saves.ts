import type { DownloadTrack } from "@/lib/download-file"

/**
 * The saves to the cloud that are under way, kept in this browser so a page
 * that reloads meanwhile still knows of them: the server goes on with a save
 * after the page that asked for it is gone. Client only.
 */

const STORAGE_KEY = "audora_cloud_saves"

/** How long a save can take: the server gives each one five minutes. */
export const SAVE_LIFETIME_MS = 5 * 60 * 1000

/** What finding the song again takes. */
export type PendingTrack = Pick<DownloadTrack, "id" | "title" | "artist" | "albumTitle" | "duration">

export interface PendingSave {
  track: PendingTrack
  startedAt: number
}

function isPendingSave(value: unknown): value is PendingSave {
  const save = value as PendingSave | null
  return (
    typeof save?.startedAt === "number" &&
    typeof save.track?.id === "string" &&
    typeof save.track.title === "string" &&
    typeof save.track.artist === "string"
  )
}

export function readPendingSaves(): PendingSave[] {
  try {
    const saves: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]")
    return Array.isArray(saves) ? saves.filter(isPendingSave) : []
  } catch (error) {
    console.warn("Could not read the cloud saves under way:", error)
    return []
  }
}

function write(saves: PendingSave[]): void {
  try {
    if (saves.length === 0) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(saves))
  } catch (error) {
    // Only a reload during the save would miss it.
    console.warn("Could not note a cloud save under way:", error)
  }
}

export function addPendingSave({ id, title, artist, albumTitle, duration }: PendingTrack, now: number = Date.now()): void {
  const others = readPendingSaves().filter((save) => save.track.id !== id)
  write([...others, { track: { id, title, artist, albumTitle, duration }, startedAt: now }])
}

let leaving = false
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    leaving = true
  })
  window.addEventListener("pageshow", () => {
    leaving = false
  })
}

/**
 * Whether the page is going away, which ends its requests. A save that fails
 * then has not failed: the server still has it.
 */
export function isPageLeaving(): boolean {
  return leaving
}

export function removePendingSave(trackId: string): void {
  write(readPendingSaves().filter((save) => save.track.id !== trackId))
}
