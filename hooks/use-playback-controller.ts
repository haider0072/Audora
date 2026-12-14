"use client"

import { useCallback, useEffect, useRef, useState, type RefObject } from "react"

import type { Song } from "@/lib/song"
import type { RollDirection } from "@/components/player/rolling-text"
import type { useAudioEngine } from "@/hooks/use-audio-engine"
import type { usePlaylistManager } from "@/hooks/use-playlist-manager"
import { toast } from "@/hooks/use-toast"
import { eqBiquads } from "@/lib/eq-design"
import type { EqualizerBand } from "@/lib/eq-presets"
import { LoudnessAnalyzer } from "@/lib/loudness-analyzer"
import { equalizerKey, needsEqualizedMeasure, needsLoudnessMeasure, normalizationFor } from "@/lib/normalization"
import { createMediaUrl, releaseMediaUrl, songSource, type PlayableSource } from "@/lib/media-source"
import { waitForCanPlay } from "@/lib/utils"

/** A song's loudness measures, as they are kept on the song. */
type SongLoudness = Partial<Pick<Song, "loudnessLUFS" | "gainCorrection" | "truePeakDb" | "equalizedLoudness">>

/**
 * The rate a song is measured at before the output exists. Loudness does
 * not depend on the rate, so the source measure is good at any; the
 * equalized one waits for the output's own.
 */
const RATE_BEFORE_OUTPUT = 44100

type AudioEngine = ReturnType<typeof useAudioEngine>
type PlaylistManager = ReturnType<typeof usePlaylistManager>

interface TransportHandlers {
  ended: () => void
  nearEnd: () => void
}

/**
 * Stable callbacks for the audio engine's track events. The engine is created
 * before the controller that handles those events, so the engine gets these,
 * and the controller points them at its latest handlers once it exists.
 */
export function useTransportEvents() {
  const handlers = useRef<TransportHandlers>({ ended: () => {}, nearEnd: () => {} })
  const onEnded = useCallback(() => handlers.current.ended(), [])
  const onNearEnd = useCallback(() => handlers.current.nearEnd(), [])
  return { handlers, onEnded, onNearEnd }
}

export type TransportEvents = ReturnType<typeof useTransportEvents>

interface SelectOptions {
  /** The song follows on from the last one: gapless when it was preloaded. */
  isAutoAdvance?: boolean
  /**
   * Played off the queue, so the library carries on from where it was once
   * the queue is done. An advance to a queued song is; so is a queued song picked.
   */
  fromQueue?: boolean
  /** Which way the change reads on screen: 1 forward, -1 back. */
  direction?: RollDirection
}

interface PlaybackControllerOptions {
  audioRef: RefObject<HTMLAudioElement | null>
  engine: AudioEngine
  playlist: PlaylistManager
  normalizationEnabled: boolean
  /** The equalizer as set. With normalization on, songs are also measured through it. */
  equalizerBands: readonly EqualizerBand[]
  preloadUpcomingSongs: () => void
  /** True while this device follows another in a sync session: track changes then come from the host. */
  isFollowingRef: RefObject<boolean>
  events: TransportEvents
}

function errorName(error: unknown): string | undefined {
  return error instanceof DOMException || error instanceof Error ? error.name : undefined
}

/** Wait out a `play()` still in flight. One that a newer load interrupted is expected. */
async function settlePendingPlay(pending: Promise<void> | null) {
  if (!pending) return
  try {
    await pending
  } catch (error) {
    if (errorName(error) !== "AbortError") console.error("Play promise error:", error)
  }
}

/** Tell the listener why a song did not start, unless they caused it themselves. */
function reportPlaybackError(error: unknown) {
  const name = errorName(error)
  if (name === "AbortError") return
  if (name === "NotAllowedError") {
    // The browser wants a fresh tap before it plays (mobile autoplay rules).
    toast({ title: "Tap play to start", description: "The browser needs a tap before this song can play." })
    return
  }
  console.error("Error playing song:", error)
  toast({ title: "This song couldn't play", variant: "destructive" })
}

