"use client"

import { useState, useCallback, useMemo, useRef, useEffect } from "react"
import { useOnlineStatus } from "@/hooks/use-online-status"
import { useResumedCloudSaves, type ResumedSaveOutcome } from "@/hooks/use-resumed-cloud-saves"
import { toast } from "@/hooks/use-toast"
import { readFileIdentity } from "@/lib/audio-identity"
import { addPendingSave, isPageLeaving, removePendingSave, type PendingTrack } from "@/lib/cloud/pending-saves"
import { saveTrackToCloud } from "@/lib/cloud/save-to-cloud"
import { bodyLength, IncompleteDownloadError, readBody, saveToDownloads } from "@/lib/download-body"
import { downloadContentType, downloadExtension, downloadFileName, downloadTags, songNameOf } from "@/lib/download-file"
import { HeldCopies, isSameByName, SongNames } from "@/lib/song-copies"
import { TidalService, type SearchSource } from "@/lib/tidal-service"
import { MetadataExtractor } from "@/lib/metadata-extractor"
import { PlaylistStorage } from "@/lib/playlist-storage"
import { storedArtRef } from "@/lib/album-art-ref"
import { embedFlacMetadata } from "@/lib/flac-art-embedder"
import { hasRoomFor, StorageFullError, formatBytes } from "@/lib/storage-quota"
import type { Song } from "@/lib/song"
import {
  isDownloadActive,
  type TidalTrack,
  type TidalAlbum,
  type TidalSearchResult,
  type TidalDiscographyResult,
  type DownloadState,
  type DownloadTarget,
} from "@/lib/tidal-types"

export interface UseTidalSearchOptions {
  songs: Song[]
  onSongDownloaded: (song: Song) => void
  /**
   * Called the moment a preview begins loading/playing. The host player uses
   * this to pause its own library audio so the two don't overlap.
   */
  onPreviewStart?: () => void
  /**
   * Where downloads are saved: this device, unless the cloud library alone
   * is chosen. Read when a download is asked for, so changing it leaves the
   * downloads already waiting going where they were.
   */
  downloadTarget?: DownloadTarget
  /** The cloud library is signed in, so a song can be saved straight to it. */
  cloudReady?: boolean
  /** A song was saved straight to the cloud library; the host lists the library again to show it. */
  onSavedToCloud?: () => void
}

/** A download waiting its turn, and where it is saved. */
interface DownloadJob {
  track: TidalTrack
  target: DownloadTarget
}

export type TidalView = "search" | "album" | "artist"
export type TidalQuality = "HI_RES_LOSSLESS" | "LOSSLESS" | "HIGH"
export type SearchType = "all" | "track" | "album" | "artist"

/** What the online search last asked for, so a failure can ask again. */
type OnlineRequest = { kind: "search"; query: string } | { kind: "album" | "artist"; id: string }

/** A search or a page that didn't come back, said plainly, and what was asked for. */
export interface OnlineFailure {
  title: string
  detail: string
  request: OnlineRequest
  /** Asking again could help: the request failed, rather than the store answering that it has nothing. */
  retryable: boolean
}

const TRY_AGAIN = "Check the connection and try again."

const MAX_CONCURRENT_DOWNLOADS = 2

