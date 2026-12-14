import { act, renderHook } from "@testing-library/react"
import { useState } from "react"

import type { Song } from "@/lib/song"
import { usePlaybackController, useTransportEvents } from "@/hooks/use-playback-controller"
import { toast } from "@/hooks/use-toast"
import { DEFAULT_EQUALIZER_BANDS } from "@/hooks/use-equalizer-manager"
import { eqBiquads } from "@/lib/eq-design"
import type { EqualizerBand } from "@/lib/eq-presets"
import { LoudnessAnalyzer } from "@/lib/loudness-analyzer"
import { equalizerKey } from "@/lib/normalization"
import { waitForCanPlay } from "@/lib/utils"

jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }))
jest.mock("@/lib/loudness-analyzer", () => ({ LoudnessAnalyzer: { analyze: jest.fn() } }))
jest.mock("@/lib/media-source", () => ({
  songSource: (song: { file?: File } | null) => (song?.file ? { kind: "file", file: song.file } : null),
  createMediaUrl: (source: { file: File }) => `blob:${source.file.name}`,
  releaseMediaUrl: jest.fn(),
}))
jest.mock("@/lib/utils", () => ({
  ...jest.requireActual("@/lib/utils"),
  waitForCanPlay: jest.fn(),
}))

function makeSong(id: string): Song {
  return { id, title: `Song ${id}`, url: "", file: new File([""], `${id}.flac`) } as Song
}

/** A promise and its resolvers, to hold an engine call open. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface Setup {
  playing?: Song | null
  crossfade?: (source: unknown, signal?: AbortSignal) => Promise<boolean>
  isPreloaded?: boolean
  /** The library to start from, when it should not be the three test songs. */
  library?: Song[]
  normalizationEnabled?: boolean
  equalizerBands?: EqualizerBand[]
  /** The output's rate; null before the audio context exists. */
  sampleRate?: number | null
}

function setup({
  playing = null,
  crossfade = async () => false,
  isPreloaded = false,
  library,
  normalizationEnabled = false,
  equalizerBands = DEFAULT_EQUALIZER_BANDS,
  sampleRate = 48000,
}: Setup = {}) {
  const songs = ["a", "b", "c"].map(makeSong)
  const audio = {
    src: "",
    pause: jest.fn(),
    load: jest.fn(),
    play: jest.fn(() => Promise.resolve()),
  } as unknown as HTMLAudioElement

  const engine = {
    isPlaying: playing !== null,
    setIsPlaying: jest.fn(),
    playPromiseRef: { current: null },
    initializeAudioContext: jest.fn(),
    play: jest.fn(() => Promise.resolve()),
    pause: jest.fn(),
    sampleRate,
    applyNormalization: jest.fn(),
    preloadNextSong: jest.fn(),
    swapToPreloaded: jest.fn(() => true),
    resetGaplessState: jest.fn(),
    isPreloaded,
    crossfadeTo: jest.fn(crossfade),
  }

  const notifySongSelected = jest.fn()
  const setSongs = jest.fn()
  const hook = renderHook(() => {
    const [currentSong, setCurrentSong] = useState<Song | null>(playing)
    // Changes when the cloud library arrives.
    const [sortedSongs, setLibrary] = useState<Song[]>(library ?? songs)
    const [bands, setBands] = useState(equalizerBands)
    const playlist = {
      currentSong,
      setCurrentSong,
      setSongs,
      storedSongs: sortedSongs,
      sortedSongs,
      getNextSong: () => songs[1],
      getPreviousSong: () => songs[0],
      notifySongSelected,
    }
    const events = useTransportEvents()
    const controller = usePlaybackController({
      audioRef: { current: audio },
      // The controller reads only the members mocked here.
      engine: engine as never,
      playlist: playlist as never,
      normalizationEnabled,
      equalizerBands: bands,
      preloadUpcomingSongs: jest.fn(),
      isFollowingRef: { current: false },
      events,
    })
    return { ...controller, currentSong, events, setLibrary, setBands }
  })
  return { hook, songs, engine, audio, notifySongSelected, setSongs }
}

beforeEach(() => {
  jest.mocked(waitForCanPlay).mockReset().mockResolvedValue(undefined)
  jest.mocked(toast).mockClear()
})

