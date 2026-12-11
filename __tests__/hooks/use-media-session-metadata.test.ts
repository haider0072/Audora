import { act, renderHook } from "@testing-library/react"

import { useMediaSessionMetadata } from "@/hooks/use-media-session-metadata"
import { AlbumArtCache } from "@/lib/album-art-cache"
import { storedArtRef } from "@/lib/album-art-ref"
import type { Song } from "@/lib/song"

jest.mock("@/lib/album-art-cache", () => ({
  AlbumArtCache: { getCachedAlbumArt: jest.fn(), acquireAlbumArt: jest.fn(), releaseAlbumArt: jest.fn() },
}))

const cache = jest.mocked(AlbumArtCache)

/** jsdom has no Media Session; this records what the hook hands it. */
class FakeMediaMetadata {
  constructor(readonly init: MediaMetadataInit) {}
}
const session = { metadata: null as FakeMediaMetadata | null }

beforeAll(() => {
  Object.defineProperty(navigator, "mediaSession", { value: session, configurable: true })
  ;(global as { MediaMetadata?: unknown }).MediaMetadata = FakeMediaMetadata
})

afterAll(() => {
  delete (navigator as { mediaSession?: unknown }).mediaSession
  delete (global as { MediaMetadata?: unknown }).MediaMetadata
})

beforeEach(() => {
  jest.resetAllMocks()
  cache.getCachedAlbumArt.mockReturnValue(null)
  session.metadata = null
})

function song(id: string, fields: Partial<Song> = {}): Song {
  return { id, title: `Song ${id}`, artist: "Artist", album: "Album", url: "", albumArt: storedArtRef(id), ...fields } as Song
}

/** A promise and its resolver, to hold a cover load open. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => (resolve = res))
  return { promise, resolve }
}

const shown = () => session.metadata?.init

describe("useMediaSessionMetadata", () => {
  it("names the song at once, and gives the cover as a URL the system can load once it is resolved", async () => {
    const cover = deferred<string | null>()
    cache.acquireAlbumArt.mockReturnValue(cover.promise)

    renderHook(() => useMediaSessionMetadata(song("a")))
    expect(shown()).toEqual({ title: "Song a", artist: "Artist", album: "Album", artwork: [] })
    expect(cache.acquireAlbumArt).toHaveBeenCalledWith("a", storedArtRef("a"))

    await act(async () => cover.resolve("blob:cover-a"))
    expect(shown()?.artwork).toEqual([{ src: "blob:cover-a" }])
  })

  it("shows a cover the player already holds at once, without loading it again", () => {
    cache.getCachedAlbumArt.mockReturnValue("blob:cover-a")

    renderHook(() => useMediaSessionMetadata(song("a")))

    expect(shown()?.artwork).toEqual([{ src: "blob:cover-a" }])
    expect(cache.acquireAlbumArt).not.toHaveBeenCalled()
  })

  it("never hands over a stored-art reference: no cover until it resolves, and none if it cannot", async () => {
    cache.acquireAlbumArt.mockResolvedValue(null)

    const { unmount } = renderHook(() => useMediaSessionMetadata(song("a")))
    await act(async () => {})

    expect(shown()?.artwork).toEqual([])
    unmount()
    expect(cache.releaseAlbumArt).not.toHaveBeenCalled()
  })

  it("lets the cover go when the song changes, and drops one that lands after", async () => {
    const late = deferred<string | null>()
    cache.acquireAlbumArt.mockResolvedValueOnce("blob:cover-a").mockReturnValueOnce(late.promise)
    const { rerender } = renderHook(({ current }) => useMediaSessionMetadata(current), {
      initialProps: { current: song("a") as Song | null },
    })
    await act(async () => {})

    rerender({ current: song("b") })
    expect(cache.releaseAlbumArt).toHaveBeenCalledWith("a")
    expect(shown()?.title).toBe("Song b")

    rerender({ current: null })
    expect(session.metadata).toBeNull()
    await act(async () => late.resolve("blob:cover-b"))
    expect(cache.releaseAlbumArt).toHaveBeenLastCalledWith("b")
    expect(session.metadata).toBeNull()
  })

  it("sets the metadata once for a song, not again on every render of it", async () => {
    cache.getCachedAlbumArt.mockReturnValue("blob:cover-a")
    const { rerender } = renderHook(({ current }) => useMediaSessionMetadata(current), {
      initialProps: { current: song("a") },
    })
    const first = session.metadata

    // A new copy of the same song, as a play or pause re-render hands over.
    rerender({ current: song("a") })

    expect(session.metadata).toBe(first)
    expect(cache.getCachedAlbumArt).toHaveBeenCalledTimes(1)
  })

  it("names a song without tags plainly, with no cover for a song without one", () => {
    renderHook(() => useMediaSessionMetadata(song("a", { title: "", artist: undefined, album: undefined, albumArt: undefined })))

    expect(shown()).toEqual({ title: "Unknown Title", artist: "Unknown Artist", album: "Unknown Album", artwork: [] })
    expect(cache.getCachedAlbumArt).not.toHaveBeenCalled()
  })
})