export function useTidalSearch(options: UseTidalSearchOptions) {
  const { songs, onSongDownloaded, onPreviewStart, downloadTarget = "device", cloudReady = false, onSavedToCloud } =
    options
  // The host's latest callbacks, read when they are called: the download
  // queue keeps the functions of the render it was made in.
  const onSongDownloadedRef = useRef(onSongDownloaded)
  const onPreviewStartRef = useRef(onPreviewStart)
  const onSavedToCloudRef = useRef(onSavedToCloud)
  useEffect(() => {
    onSongDownloadedRef.current = onSongDownloaded
    onPreviewStartRef.current = onPreviewStart
    onSavedToCloudRef.current = onSavedToCloud
  }, [onSongDownloaded, onPreviewStart, onSavedToCloud])

  // Search state
  const [searchQuery, setSearchQuery] = useState("")
  const [searchType, setSearchTypeState] = useState<SearchType>("all")
  const [searchResults, setSearchResults] = useState<TidalSearchResult | null>(null)
  const [isSearching, setIsSearching] = useState(false)
  // Only the latest search may land: an earlier one that answers late is dropped.
  const searchSeq = useRef(0)

  // Source preference (auto = merge Qobuz+Amazon, otherwise pin to one).
  // Lazy-init from localStorage so the choice survives reloads.
  const [searchSource, setSearchSourceState] = useState<SearchSource>(() => {
    if (typeof window === "undefined") return "auto"
    const saved = window.localStorage.getItem("audora_search_source")
    return saved === "qobuz" || saved === "amazon" ? saved : "auto"
  })

  // Navigation state
  const [currentView, setCurrentView] = useState<TidalView>("search")
  const [selectedAlbum, setSelectedAlbum] = useState<TidalAlbum | null>(null)
  const [selectedArtist, setSelectedArtist] = useState<TidalDiscographyResult | null>(null)
  const [isLoadingDetail, setIsLoadingDetail] = useState(false)
  const [navigationStack, setNavigationStack] = useState<TidalView[]>([])
  // Only the page asked for last may open: one that answers after Back, after
  // another page was asked for, or after the results came back, is dropped.
  const pageSeq = useRef(0)

  // Forget a page on its way: what it would open over has changed.
  const dropPendingPage = useCallback(() => {
    pageSeq.current += 1
    setIsLoadingDetail(false)
  }, [])

  // Back to the results, from any page open over them.
  const closePages = useCallback(() => {
    dropPendingPage()
    setNavigationStack((stack) => (stack.length > 0 ? [] : stack))
    setCurrentView("search")
  }, [dropPendingPage])

  // The library as it is when a download ends, which can be minutes after it was asked for.
  const songsRef = useRef(songs)
  useEffect(() => {
    songsRef.current = songs
  }, [songs])

  // Download state
  const [downloads, setDownloads] = useState<Map<string, DownloadState>>(new Map())
  const abortControllers = useRef<Map<string, AbortController>>(new Map())
  const downloadQueue = useRef<DownloadJob[]>([])
  const activeDownloads = useRef(0)
  // Every track waiting or under way, by its id. The same song has another id
  // in each store and from a pasted link, so it is also told by its name.
  const tracksUnderWay = useRef<Map<string, PendingTrack>>(new Map())

  // Paste-a-link resolve state (separate from `downloads` because resolution
  // happens before we have a track ID to key the download map by).
  const [isResolvingUrl, setIsResolvingUrl] = useState(false)

  // Quality preference
  const [quality, setQuality] = useState<TidalQuality>("HI_RES_LOSSLESS")

  // Preview-play state. We stream straight from the Lucida endpoint without
  // ever persisting to IndexedDB so the library stays clean.
  const previewAudioRef = useRef<HTMLAudioElement | null>(null)
  const [previewTrackId, setPreviewTrackId] = useState<string | null>(null)
  const [previewIsPlaying, setPreviewIsPlaying] = useState(false)
  const [previewIsLoading, setPreviewIsLoading] = useState(false)

  const stopPreview = useCallback(() => {
    const audio = previewAudioRef.current
    if (audio) {
      audio.pause()
      audio.removeAttribute("src")
      audio.load()
    }
    setPreviewTrackId(null)
    setPreviewIsPlaying(false)
    setPreviewIsLoading(false)
  }, [])

  const togglePreview = useCallback(
    (track: TidalTrack) => {
      if (typeof window === "undefined") return

      // Lazy-init the singleton audio element on first interaction so SSR
      // doesn't touch `Audio`, and so a user gesture is in scope when we
      // call play() — autoplay policy needs that.
      if (!previewAudioRef.current) {
        const a = new Audio()
        a.preload = "none"
        a.addEventListener("playing", () => {
          setPreviewIsPlaying(true)
          setPreviewIsLoading(false)
        })
        a.addEventListener("pause", () => setPreviewIsPlaying(false))
        a.addEventListener("ended", () => {
          setPreviewIsPlaying(false)
          setPreviewTrackId(null)
        })
        a.addEventListener("waiting", () => setPreviewIsLoading(true))
        a.addEventListener("canplay", () => setPreviewIsLoading(false))
        a.addEventListener("error", () => {
          setPreviewIsPlaying(false)
          setPreviewIsLoading(false)
          toast({ title: "Preview failed to load", variant: "destructive" })
        })
        previewAudioRef.current = a
      }

      const audio = previewAudioRef.current

      // Same track → toggle play/pause without re-fetching.
      if (previewTrackId === track.id) {
        if (audio.paused) {
          onPreviewStartRef.current?.()
          audio.play().catch(() => setPreviewIsLoading(false))
        } else {
          audio.pause()
        }
        return
      }

      // Switching tracks — tell the host to pause its library audio first.
      onPreviewStartRef.current?.()
      audio.pause()
      audio.src = TidalService.getStreamUrl(track.id, quality)
      setPreviewTrackId(track.id)
      setPreviewIsLoading(true)
      setPreviewIsPlaying(false)
      audio.play().catch(() => {
        setPreviewIsLoading(false)
        toast({ title: "Preview failed to start", variant: "destructive" })
      })
    },
    [previewTrackId, quality]
  )

  // Cleanup on unmount — kill any in-flight preview stream.
  useEffect(() => {
    return () => {
      const audio = previewAudioRef.current
      if (audio) {
        audio.pause()
        audio.removeAttribute("src")
        audio.load()
      }
    }
  }, [])

  // What went wrong last, until the next request
  const [error, setError] = useState<OnlineFailure | null>(null)

  const isOnline = useOnlineStatus()

  // Search. A type or source given here wins over the chosen one, so a
  // change of either can search at once, before its state has landed.
  const search = useCallback(
    async (query: string = searchQuery, choice: { type?: SearchType; source?: SearchSource } = {}) => {
      const q = query.trim()
      if (!q) return

      const seq = ++searchSeq.current
      setIsSearching(true)
      setError(null)

      const request: OnlineRequest = { kind: "search", query: q }
      try {
        const data = await TidalService.search(q, choice.type ?? searchType, 20, choice.source ?? searchSource)
        if (seq !== searchSeq.current) return
        if (data) {
          setSearchResults(data)
          closePages()
        } else {
          // The service answers null for a search that failed, and has logged why.
          setError({ title: "Couldn't search online", detail: TRY_AGAIN, request, retryable: true })
        }
      } catch (err) {
        if (seq !== searchSeq.current) return
        if (err instanceof Error && err.message.startsWith("rate_limited:")) {
          const seconds = Number(err.message.split(":")[1]) || 10
          setError({ title: "Too many searches at once", detail: `Try again in ${seconds} seconds.`, request, retryable: true })
        } else {
          console.error("Online search failed:", err)
          setError({ title: "Couldn't search online", detail: TRY_AGAIN, request, retryable: true })
        }
      } finally {
        if (seq === searchSeq.current) setIsSearching(false)
      }
    },
    [searchQuery, searchType, searchSource, closePages]
  )

  // Results for one kind can't show another: look again for what is asked.
  const setSearchType = useCallback(
    (type: SearchType) => {
      setSearchTypeState(type)
      if (searchResults && searchResults.searchType !== "all" && searchResults.searchType !== type) {
        void search(searchResults.query, { type })
      }
    },
    [searchResults, search]
  )

  // Results come from where they were asked for: another source looks again.
  const setSearchSource = useCallback(
    (source: SearchSource) => {
      if (source === searchSource) return
      setSearchSourceState(source)
      try {
        window.localStorage.setItem("audora_search_source", source)
      } catch {
        // localStorage may be disabled — preference just won't persist.
      }
      if (searchResults) void search(searchResults.query, { source })
    },
    [searchSource, searchResults, search]
  )

  // View album detail
  const viewAlbum = useCallback(async (albumId: string) => {
    const seq = ++pageSeq.current
    setIsLoadingDetail(true)
    setError(null)

    const request: OnlineRequest = { kind: "album", id: albumId }
    try {
      const data = await TidalService.getAlbum(albumId)
      if (seq !== pageSeq.current) return
      if (!data) {
        setError({ title: "This album isn't available", detail: "The store didn't send its songs.", request, retryable: false })
        return
      }
      setSelectedAlbum(data)
      setNavigationStack((prev) => [...prev, currentView])
      setCurrentView("album")
    } catch (err) {
      if (seq !== pageSeq.current) return
      console.error("Album failed to load:", err)
      setError({ title: "Couldn't open the album", detail: TRY_AGAIN, request, retryable: true })
    } finally {
      if (seq === pageSeq.current) setIsLoadingDetail(false)
    }
  }, [currentView])

  // View artist discography
  const viewArtist = useCallback(async (artistId: string) => {
    const seq = ++pageSeq.current
    setIsLoadingDetail(true)
    setError(null)

    const request: OnlineRequest = { kind: "artist", id: artistId }
    try {
      const data = await TidalService.getDiscography(artistId)
      if (seq !== pageSeq.current) return
      if (!data) {
        setError({ title: "This artist isn't available", detail: "The store didn't send their albums.", request, retryable: false })
        return
      }
      setSelectedArtist(data)
      setNavigationStack((prev) => [...prev, currentView])
      setCurrentView("artist")
    } catch (err) {
      if (seq !== pageSeq.current) return
      console.error("Artist failed to load:", err)
      setError({ title: "Couldn't open the artist", detail: TRY_AGAIN, request, retryable: true })
    } finally {
      if (seq === pageSeq.current) setIsLoadingDetail(false)
    }
  }, [currentView])

  // Ask again for what failed, where asking again could help
  const retry = useCallback(() => {
    if (!error?.retryable) return
    const { request } = error
    if (request.kind === "search") void search(request.query)
    else if (request.kind === "album") void viewAlbum(request.id)
    else void viewArtist(request.id)
  }, [error, search, viewAlbum, viewArtist])

  // Where Back goes from the page open now
  const previousView: TidalView = navigationStack[navigationStack.length - 1] ?? "search"

  // Go back in navigation
  const goBack = useCallback(() => {
    dropPendingPage()
    setNavigationStack((stack) => stack.slice(0, -1))
    setCurrentView(previousView)
  }, [previousView, dropPendingPage])

  // What the library holds: downloads to this device by the id they get, and
  // every song by its title, artist, album and length. That is how a track
  // saved straight to the cloud, under the cloud's own id, or tagged by
  // another source is known as this one; the album and the length keep a song
  // of the same name elsewhere, such as an intro, apart. A song cut short
  // does not count, so it can be downloaded again.
  const libraryIds = useMemo(() => new Set(songs.filter((song) => !song.incomplete).map((song) => song.id)), [songs])
  const libraryNames = useMemo(() => new SongNames(songs.filter((song) => !song.incomplete)), [songs])

  // Check if track is already in library
  const isInLibrary = useCallback(
    (track: PendingTrack) => libraryIds.has(`tidal-${track.id}`) || libraryNames.has(songNameOf(track)),
    [libraryIds, libraryNames]
  )

  const isUnderWay = useCallback((track: TidalTrack) => {
    if (tracksUnderWay.current.has(track.id)) return true
    const name = songNameOf(track)
    return Array.from(tracksUnderWay.current.values()).some((other) => isSameByName(songNameOf(other), name))
  }, [])

  // Refuses a track that is in the library or on its way there, saying so; true when it did.
  const refuseKnown = useCallback(
    (track: TidalTrack) => {
      if (isInLibrary(track)) toast({ title: "Already in library" })
      else if (isUnderWay(track)) toast({ title: "Already on its way", description: track.title })
      else return false
      return true
    },
    [isInLibrary, isUnderWay]
  )

  // A save to the cloud alone needs the cloud library signed in. Refuses one
  // while it is not, saying so once for everything asked for; true when it did.
  const refuseWithoutCloud = useCallback(() => {
    if (downloadTarget !== "cloud" || cloudReady) return false
    toast({
      title: "Sign in to the cloud library to save there",
      description: "Or have downloads saved on this device, in Settings.",
      variant: "destructive",
    })
    return true
  }, [downloadTarget, cloudReady])

  // Update download state helper
  const updateDownload = useCallback(
    (trackId: string, update: Partial<DownloadState>) => {
      setDownloads((prev) => {
        const next = new Map(prev)
        const existing = next.get(trackId)
        if (existing) {
          next.set(trackId, { ...existing, ...update })
        }
        return next
      })
    },
    []
  )

  // Process download queue
  const processQueue = useCallback(async () => {
    while (
      downloadQueue.current.length > 0 &&
      activeDownloads.current < MAX_CONCURRENT_DOWNLOADS
    ) {
      const job = downloadQueue.current.shift()
      if (!job) break
      activeDownloads.current++
      const run = job.target === "cloud" ? processCloudSave(job.track) : processDownload(job.track)
      run.finally(() => {
        activeDownloads.current--
        tracksUnderWay.current.delete(job.track.id)
        processQueue()
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Core download logic
  const processDownload = useCallback(
    async (track: TidalTrack) => {
      const songId = `tidal-${track.id}`

      updateDownload(track.id, { status: "downloading", progress: 0 })

      const controller = new AbortController()
      abortControllers.current.set(track.id, controller)

      let createdArtUrl: string | null = null

      try {
        const streamUrl = TidalService.getStreamUrl(track.id, quality)
        const res = await fetch(streamUrl, { signal: controller.signal })

        if (!res.ok) {
          throw new Error(`Download failed: ${res.status}`)
        }

        const contentLength = bodyLength(res)

        // Pre-flight quota check: refuse before streaming body
        if (contentLength > 0) {
          const roomCheck = await hasRoomFor(contentLength)
          if (!roomCheck.ok) {
            controller.abort()
            const shortfall = formatBytes(roomCheck.shortfall)
            updateDownload(track.id, {
              status: "error",
              error: `Storage full: need ${shortfall} more`,
            })
            toast({
              title: `Storage full: need ${shortfall}`,
              variant: "destructive",
            })
            return
          }
        }

        const chunks = await readBody(res, ({ percent, received, total }) =>
          updateDownload(track.id, { status: "downloading", progress: percent, bytesDownloaded: received, totalBytes: total }),
        )

        if (controller.signal.aborted) return

        updateDownload(track.id, { status: "processing", progress: 100 })

        // Create File object
        const contentType = downloadContentType(res.headers)
        const ext = downloadExtension(contentType)
        const isFlac = ext === "flac"
        const blob = new Blob(chunks, { type: contentType })
        // The cloud library matches its copy to this one by name and size,
        // and a download straight to the cloud is named the same way.
        const fileName = downloadFileName(track.artist, track.title, ext)
        const file = new File([blob], fileName, {
          type: contentType,
          lastModified: Date.now(),
        })

        // The source can stop halfway, and the same song can come from another one.
        const identity = await readFileIdentity(file)
        if (identity.incomplete) throw new IncompleteDownloadError()
        const onDevice = new HeldCopies(songsRef.current.filter((song) => song.file))
        if (onDevice.has({ ...identity, album: track.albumTitle })) {
          updateDownload(track.id, { status: "complete" })
          toast({ title: `Already in library: ${track.title}` })
          return
        }

        // Extract metadata from actual file
        let metadata
        try {
          metadata = await MetadataExtractor.extractMetadata(file)
        } catch {
          metadata = {
            title: track.title,
            artist: track.artist,
            album: track.albumTitle,
            genre: track.genre,
            duration: track.duration,
            format: isFlac ? "FLAC" : "AAC",
            fileSize: file.size,
          }
        }

        // Loudness analysis intentionally NOT run here: decoding a full
        // hi-res FLAC into RAM per download caused 200MB+ memory spikes.
        // The player analyzes lazily on first play, and only while
        // normalization is enabled.

        // Build Song with Tidal metadata overrides
        const song: Song = {
          ...metadata,
          ...identity,
          id: songId,
          title: track.title,
          artist: track.artist,
          album: track.albumTitle,
          genre: track.genre || metadata.genre,
          file,
          url: "",
        }

        // Fetch album art and embed metadata + art into FLAC
        let finalBlob: Blob = blob
        let artBlob: Blob | null = null

        if (track.albumCover) {
          try {
            const proxiedArtUrl = `/api/tidal/cover?url=${encodeURIComponent(track.albumCover)}`
            const artRes = await fetch(proxiedArtUrl)
            if (artRes.ok) {
              artBlob = await artRes.blob()
              const artObjUrl = URL.createObjectURL(artBlob)
              createdArtUrl = artObjUrl
              await PlaylistStorage.storeAlbumArt(songId, artObjUrl)
              // See the matching note in the DAB path: the URL was only a
              // vehicle for the bytes, and a reference is what the song keeps.
              song.albumArt = storedArtRef(songId)
              URL.revokeObjectURL(artObjUrl)
              createdArtUrl = null
            }
          } catch {
            // Continue without album art
          }
        }

        // Embed full metadata + album art into FLAC
        if (isFlac) {
          try {
            finalBlob = await embedFlacMetadata(blob, downloadTags(track), artBlob)
          } catch (err) {
            // The song is still whole without its tags, so it is saved as it came.
            console.warn(`Could not tag ${track.title}; saving it as it came:`, err)
          }
        }

        // Save file with embedded art to filesystem
        saveToDownloads(finalBlob, fileName)

        // Store audio file in IndexedDB (for library) — use art-embedded version
        const fileWithArt = finalBlob !== blob
          ? new File([finalBlob], fileName, { type: contentType, lastModified: Date.now() })
          : file
        song.file = fileWithArt
        // Keep the displayable metadata field in step with the actual File
        // so any consumer reading song.fileSize sees the embedded size.
        song.fileSize = fileWithArt.size
        await PlaylistStorage.storeSongFile(songId, fileWithArt)

        onSongDownloadedRef.current(song)

        updateDownload(track.id, { status: "complete" })
        toast({ title: `Downloaded: ${track.title}` })
      } catch (err) {
        // Revoke album art URL if one was created but download failed
        if (createdArtUrl) {
          URL.revokeObjectURL(createdArtUrl)
        }

        if (err instanceof Error && err.name === "AbortError") {
          updateDownload(track.id, { status: "cancelled" })
          return
        }

        if (err instanceof StorageFullError) {
          const shortfall = err.shortfallLabel
          console.error(`Download error for ${track.title}: storage full (need ${shortfall}):`, err)
          updateDownload(track.id, {
            status: "error",
            error: `Storage full: need ${shortfall}`,
          })
          toast({
            title: `Storage full: need ${shortfall}`,
            variant: "destructive",
          })
          return
        }

        console.error(`Download error for ${track.title}:`, err)
        updateDownload(track.id, {
          status: "error",
          error: err instanceof Error ? err.message : "Download failed",
        })
        toast({
          title: `Download failed: ${track.title}`,
          description: err instanceof IncompleteDownloadError ? `${err.message}. Try it again.` : undefined,
          variant: "destructive",
        })
      } finally {
        abortControllers.current.delete(track.id)
      }
    },
    [quality, updateDownload]
  )

  // Save a track straight to the cloud library: the server fetches, tags and
  // stores it, so nothing is kept on this device.
  const processCloudSave = useCallback(
    async (track: TidalTrack) => {
      updateDownload(track.id, { status: "saving" })
      addPendingSave(track)

      const controller = new AbortController()
      abortControllers.current.set(track.id, controller)

      try {
        const result = await saveTrackToCloud(track, controller.signal)
        // Listing the library again brings the song in, which the search then shows as in the library.
        onSavedToCloudRef.current?.()
        updateDownload(track.id, { status: "complete" })
        toast({
          title: result.status === "stored" ? `Saved to the cloud: ${track.title}` : `Already in the cloud: ${track.title}`,
        })
      } catch (err) {
        if (controller.signal.aborted) {
          updateDownload(track.id, { status: "cancelled" })
          return
        }
        console.error(`Could not save ${track.title} to the cloud:`, err)
        updateDownload(track.id, {
          status: "error",
          error: err instanceof Error ? err.message : "Could not save to the cloud",
        })
        toast({ title: `Couldn't save to the cloud: ${track.title}`, variant: "destructive" })
      } finally {
        abortControllers.current.delete(track.id)
        if (!isPageLeaving()) removePendingSave(track.id)
      }
    },
    [updateDownload]
  )

  const resumeSaves = useCallback((tracks: PendingTrack[]) => {
    for (const track of tracks) tracksUnderWay.current.set(track.id, track)
    setDownloads((prev) => {
      const next = new Map(prev)
      for (const { id, title, artist } of tracks) {
        next.set(id, { trackId: id, trackTitle: title, artist, status: "saving", progress: 0, bytesDownloaded: 0, totalBytes: 0 })
      }
      return next
    })
  }, [])

  const settleSave = useCallback(
    ({ id, title }: PendingTrack, outcome: ResumedSaveOutcome) => {
      tracksUnderWay.current.delete(id)
      if (outcome === "saved") {
        updateDownload(id, { status: "complete" })
        toast({ title: `Saved to the cloud: ${title}` })
      } else if (outcome === "missing") {
        updateDownload(id, { status: "error", error: "It never reached the cloud" })
        toast({
          title: `Not in the cloud: ${title}`,
          description: "The page reloaded while it was being saved. Save it again.",
          variant: "destructive",
        })
      } else {
        updateDownload(id, { status: "cancelled" })
      }
    },
    [updateDownload]
  )

  const listCloudAgain = useCallback(() => onSavedToCloudRef.current?.(), [])
  useResumedCloudSaves({ cloudReady, isSaved: isInLibrary, refresh: listCloudAgain, onResume: resumeSaves, onSettle: settleSave })

  /**
   * Bring a track that is already on disk back into the playlist.
   *
   * Audio can outlive its playlist entry — metadata cleared, a restore
   * interrupted, an import that never finished. Re-fetching bytes we already
   * hold is pure waste, and refusing outright would strand the user with a
   * track they own but cannot add.
   */
  const restoreStoredTrack = useCallback(
    async (songId: string, track: TidalTrack): Promise<boolean> => {
      const file = await PlaylistStorage.getSongFile(songId)
      if (!file) return false
      const identity = await readFileIdentity(file)
      if (identity.incomplete) return false

      let metadata
      try {
        metadata = await MetadataExtractor.extractMetadata(file)
      } catch {
        metadata = {
          title: track.title,
          artist: track.artist,
          album: track.albumTitle,
          genre: track.genre,
          duration: track.duration,
          format: file.type.includes("flac") ? "FLAC" : "AAC",
          fileSize: file.size,
        }
      }

      // Referenced, not resolved: an object URL here would outlive the moment
      // it was needed and pin its blob until the page went away.
      const albumArt = storedArtRef(songId)

      onSongDownloadedRef.current({
        ...metadata,
        ...identity,
        id: songId,
        title: track.title,
        artist: track.artist,
        album: track.albumTitle,
        genre: track.genre || metadata.genre,
        file,
        fileSize: file.size,
        url: "",
        albumArt,
      })

      return true
    },
    []
  )

  // Download a single track
  const downloadTrack = useCallback(
    async (track: TidalTrack) => {
      if (refuseKnown(track) || refuseWithoutCloud()) return
      const target = downloadTarget

      // React state can disagree with what is actually stored. Recover the
      // existing bytes rather than paying for them twice; fall through to a
      // real download if the record turns out to be unusable. A save to the
      // cloud alone keeps nothing here, so it has nothing here to recover.
      const songId = `tidal-${track.id}`
      if (target === "device" && (await PlaylistStorage.hasSongFile(songId))) {
        if (await restoreStoredTrack(songId, track)) {
          toast({ title: `Restored from storage: ${track.title}` })
          return
        }
      }

      // Asked for again while the storage was looked through.
      if (isUnderWay(track)) return
      tracksUnderWay.current.set(track.id, track)

      setDownloads((prev) => {
        const next = new Map(prev)
        next.set(track.id, {
          trackId: track.id,
          trackTitle: track.title,
          artist: track.artist,
          status: "queued",
          progress: 0,
          bytesDownloaded: 0,
          totalBytes: 0,
        })
        return next
      })

      downloadQueue.current.push({ track, target })
      processQueue()
    },
    [refuseKnown, isUnderWay, refuseWithoutCloud, downloadTarget, processQueue, restoreStoredTrack]
  )

  // Download from a pasted streaming URL (Amazon / Qobuz / Tidal / Deezer /
  // etc.). Resolves the link to a full track, then hands off to the normal
  // download queue so progress, art-embed, IndexedDB and playlist all behave
  // identically to a search-result download.
  const downloadFromUrl = useCallback(
    async (rawUrl: string): Promise<boolean> => {
      const url = rawUrl.trim()
      if (!url) return false

      if (!/^https?:\/\//i.test(url)) {
        toast({ title: "Enter a valid link (http/https)", variant: "destructive" })
        return false
      }
      if (refuseWithoutCloud()) return false

      setIsResolvingUrl(true)
      try {
        const track = await TidalService.resolveUrl(url)

        if (refuseKnown(track)) return false

        void downloadTrack(track)
        toast({ title: `Added: ${track.title}` })
        return true
      } catch (err) {
        toast({
          title: err instanceof Error ? err.message : "Could not resolve this link",
          variant: "destructive",
        })
        return false
      } finally {
        setIsResolvingUrl(false)
      }
    },
    [refuseKnown, refuseWithoutCloud, downloadTrack]
  )

  // Download entire album
  const downloadAlbum = useCallback(
    async (album: TidalAlbum) => {
      const tracks = album.tracks || []
      if (tracks.length === 0) {
        toast({ title: "No tracks to download", variant: "destructive" })
        return
      }
      if (refuseWithoutCloud()) return

      let queued = 0
      for (const track of tracks) {
        if (!isInLibrary(track) && !isUnderWay(track)) {
          const existing = downloads.get(track.id)
          if (!existing || ["error", "cancelled"].includes(existing.status)) {
            void downloadTrack(track)
            queued++
          }
        }
      }

      if (queued === 0) {
        toast({ title: "All tracks already in library or downloading" })
      } else {
        toast({ title: `Queued ${queued} track(s) for download` })
      }
    },
    [isInLibrary, isUnderWay, refuseWithoutCloud, downloads, downloadTrack]
  )

  // Cancel a download: stop one under way, or take one still waiting out of the queue.
  const cancelDownload = useCallback((trackId: string) => {
    const controller = abortControllers.current.get(trackId)
    if (controller) {
      // Its run ends with this, and tidies up after itself.
      controller.abort()
    } else {
      downloadQueue.current = downloadQueue.current.filter((job) => job.track.id !== trackId)
      tracksUnderWay.current.delete(trackId)
      removePendingSave(trackId)
    }
    updateDownload(trackId, { status: "cancelled" })
  }, [updateDownload])

  // Count active downloads
  const activeDownloadCount = Array.from(downloads.values()).filter(isDownloadActive).length

  return {
    // Search
    searchQuery,
    setSearchQuery,
    searchType,
    setSearchType,
    searchSource,
    setSearchSource,
    searchResults,
    isSearching,
    search,

    // Navigation
    currentView,
    previousView,
    selectedAlbum,
    selectedArtist,
    isLoadingDetail,
    viewAlbum,
    viewArtist,
    goBack,
    closePages,

    // Downloads
    downloads,
    downloadTrack,
    downloadFromUrl,
    isResolvingUrl,
    downloadAlbum,
    cancelDownload,
    activeDownloadCount,

    // Library check
    isInLibrary,

    // Quality
    quality,
    setQuality,

    // Error
    error,
    retry,

    // Online
    isOnline,

    // Preview-play
    previewTrackId,
    previewIsPlaying,
    previewIsLoading,
    togglePreview,
    stopPreview,
  }
}

export type UseTidalSearchReturn = ReturnType<typeof useTidalSearch>
