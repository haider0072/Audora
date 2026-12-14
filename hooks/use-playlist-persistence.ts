import { useState, useEffect, useCallback } from "react"
import { toast } from "@/hooks/use-toast"
import { StorageManager } from "@/lib/storage"
import { PlaylistStorage } from "@/lib/playlist-storage"
import { isStoredArtRef, storedArtRef } from "@/lib/album-art-ref"
import { requestPersistentStorage, formatBytes } from "@/lib/storage-quota"
import type { Song } from "@/lib/song"
import { isValidPreset, type EqPreset, type EqualizerBand } from "@/lib/eq-presets"
import { isCloudOnlySong } from "@/lib/cloud/merge"

export interface PlaylistPersistenceData {
  songs: Song[]
  currentSongId?: string
  equalizerBands: EqualizerBand[]
  eqPresets: EqPreset[]
  activeEqPresetId?: string
  volume: number
  shuffleMode: boolean
  viewMode: "grouped" | "list"
  showEqualizer: boolean
  crossfadeDuration: number
  normalizationEnabled: boolean
  preampDb: number
}

export interface RestoredPlaylist {
  /** The songs stored on this device. */
  songs: Song[]
  /** The song that was current when the app last closed, if it is among `songs`. */
  currentSong: Song | null
  /**
   * That song's id, found or not. A song that lives only in the cloud is not
   * stored here, and arrives with the cloud library once restore has finished.
   */
  savedSongId?: string
  settings: Partial<PlaylistPersistenceData>
}

export interface UsePlaylistPersistenceOptions {
  autoSave?: boolean
  saveDelay?: number
}

export interface UsePlaylistPersistenceReturn {
  isInitialized: boolean
  isRestoringPlaylist: boolean
  restorePlaylist: () => Promise<RestoredPlaylist>
  savePlaylist: (data: PlaylistPersistenceData) => void
}

/**
 * Reclaim IndexedDB records no playlist entry points at.
 *
 * Fire-and-forget: this is maintenance, and nothing in the restore depends on
 * its outcome. An empty id list means playlist metadata did not load, in which
 * case every record would look unreachable — `sweepOrphans` refuses that input,
 * and skipping the call here keeps the intent visible at the call site too.
 */
function runOrphanSweep(knownSongIds: string[]): void {
  if (knownSongIds.length === 0) return

  PlaylistStorage.sweepOrphans(knownSongIds)
    .then((result) => {
      if (result.removedRecords === 0) return
      toast({
        title: "Storage reclaimed",
        description: `Removed ${result.removedRecords} unreachable file(s), freeing ${formatBytes(result.bytesReclaimed)}.`,
      })
    })
    .catch((error) => {
      console.error("Orphan sweep failed:", error)
    })
}

/**
 * Custom hook for persisting playlist data to IndexedDB and localStorage
 *
 * Handles:
 * - Loading saved playlist on mount
 * - Auto-saving playlist changes
 * - Restoring song files from IndexedDB
 * - Restoring album art
 * - Saving player settings
 */