describe("usePlaybackController", () => {
  it("shows a pick at once and keeps it loading until the crossfade lands", async () => {
    const fade = deferred<boolean>()
    const { hook, songs } = setup({ playing: makeSong("x"), crossfade: () => fade.promise })

    act(() => void hook.result.current.selectSong(songs[1]))

    expect(hook.result.current.displaySong?.id).toBe("b")
    expect(hook.result.current.isLoading).toBe(true)
    expect(hook.result.current.currentSong?.id).toBe("x") // still the one you hear

    await act(async () => fade.resolve(true))

    expect(hook.result.current.currentSong?.id).toBe("b")
    expect(hook.result.current.displaySong?.id).toBe("b")
    expect(hook.result.current.isLoading).toBe(false)
  })

  it("lets a newer pick keep the screen when an older one finishes late", async () => {
    const fades = [deferred<boolean>(), deferred<boolean>()]
    let call = 0
    const { hook, songs } = setup({ playing: makeSong("x"), crossfade: () => fades[call++].promise })

    act(() => void hook.result.current.selectSong(songs[0]))
    await act(async () => {}) // let the first pick reach the crossfade
    act(() => void hook.result.current.selectSong(songs[2]))
    await act(async () => {})

    await act(async () => fades[0].resolve(true))
    expect(hook.result.current.displaySong?.id).toBe("c")
    expect(hook.result.current.isLoading).toBe(true)
    expect(hook.result.current.currentSong?.id).toBe("x")

    await act(async () => fades[1].resolve(true))
    expect(hook.result.current.currentSong?.id).toBe("c")
    expect(hook.result.current.isLoading).toBe(false)
  })

  it("loads from silence into the primary element and clears the loading state once it plays", async () => {
    const ready = deferred<void>()
    jest.mocked(waitForCanPlay).mockReturnValue(ready.promise)
    const { hook, songs, audio } = setup()

    act(() => void hook.result.current.selectSong(songs[0]))
    await act(async () => {})

    expect(hook.result.current.isLoading).toBe(true)
    expect(audio.src).toBe("blob:a.flac")

    await act(async () => ready.resolve())

    expect(audio.play).toHaveBeenCalled()
    expect(hook.result.current.isLoading).toBe(false)
    expect(hook.result.current.displaySong?.id).toBe("a")
  })

  it("reports a song that fails to load and stops showing it as loading", async () => {
    jest.mocked(waitForCanPlay).mockRejectedValue(new Error("Failed to load audio"))
    jest.spyOn(console, "error").mockImplementation(() => {})
    const { hook, songs, engine } = setup()

    await act(async () => void (await hook.result.current.selectSong(songs[0])))

    expect(hook.result.current.isLoading).toBe(false)
    expect(engine.setIsPlaying).toHaveBeenLastCalledWith(false)
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" }))
    jest.mocked(console.error).mockRestore()
  })

  it("asks for a tap, without an error, when the browser blocks playback", async () => {
    const { hook, songs, audio } = setup()
    jest.mocked(audio.play).mockRejectedValue(new DOMException("blocked", "NotAllowedError"))

    await act(async () => void (await hook.result.current.selectSong(songs[0])))

    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Tap play to start" }))
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" }))
  })

  it("swaps a preloaded next song in without a loading state", async () => {
    const { hook, songs, engine } = setup({ playing: makeSong("x"), isPreloaded: true })

    // The engine reports the end of the track: the controller preloads the next song...
    act(() => hook.result.current.events.handlers.current.nearEnd())
    expect(engine.preloadNextSong).toHaveBeenCalled()

    // ...and the song ending advances to it.
    await act(async () => hook.result.current.events.handlers.current.ended())

    expect(engine.swapToPreloaded).toHaveBeenCalled()
    expect(engine.crossfadeTo).not.toHaveBeenCalled()
    expect(hook.result.current.currentSong?.id).toBe(songs[1].id)
    expect(hook.result.current.isLoading).toBe(false)
  })

  it("reads a pick earlier in the list as a skip back, and a later one as forward", async () => {
    const { hook, songs } = setup()
    await act(async () => void (await hook.result.current.selectSong(songs[2])))

    await act(async () => hook.result.current.handleSongSelect(songs[0]))
    expect(hook.result.current.direction).toBe(-1)

    await act(async () => hook.result.current.handleSongSelect(songs[1]))
    expect(hook.result.current.direction).toBe(1)
  })

  it("plays a queued song picked from the queue as one off the queue", async () => {
    const { hook, songs, notifySongSelected } = setup({ playing: makeSong("x"), crossfade: async () => true })
    await act(async () => hook.result.current.playFromQueue(songs[2]))
    expect(notifySongSelected).toHaveBeenLastCalledWith(songs[2], false, true)
  })

  it("plays a pick from the list as a pick, and an advance as one off the queue where it was queued", async () => {
    const { hook, songs, notifySongSelected } = setup({ playing: makeSong("x"), crossfade: async () => true })
    await act(async () => hook.result.current.handleSongSelect(songs[2]))
    expect(notifySongSelected).toHaveBeenLastCalledWith(songs[2], false, false)

    await act(async () => hook.result.current.skipToNext())
    expect(notifySongSelected).toHaveBeenLastCalledWith(songs[1], true, true)
  })
})