/**
 * Choosing and transporting songs, shared by the desktop and phone players.
 *
 * A pick answers in the same frame: `displaySong` switches to it at once, and
 * `isLoading` holds until its sound starts. The audio path is unchanged — a
 * preloaded next song still swaps in gaplessly, a pick while music plays
 * still crossfades in once the new song can play, and a pick from silence
 * loads straight into the primary element.
 */
export function usePlaybackController({
  audioRef,
  engine,
  playlist,
  normalizationEnabled,
  equalizerBands,
  preloadUpcomingSongs,
  isFollowingRef,
  events,
}: PlaybackControllerOptions) {
  const {
    isPlaying, setIsPlaying, playPromiseRef, initializeAudioContext, play, pause, sampleRate,
    applyNormalization, preloadNextSong, swapToPreloaded, resetGaplessState, isPreloaded, crossfadeTo,
  } = engine
  const { currentSong, setCurrentSong, setSongs, storedSongs, sortedSongs, getNextSong, getPreviousSong, notifySongSelected } =
    playlist

  /** The song picked but not yet heard. */
  const [pendingSong, setPendingSong] = useState<Song | null>(null)
  const [direction, setDirection] = useState<RollDirection>(1)
  const selectionRef = useRef<AbortController | null>(null)
  /** The song preloaded into the idle element for a gapless advance. */
  const gaplessNextRef = useRef<Song | null>(null)
  /**
   * Each song's loudness measures this session, under way or done, by song
   * and equalizer curve; null for one that failed. A preload and the pick
   * that follows share one measure, a song's older copy finds the measure
   * its list entry got, and a file that cannot be measured is not decoded
   * again on every play.
   */
  const measuresRef = useRef(new Map<string, Promise<SongLoudness | null>>())
  /** The curve songs are measured through: the one the engine plays, at the output's rate. Null while flat. */
  const eqKey = sampleRate === null ? null : equalizerKey(equalizerBands, sampleRate)
  /** The latest curve, for a queued measure to see whether it is still wanted. */
  const eqKeyRef = useRef(eqKey)
  useEffect(() => {
    eqKeyRef.current = eqKey
  }, [eqKey])

  /** Let go of the outgoing song's media URL, unless the incoming song reuses it. */
  const releaseOutgoingUrl = useCallback(
    (incoming: Song) => {
      if (currentSong?.url !== incoming.url) releaseMediaUrl(currentSong?.url)
    },
    [currentSong?.url],
  )

  /** Point the primary element at a song's source and make it the current song. */
  const loadIntoPrimary = useCallback(
    (audio: HTMLAudioElement, song: Song, source: PlayableSource) => {
      const audioUrl = createMediaUrl(source)
      setCurrentSong({ ...song, url: audioUrl })
      audio.src = audioUrl
      audio.load()
    },
    [setCurrentSong],
  )

  /** The picked song is now the one playing. */
  const commit = useCallback(
    (song: Song, isAutoAdvance: boolean, fromQueue: boolean) => {
      releaseOutgoingUrl(song)
      setCurrentSong(song)
      setIsPlaying(true)
      notifySongSelected(song, isAutoAdvance, fromQueue)
      preloadUpcomingSongs()
    },
    [releaseOutgoingUrl, setCurrentSong, setIsPlaying, notifySongSelected, preloadUpcomingSongs],
  )

  /**
   * Keep a song's measures on its list entry, and so on the device. A
   * measure through a curve that is no longer on is left off, so the entry
   * holds the curve that is on, the one worth keeping.
   */
  const keepMeasure = useCallback(
    (songId: string, measure: SongLoudness): SongLoudness => {
      const { equalizedLoudness, ...asIs } = measure
      const kept: SongLoudness = equalizedLoudness?.eqKey === eqKeyRef.current ? measure : asIs
      const fields = Object.keys(kept) as (keyof SongLoudness)[]
      setSongs((prev) => {
        const entry = prev.find((s) => s.id === songId)
        // Asked for twice before it landed, the entry holds it already.
        if (!entry || fields.every((field) => entry[field] === kept[field])) return prev
        return prev.map((s) => (s === entry ? { ...s, ...kept } : s))
      })
      return kept
    },
    [setSongs],
  )

  /**
   * Measure a song for normalization if it is on: as it is, if it has no
   * current measure, and through the equalizer curve that is on, if it has
   * not been measured through that one. Both come from one decode. The
   * measures are kept on the song, and the promise resolves to them; null
   * when there is nothing to measure, measuring failed, or the curve changed
   * before the song's turn came. Measuring is lazy, on first play or preload,
   * because it decodes the whole file into memory.
   */
  const measureLoudness = useCallback(
    (song: Song): Promise<SongLoudness | null> | null => {
      if (!normalizationEnabled || !song.file) return null
      const source = needsLoudnessMeasure(song)
      const curve = needsEqualizedMeasure(song, eqKey) ? eqKey : null
      if (!source && curve === null) return null
      const cacheKey = `${song.id}|${curve ?? ""}`
      let measuring = measuresRef.current.get(cacheKey)
      if (!measuring) {
        // A curve is only named once the output exists, so then this is its rate.
        const rate = sampleRate ?? RATE_BEFORE_OUTPUT
        measuring = LoudnessAnalyzer.analyze(song.file, {
          sampleRate: rate,
          source,
          equalizer: curve === null ? null : eqBiquads(equalizerBands, rate),
          isWanted: () => curve === null || eqKeyRef.current === curve,
        })
          .then(({ source: asIs, equalized }): SongLoudness => ({
            ...(asIs ? { loudnessLUFS: asIs.lufs ?? undefined, gainCorrection: asIs.gainCorrection, truePeakDb: asIs.truePeakDb } : {}),
            ...(equalized && curve !== null
              ? { equalizedLoudness: { eqKey: curve, gainCorrection: equalized.gainCorrection, truePeakDb: equalized.truePeakDb } }
              : {}),
          }))
          .catch((error: unknown) => {
            // Dropped for a curve that is no longer on: not a failure, so it may be asked for again.
            if (errorName(error) === "AbortError") {
              measuresRef.current.delete(cacheKey)
              return null
            }
            console.warn("Loudness analysis failed; playing without a correction:", error)
            return null
          })
        measuresRef.current.set(cacheKey, measuring)
      }
      // Kept on every ask, not only the first: a curve switched back to finds
      // its measure here after the song has given it up for another curve's.
      return measuring.then((measure) => (measure ? keepMeasure(song.id, measure) : null))
    },
    [normalizationEnabled, eqKey, sampleRate, equalizerBands, keepMeasure],
  )

  /** Hand the engine a song's measures; it picks the one that matches what is playing. */
  const normalize = useCallback((song: Song) => applyNormalization(normalizationFor(song)), [applyNormalization])

  const selectSong = useCallback(
    async (
      song: Song,
      { isAutoAdvance = false, fromQueue = isAutoAdvance, direction: changeDirection = 1 }: SelectOptions = {},
    ) => {
      // A newer pick supersedes this one at every await below.
      selectionRef.current?.abort()
      const abort = new AbortController()
      selectionRef.current = abort
      const isCurrent = () => !abort.signal.aborted

      setDirection(changeDirection)
      // A preloaded next song swaps in at once, so it needs no loading state.
      const expectsGapless = isAutoAdvance && isPreloaded && gaplessNextRef.current?.id === song.id
      if (!expectsGapless) setPendingSong(song)

      await settlePendingPlay(playPromiseRef.current)
      if (!isCurrent()) return

      // A song measured already plays at its level at once; one still being
      // measured takes its correction as soon as the measure is in.
      normalize(song)
      void measureLoudness(song)?.then((measure) => {
        if (measure && isCurrent()) normalize({ ...song, ...measure })
      })

      if (expectsGapless && gaplessNextRef.current?.id === song.id) {
        gaplessNextRef.current = null
        if (swapToPreloaded()) {
          commit(song, isAutoAdvance, fromQueue)
          return
        }
        setPendingSong(song) // the swap fell through; load it the slow way
      }
      gaplessNextRef.current = null

      const source = songSource(song)
      if (!source) {
        console.error("Song has neither a local file nor a cloud copy:", song.id)
        toast({ title: "This song can't be played", variant: "destructive" })
        setPendingSong(null)
        return
      }

      // While something plays, blend into the new song through the idle
      // element. False means there is nothing to fade from (or crossfade is
      // off), and the song loads normally below.
      const faded = await crossfadeTo(source, abort.signal)
      if (!isCurrent()) return
      if (faded) {
        commit(song, isAutoAdvance, fromQueue)
        setPendingSong(null)
        return
      }

      // Load into the primary element. The song's correction is already applied
      // above, and a loudness analysis that finished meanwhile has set a fresher one.
      resetGaplessState()
      releaseOutgoingUrl(song)
      preloadUpcomingSongs()
      setIsPlaying(false)
      notifySongSelected(song, isAutoAdvance, fromQueue)

      const audio = audioRef.current
      if (!audio) {
        setCurrentSong(song)
        setPendingSong(null)
        return
      }
      audio.pause()
      loadIntoPrimary(audio, song, source)

      try {
        await waitForCanPlay(audio)
        if (!isCurrent()) return
        initializeAudioContext()
        playPromiseRef.current = audio.play()
        await playPromiseRef.current
        if (isCurrent()) setIsPlaying(true)
      } catch (error) {
        if (!isCurrent()) return
        setIsPlaying(false)
        reportPlaybackError(error)
      } finally {
        if (isCurrent()) setPendingSong(null)
      }
    },
    [
      audioRef, isPreloaded, playPromiseRef, measureLoudness, normalize,
      swapToPreloaded, crossfadeTo, resetGaplessState, initializeAudioContext, setIsPlaying,
      commit, releaseOutgoingUrl, loadIntoPrimary, notifySongSelected, preloadUpcomingSongs, setCurrentSong,
    ],
  )

  /**
   * The current song's correction, kept up after the pick: a song restored
   * from the last session, normalization turned on mid-song, a new
   * equalizer curve to measure the song through, and a measure landing
   * while the song plays all come through here. While a pick is
   * loading the pick owns the correction (selectSong), so this waits.
   */
  useEffect(() => {
    if (!currentSong || pendingSong) return
    let live = true
    normalize(currentSong)
    void measureLoudness(currentSong)?.then((measure) => {
      if (measure && live) normalize({ ...currentSong, ...measure })
    })
    return () => {
      live = false
    }
  }, [currentSong, pendingSong, normalize, measureLoudness])

  /**
   * Put the current song into the primary element when nothing is loaded.
   * After a restored session the playlist holds a song but no element has a
   * source yet, so anything that starts playback has to cover that case — the
   * play button and, in a sync session, the follower.
   */
  const ensureSourceLoaded = useCallback(async () => {
    const audio = audioRef.current
    const source = songSource(currentSong)
    if (!audio || audio.src || !currentSong || !source) return

    resetGaplessState() // load into the primary element
    loadIntoPrimary(audio, currentSong, source)
    await waitForCanPlay(audio)
  }, [audioRef, currentSong, resetGaplessState, loadIntoPrimary])

  /** Make `song` the current song again, paused, with its source loading so it is ready to play. */
  const restoreSong = useCallback(
    (song: Song) => {
      const audio = audioRef.current
      const source = songSource(song)
      if (audio && source) loadIntoPrimary(audio, song, source)
      else setCurrentSong(song)
    },
    [audioRef, loadIntoPrimary, setCurrentSong],
  )

  // The saved song, while it waits for the cloud library to bring it. A song
  // picked in the meantime wins over it. Looked for among every copy kept: the
  // library may show another copy of it since.
  const [awaitedSongId, setAwaitedSongId] = useState<string | null>(null)
  if (awaitedSongId && (currentSong || pendingSong)) setAwaitedSongId(null)
  const awaitedSong =
    awaitedSongId && !currentSong && !pendingSong ? storedSongs.find((song) => song.id === awaitedSongId) : undefined

  useEffect(() => {
    if (awaitedSong) restoreSong(awaitedSong)
  }, [awaitedSong, restoreSong])

  /**
   * Bring back the song that was current when the app last closed. One stored
   * on this device is back at once. One that lives only in the cloud comes
   * back when the cloud library arrives.
   */
  const resumeSession = useCallback(
    (current: Song | null, savedSongId?: string) => {
      if (current) restoreSong(current)
      else setAwaitedSongId(savedSongId ?? null)
    },
    [restoreSong],
  )

  const startPlayback = useCallback(async () => {
    try {
      await ensureSourceLoaded()
      initializeAudioContext()
      await play()
    } catch (error) {
      setIsPlaying(false)
      reportPlaybackError(error)
    }
  }, [ensureSourceLoaded, initializeAudioContext, play, setIsPlaying])

  const togglePlayPause = useCallback(async () => {
    if (!currentSong) return
    await settlePendingPlay(playPromiseRef.current)
    if (isPlaying) pause()
    else await startPlayback()
  }, [currentSong, isPlaying, pause, playPromiseRef, startPlayback])

  // The Next button and a song ending take the same path, so a preloaded next
  // song swaps in gaplessly either way.
  const skipToNext = useCallback(() => {
    // A follower takes track changes from the host. Advancing on its own would
    // race the host's own advance and leave the two devices on different songs.
    if (isFollowingRef.current) return
    const next = getNextSong()
    if (next) void selectSong(next, { isAutoAdvance: true, direction: 1 })
  }, [getNextSong, isFollowingRef, selectSong])

  const skipToPrevious = useCallback(() => {
    const previous = getPreviousSong()
    if (previous) void selectSong(previous, { direction: -1 })
  }, [getPreviousSong, selectSong])

  const displaySong = pendingSong ?? currentSong

  // The list handler reads these through a ref so its identity never changes:
  // a new handler would re-render every row, and a pick changes all three.
  const listState = useRef({ selectSong, displaySongId: displaySong?.id, sortedSongs })
  useEffect(() => {
    listState.current = { selectSong, displaySongId: displaySong?.id, sortedSongs }
  }, [selectSong, displaySong?.id, sortedSongs])

  /** A pick from the list rolls the way it moves through the list. */
  const handleSongSelect = useCallback((song: Song) => {
    const { selectSong: select, displaySongId, sortedSongs: order } = listState.current
    const from = displaySongId ? order.findIndex((s) => s.id === displaySongId) : -1
    const to = order.findIndex((s) => s.id === song.id)
    void select(song, { direction: from !== -1 && to < from ? -1 : 1 })
  }, [])

  /** A queued song picked from the queue: it plays now, and the library then carries on from where it was. */
  const playFromQueue = useCallback((song: Song) => {
    void listState.current.selectSong(song, { fromQueue: true })
  }, [])

  /**
   * Preload the next song into the idle element so the change is gapless,
   * and measure it meanwhile, so it starts at its normalized level.
   */
  const prepareGaplessNext = useCallback(() => {
    const next = getNextSong()
    const source = songSource(next)
    if (next && source) {
      gaplessNextRef.current = next
      preloadNextSong(source)
      void measureLoudness(next)
    }
  }, [getNextSong, preloadNextSong, measureLoudness])

  useEffect(() => {
    events.handlers.current = { ended: skipToNext, nearEnd: prepareGaplessNext }
  }, [events, skipToNext, prepareGaplessNext])

  return {
    selectSong,
    handleSongSelect,
    playFromQueue,
    resumeSession,
    startPlayback,
    togglePlayPause,
    skipToNext,
    skipToPrevious,
    /** What the screen shows as playing: the pick, from the moment it is made. */
    displaySong,
    /** A picked song is loading. */
    isLoading: pendingSong !== null,
    /** Which way the last change reads on screen. */
    direction,
  }
}