export function usePlaylistPersistence(
  options: UsePlaylistPersistenceOptions = {}
): UsePlaylistPersistenceReturn {
  const { autoSave = true, saveDelay = 1000 } = options

  const [isInitialized, setIsInitialized] = useState(false)
  const [isRestoringPlaylist, setIsRestoringPlaylist] = useState(false)

  /**
   * Restore playlist from storage on mount
   */
  const restorePlaylist = useCallback(async (): Promise<RestoredPlaylist> => {
    // Captured inside the try, consumed by the sweep in the finally.
    let knownSongIds: string[] = []

    try {
      setIsRestoringPlaylist(true)

      // Ask the browser to treat the library as persistent. Without it the
      // whole offline library sits in a best-effort bucket the browser may
      // clear on its own once the disk gets tight — no prompt, no warning.
      requestPersistentStorage()
        .then((granted) => {
          console.info(`Persistent storage ${granted ? "granted" : "not granted"}`)
        })
        .catch((error) => {
          console.error("Persistent storage request failed:", error)
        })

      const savedData = StorageManager.loadData()
      const settings: Partial<PlaylistPersistenceData> = {}

      // Load player settings
      if (savedData.equalizerBands) {
        settings.equalizerBands = savedData.equalizerBands
      }

      settings.eqPresets = (savedData.eqPresets ?? []).filter(isValidPreset)
      settings.activeEqPresetId = savedData.activeEqPresetId

      if (savedData.playerSettings) {
        settings.volume = savedData.playerSettings.volume
        settings.shuffleMode = savedData.playerSettings.shuffleMode
        settings.viewMode = savedData.playerSettings.viewMode
        settings.showEqualizer = savedData.playerSettings.showEqualizer
        settings.crossfadeDuration = savedData.playerSettings.crossfadeDuration ?? 0
        settings.normalizationEnabled = savedData.playerSettings.normalizationEnabled ?? false
        settings.preampDb = savedData.playerSettings.preampDb ?? 0
      }

      // Load playlist metadata
      const playlistData = PlaylistStorage.loadPlaylistMetadata()

      // Hand the sweep the ids from metadata rather than the post-validation
      // list: a superset is the safe direction, it can only mean fewer records
      // are judged unreachable. Left empty when metadata failed to load, which
      // is what keeps the sweep from running in that state — see runOrphanSweep.
      knownSongIds = playlistData?.songs.map((song) => song.id) ?? []
      const savedSongId = playlistData?.currentSongId

      if (playlistData && playlistData.songs.length > 0) {
        const validSongs = await PlaylistStorage.validateStoredFiles(playlistData.songs)

        if (validSongs.length > 0) {
          // Restore songs from IndexedDB in parallel batches
          const BATCH_SIZE = 10
          const restoredSongs: Song[] = []

          for (let i = 0; i < validSongs.length; i += BATCH_SIZE) {
            const batch = validSongs.slice(i, i + BATCH_SIZE)
            const results = await Promise.all(
              batch.map(async (songMetadata) => {
                const file = await PlaylistStorage.getSongFile(songMetadata.id)
                if (!file) return null

                // Art is referenced, never resolved, here. Restore used to read
                // every song's art out of IndexedDB and mint an object URL for
                // it — one per song in the library, each pinning its blob for
                // the life of the page, for art that mostly never appears on
                // screen. A reference costs nothing and is resolved by whatever
                // is about to display it.
                //
                // A stored `blob:` URL is a leftover from that era: it was dead
                // the moment the page it belonged to went away, and only ever
                // meant "this song has art".
                let albumArt = songMetadata.albumArt

                if (albumArt && (albumArt.startsWith("blob:") || isStoredArtRef(albumArt))) {
                  albumArt = storedArtRef(songMetadata.id)
                }

                const artist =
                  songMetadata.artists && songMetadata.artists.length > 0
                    ? songMetadata.artists[0]
                    : songMetadata.artist

                return { ...songMetadata, artist, file, url: "", albumArt } as Song
              })
            )
            restoredSongs.push(...results.filter((s): s is Song => s !== null))
          }

          if (restoredSongs.length > 0) {
            toast({
              title: "Playlist restored",
              description: `Restored ${restoredSongs.length} song(s).`,
            })

            const currentSong = restoredSongs.find((s) => s.id === savedSongId) ?? null

            setIsInitialized(true)
            setIsRestoringPlaylist(false)

            return { songs: restoredSongs, currentSong, savedSongId, settings }
          }
        }
      }

      setIsInitialized(true)
      setIsRestoringPlaylist(false)

      return { songs: [], currentSong: null, savedSongId, settings }
    } catch (error) {
      console.error("Error loading saved data:", error)
      setIsInitialized(true)
      setIsRestoringPlaylist(false)

      return { songs: [], currentSong: null, settings: {} }
    } finally {
      // Deliberately after every restore path. The sweep holds a readwrite
      // transaction across a full scan of the store, which would queue behind
      // — and therefore delay — the reads that restore is doing.
      runOrphanSweep(knownSongIds)
    }
  }, [])

  /**
   * Save playlist to storage
   */
  const savePlaylist = useCallback((data: PlaylistPersistenceData) => {
    const {
      songs, currentSongId, equalizerBands, eqPresets, activeEqPresetId,
      volume, shuffleMode, viewMode, showEqualizer, crossfadeDuration,
      normalizationEnabled, preampDb,
    } = data

    // Serialize songs (exclude File objects). The file-identity fields
    // (name/size/lastModified) MUST come from song.file rather than the
    // Song's flat metadata — the metadata snapshot is taken on the raw
    // downloaded blob, but song.file is later replaced with the art-
    // embedded blob whose size is larger. Using the metadata `fileSize`
    // here would put a stale value in localStorage and validateStoredFiles
    // would then drop the IndexedDB entry as "mismatched" on the next
    // reload, exactly causing the "songs vanish after refresh" bug.
    // Cloud-only songs have no audio blob; restore would drop them and the
    // next save would make that permanent. They come back from the cloud
    // library on every load instead.
    const serializableSongs = songs.filter((song) => !isCloudOnlySong(song)).map((song) => ({
      id: song.id,
      title: song.title,
      artist: song.artist,
      artists: song.artists,
      album: song.album,
      year: song.year,
      trackNumber: song.trackNumber,
      genre: song.genre,
      bitrate: song.bitrate,
      sampleRate: song.sampleRate,
      bitDepth: song.bitDepth,
      audioId: song.audioId,
      incomplete: song.incomplete,
      duration: song.duration,
      albumArt: song.albumArt,
      fileSize: song.file ? song.file.size : (song.fileSize ?? 0),
      format: song.format,
      loudnessLUFS: song.loudnessLUFS,
      gainCorrection: song.gainCorrection,
      truePeakDb: song.truePeakDb,
      equalizedLoudness: song.equalizedLoudness,
      fileName: song.file ? song.file.name : "",
      fileLastModified: song.file ? song.file.lastModified : 0,
      fileType: song.file ? song.file.type : "",
    }))

    // Save playlist metadata (canonical songs store — see restorePlaylist)
    PlaylistStorage.savePlaylistMetadata(serializableSongs, currentSongId)

    // Save player settings. Songs are deliberately NOT duplicated here:
    // nothing reads StorageManager's songs and writing the full array to a
    // second localStorage key doubled the footprint of a large library.
    StorageManager.saveData({
      songs: [], // actively clear the legacy duplicate from older versions
      equalizerBands,
      eqPresets,
      activeEqPresetId,
      playerSettings: {
        volume, shuffleMode, viewMode, showEqualizer, crossfadeDuration,
        normalizationEnabled, preampDb,
      },
      currentSongId,
    })
  }, [])

  return {
    isInitialized,
    isRestoringPlaylist,
    restorePlaylist,
    savePlaylist,
  }
}

/**
 * Hook for auto-saving playlist changes
 */
export function useAutoSave(
  data: PlaylistPersistenceData | null,
  isInitialized: boolean,
  isRestoringPlaylist: boolean,
  savePlaylist: (data: PlaylistPersistenceData) => void,
  delay: number = 1000
) {
  useEffect(() => {
    if (!isInitialized || isRestoringPlaylist || !data) return

    const timeoutId = setTimeout(() => {
      // Guard: never overwrite a non-empty saved playlist with an empty one.
      // If restorePlaylist returned [] (e.g. transient IndexedDB read failure,
      // permission prompt, validation purge) the auto-save would otherwise
      // permanently nuke localStorage. Treat an empty in-memory playlist as
      // "nothing to save" instead.
      // Counted the way savePlaylist will write it: a list holding only cloud
      // songs persists as empty, and must not erase a saved local library.
      if (!data.songs.some((song) => !isCloudOnlySong(song))) {
        const existing = PlaylistStorage.loadPlaylistMetadata()
        if (existing && existing.songs.length > 0) return
      }
      savePlaylist(data)
    }, delay)

    return () => clearTimeout(timeoutId)
  }, [data, isInitialized, isRestoringPlaylist, savePlaylist, delay])
}