describe("usePlaybackController resuming the last session", () => {
  it("brings back a song stored on this device at once, paused, with its source loading", () => {
    const { hook, songs, engine, audio } = setup()

    act(() => hook.result.current.resumeSession(songs[1], songs[1].id))

    expect(hook.result.current.currentSong?.id).toBe("b")
    expect(audio.src).toBe("blob:b.flac")
    expect(audio.load).toHaveBeenCalledTimes(1)
    expect(engine.play).not.toHaveBeenCalled()
  })

  it("waits for a song that lives only in the cloud, and brings it back when the cloud library arrives", () => {
    const { hook, audio } = setup({ library: [] })

    act(() => hook.result.current.resumeSession(null, "cloud"))
    expect(hook.result.current.currentSong).toBeNull()

    act(() => hook.result.current.setLibrary([makeSong("other"), makeSong("cloud")]))

    expect(hook.result.current.currentSong?.id).toBe("cloud")
    expect(audio.src).toBe("blob:cloud.flac")
    expect(audio.load).toHaveBeenCalledTimes(1)
  })

  it("keeps a song picked before the cloud library arrives", async () => {
    const { hook, songs } = setup({ library: [] })
    act(() => hook.result.current.resumeSession(null, "cloud"))

    await act(async () => void (await hook.result.current.selectSong(songs[0])))
    act(() => hook.result.current.setLibrary([songs[0], makeSong("cloud")]))

    expect(hook.result.current.currentSong?.id).toBe("a")
  })

  it("leaves the player empty when nothing was saved", () => {
    const { hook, audio } = setup()

    act(() => hook.result.current.resumeSession(null, undefined))

    expect(hook.result.current.currentSong).toBeNull()
    expect(audio.load).not.toHaveBeenCalled()
  })
})

describe("usePlaybackController and loudness normalization", () => {
  const analyze = jest.mocked(LoudnessAnalyzer.analyze)
  type Analysis = Awaited<ReturnType<typeof LoudnessAnalyzer.analyze>>

  beforeEach(() => {
    analyze.mockReset()
  })

  const songWith = (fields: Partial<Song>): Song => ({ ...makeSong("n"), ...fields })
  const asIs = (gainCorrection: number, truePeakDb: number): Analysis => ({
    source: { lufs: -14 - gainCorrection, truePeakDb, gainCorrection },
    equalized: null,
  })
  const MY_EQ = DEFAULT_EQUALIZER_BANDS.map((band, i) => ({ ...band, gain: [1.5, 2, 3, 0, -1.5, -1.5, 0, 1.5, 5.8, 5.8][i] }))
  const BASS = DEFAULT_EQUALIZER_BANDS.map((band, i) => ({ ...band, gain: [5.5, 4.5, 3.5, 2.5, 1.5, 0, 0, 0, 0, 0][i] }))

  it("measures again a song measured the old way, and applies nothing stale meanwhile", async () => {
    const measure = deferred<Analysis>()
    analyze.mockReturnValue(measure.promise)
    const song = songWith({ loudnessLUFS: -9, gainCorrection: -5 })
    const { hook, engine } = setup({ normalizationEnabled: true, library: [song] })

    await act(async () => void (await hook.result.current.selectSong(song)))

    expect(analyze).toHaveBeenCalledWith(song.file, expect.objectContaining({ source: true, equalizer: null }))
    expect(engine.applyNormalization).toHaveBeenLastCalledWith({})

    await act(async () => measure.resolve(asIs(6, -3)))

    // The gain is capped in the engine by the peak handed over here.
    expect(engine.applyNormalization).toHaveBeenLastCalledWith({ source: { gainDb: 6, truePeakDb: -3 } })
  })

  it("applies a current measure as it is, without measuring again", async () => {
    const song = songWith({ loudnessLUFS: -11, gainCorrection: -3, truePeakDb: -0.4 })
    const { hook, engine } = setup({ normalizationEnabled: true, library: [song] })

    await act(async () => void (await hook.result.current.selectSong(song)))

    expect(analyze).not.toHaveBeenCalled()
    expect(engine.applyNormalization).toHaveBeenLastCalledWith({ source: { gainDb: -3, truePeakDb: -0.4 } })
  })

  it("does not decode a song again on every play once it has failed to measure", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {})
    analyze.mockRejectedValue(new Error("undecodable"))
    const song = songWith({})
    const { hook } = setup({ normalizationEnabled: true, library: [song] })

    await act(async () => void (await hook.result.current.selectSong(song)))
    await act(async () => void (await hook.result.current.selectSong(song)))

    expect(analyze).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it("measures the next song while it preloads, and the gapless advance into it shares that measure", async () => {
    const measure = deferred<Analysis>()
    analyze.mockReturnValue(measure.promise)
    const { hook, songs, engine } = setup({ normalizationEnabled: true, isPreloaded: true, playing: makeSong("x") })

    act(() => hook.result.current.events.handlers.current.nearEnd())
    expect(analyze).toHaveBeenCalledWith(songs[1].file, expect.anything())

    await act(async () => void (await hook.result.current.selectSong(songs[1], { isAutoAdvance: true })))
    expect(engine.swapToPreloaded).toHaveBeenCalled()
    expect(analyze.mock.calls.filter(([file]) => file === songs[1].file)).toHaveLength(1)

    await act(async () => measure.resolve(asIs(4, -6)))
    expect(engine.applyNormalization).toHaveBeenLastCalledWith({ source: { gainDb: 4, truePeakDb: -6 } })
  })

  it("applies the stored correction to a song restored from the last session, without a pick", () => {
    const { engine } = setup({
      normalizationEnabled: true,
      playing: songWith({ loudnessLUFS: -11, gainCorrection: -3, truePeakDb: -0.4 }),
    })

    expect(engine.applyNormalization).toHaveBeenLastCalledWith({ source: { gainDb: -3, truePeakDb: -0.4 } })
    expect(analyze).not.toHaveBeenCalled()
  })

  it("measures the song already playing when it has no measure", async () => {
    analyze.mockResolvedValue(asIs(6, -2))
    const playing = songWith({})
    const { engine } = setup({ normalizationEnabled: true, playing })
    await act(async () => {})

    expect(analyze).toHaveBeenCalledWith(playing.file, expect.objectContaining({ sampleRate: 48000, source: true }))
    expect(engine.applyNormalization).toHaveBeenLastCalledWith({ source: { gainDb: 6, truePeakDb: -2 } })
  })

  it("leaves songs unmeasured while normalization is off", async () => {
    const { hook, songs } = setup({ equalizerBands: MY_EQ })

    await act(async () => void (await hook.result.current.selectSong(songs[0])))

    expect(analyze).not.toHaveBeenCalled()
  })

  it("measures a song as it is and through the curve that is on from one decode, and hands both over", async () => {
    analyze.mockResolvedValue({
      source: { lufs: -8.5, truePeakDb: 0.8, gainCorrection: -5.5 },
      equalized: { lufs: -6.8, truePeakDb: 6, gainCorrection: -7.2 },
    })
    const playing = songWith({})
    const { engine } = setup({ normalizationEnabled: true, playing, equalizerBands: MY_EQ })
    await act(async () => {})

    expect(analyze).toHaveBeenCalledTimes(1)
    expect(analyze).toHaveBeenCalledWith(playing.file, expect.objectContaining({
      sampleRate: 48000,
      source: true,
      equalizer: eqBiquads(MY_EQ, 48000),
    }))
    expect(engine.applyNormalization).toHaveBeenLastCalledWith({
      source: { gainDb: -5.5, truePeakDb: 0.8 },
      equalized: { gainDb: -7.2, truePeakDb: 6, eqKey: equalizerKey(MY_EQ, 48000) },
    })
  })

  it("measures only through the new curve when the equalizer changes, and hands over the new measure", async () => {
    const myEq = equalizerKey(MY_EQ, 48000)!
    const playing = songWith({
      gainCorrection: -5.5,
      truePeakDb: 0.8,
      equalizedLoudness: { eqKey: myEq, gainCorrection: -7.2, truePeakDb: 6 },
    })
    const { hook, engine } = setup({ normalizationEnabled: true, playing, equalizerBands: MY_EQ })
    expect(analyze).not.toHaveBeenCalled()

    analyze.mockResolvedValue({ source: null, equalized: { lufs: -7.5, truePeakDb: 4.2, gainCorrection: -6.5 } })
    await act(async () => hook.result.current.setBands(BASS))

    expect(analyze).toHaveBeenCalledWith(playing.file, expect.objectContaining({ source: false, equalizer: eqBiquads(BASS, 48000) }))
    expect(engine.applyNormalization).toHaveBeenLastCalledWith({
      source: { gainDb: -5.5, truePeakDb: 0.8 },
      equalized: { gainDb: -6.5, truePeakDb: 4.2, eqKey: equalizerKey(BASS, 48000) },
    })
  })

  it("lets a measure queued for a curve that has since changed be dropped, and asks again for that curve later", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {})
    const first = deferred<Analysis>()
    analyze.mockReturnValueOnce(first.promise).mockReturnValue(new Promise(() => {}))
    const playing = songWith({ gainCorrection: -5.5, truePeakDb: 0.8 })
    const { hook } = setup({ normalizationEnabled: true, playing, equalizerBands: MY_EQ })
    const firstAsk = analyze.mock.calls[0][1]
    expect(firstAsk.isWanted?.()).toBe(true)

    await act(async () => hook.result.current.setBands(BASS))
    expect(firstAsk.isWanted?.()).toBe(false)

    // Its turn came after the change, so the analyzer dropped it: not a failure, nothing kept.
    await act(async () => first.reject(new DOMException("No longer wanted", "AbortError")))
    analyze.mockClear()
    await act(async () => hook.result.current.setBands(MY_EQ))

    expect(analyze).toHaveBeenCalledTimes(1)
    expect(analyze).toHaveBeenCalledWith(playing.file, expect.objectContaining({ equalizer: eqBiquads(MY_EQ, 48000) }))
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  /** The list as the last update to it leaves `list`. */
  const lastListUpdate = (setSongs: jest.Mock, list: Song[]): Song[] => setSongs.mock.lastCall![0](list)

  it("keeps a curve's measure on the song again when the equalizer comes back to it, without measuring again", async () => {
    const myEq = { lufs: -6.8, truePeakDb: 6, gainCorrection: -7.2 }
    const bass = { lufs: -7.5, truePeakDb: 4.2, gainCorrection: -6.5 }
    analyze
      .mockResolvedValueOnce({ source: null, equalized: myEq })
      .mockResolvedValueOnce({ source: null, equalized: bass })
    const playing = songWith({ gainCorrection: -5.5, truePeakDb: 0.8 })
    const { hook, engine, setSongs } = setup({ normalizationEnabled: true, playing, equalizerBands: MY_EQ })
    await act(async () => {})
    await act(async () => hook.result.current.setBands(BASS))
    const withBass = lastListUpdate(setSongs, [playing])

    await act(async () => hook.result.current.setBands(MY_EQ))

    expect(analyze).toHaveBeenCalledTimes(2)
    const myEqMeasure = { eqKey: equalizerKey(MY_EQ, 48000), gainCorrection: -7.2, truePeakDb: 6 }
    const withMyEq = lastListUpdate(setSongs, withBass)
    expect(withMyEq[0].equalizedLoudness).toEqual(myEqMeasure)
    // Applied to a list that holds it already, the update leaves the list as it is.
    expect(lastListUpdate(setSongs, withMyEq)).toBe(withMyEq)
    expect(engine.applyNormalization).toHaveBeenLastCalledWith({
      source: { gainDb: -5.5, truePeakDb: 0.8 },
      equalized: { gainDb: -7.2, truePeakDb: 6, eqKey: myEqMeasure.eqKey },
    })
  })

  it("keeps only the source measure of one that lands after its curve was switched off", async () => {
    const first = deferred<Analysis>()
    analyze.mockReturnValueOnce(first.promise).mockReturnValue(new Promise(() => {}))
    const playing = songWith({})
    const { hook, setSongs } = setup({ normalizationEnabled: true, playing, equalizerBands: MY_EQ })

    await act(async () => hook.result.current.setBands(BASS))
    await act(async () => first.resolve({
      source: { lufs: -8.5, truePeakDb: 0.8, gainCorrection: -5.5 },
      equalized: { lufs: -6.8, truePeakDb: 6, gainCorrection: -7.2 },
    }))

    const [kept] = lastListUpdate(setSongs, [playing])
    expect(kept).toMatchObject({ loudnessLUFS: -8.5, gainCorrection: -5.5, truePeakDb: 0.8 })
    expect(kept.equalizedLoudness).toBeUndefined()
  })

  it("measures through a curve only once the output's rate is known", async () => {
    analyze.mockResolvedValue(asIs(-5.5, 0.8))
    const playing = songWith({})
    setup({ normalizationEnabled: true, playing, equalizerBands: MY_EQ, sampleRate: null })
    await act(async () => {})

    expect(analyze).toHaveBeenCalledWith(playing.file, expect.objectContaining({ sampleRate: 44100, source: true, equalizer: null }))
  })
})
