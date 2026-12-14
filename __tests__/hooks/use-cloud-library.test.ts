import { act, renderHook, waitFor } from "@testing-library/react"

import { useCloudLibrary } from "@/hooks/use-cloud-library"
import type { CloudSong } from "@/lib/cloud/types"
import { cloudUploads } from "@/lib/cloud/upload-queue"
import type { Song } from "@/lib/song"

jest.mock("@/lib/cloud/library-snapshot", () => ({
  readLibrarySnapshot: jest.fn().mockResolvedValue(null),
  saveLibrarySnapshot: jest.fn().mockResolvedValue(undefined),
  clearLibrarySnapshot: jest.fn().mockResolvedValue(undefined),
}))
jest.mock("@/lib/cloud/preconnect", () => ({ preconnect: jest.fn() }))
jest.mock("@/lib/cloud/thumbnail-prefetch", () => ({ prefetchThumbnails: jest.fn().mockResolvedValue(undefined) }))
jest.mock("@/lib/cloud/upload-queue", () => ({ cloudUploads: { add: jest.fn() } }))

const SONG_FILE = new File([new Uint8Array([0x66, 0x4c, 0x61, 0x43])], "IU - Palette.flac", { type: "audio/flac" })

function answer(body: unknown) {
  return Promise.resolve({ ok: true, status: 200, json: async () => body })
}

/** The server as it stands for this device: its session, and the library, empty unless given songs. */
function serve(session: { configured: boolean; authenticated: boolean }, songs: CloudSong[] = []) {
  global.fetch = jest.fn((url: string) =>
    url === "/api/cloud/session" ? answer(session) : answer({ songs, pending: 0, outdated: 0 }),
  ) as unknown as typeof fetch
}

const NO_SONGS: Song[] = []

function renderLibrary() {
  return renderHook(() => useCloudLibrary({ isReady: true, songs: NO_SONGS, setSongs: jest.fn() }))
}

function cloudSong(name: string, fields: Partial<CloudSong> = {}): CloudSong {
  return { id: `cloud:${name}`, key: `library/${name}`, fileName: name, fileSize: 10, streamUrl: "https://r2.test/a", ...fields }
}

const originalFetch = global.fetch

afterEach(() => {
  global.fetch = originalFetch
  jest.mocked(cloudUploads.add).mockClear()
})

describe("useCloudLibrary, uploads", () => {
  it("sends files up while this device is signed in", async () => {
    serve({ configured: true, authenticated: true })
    const { result } = renderLibrary()
    await waitFor(() => expect(result.current.status).toBe("ready"))

    act(() => void result.current.upload([SONG_FILE]))
    expect(cloudUploads.add).toHaveBeenCalledWith([SONG_FILE], expect.any(Function))
  })

  it("tells the queue which songs the cloud holds, by file and by audio", async () => {
    serve({ configured: true, authenticated: true }, [cloudSong("a.flac", { audioId: "flac-md5:1", album: "Palette" })])
    const { result } = renderLibrary()
    await waitFor(() => expect(result.current.songCount).toBe(1))

    act(() => void result.current.upload([SONG_FILE]))
    const isInCloud = jest.mocked(cloudUploads.add).mock.calls[0][1]!
    expect(["10:a.flac", "flac-md5:1|palette", "flac-md5:2|palette"].map(isInCloud)).toEqual([true, true, false])
  })

  it.each([
    ["signed out", { configured: true, authenticated: false }, "signed-out"],
    ["without a cloud library", { configured: false, authenticated: false }, "unavailable"],
  ])("sends nothing while %s", async (_, session, status) => {
    serve(session)
    const { result } = renderLibrary()
    await waitFor(() => expect(result.current.status).toBe(status))

    act(() => void result.current.upload([SONG_FILE]))
    expect(cloudUploads.add).not.toHaveBeenCalled()
  })

  it("sends nothing before the server has said whether it is signed in", () => {
    global.fetch = jest.fn(() => new Promise(() => {})) as unknown as typeof fetch
    const { result, unmount } = renderLibrary()
    expect(result.current.status).toBe("loading")

    act(() => void result.current.upload([SONG_FILE]))
    expect(cloudUploads.add).not.toHaveBeenCalled()
    unmount()
  })
})

describe("useCloudLibrary, songs", () => {
  it("counts a song once however many copies of it the cloud holds", async () => {
    const copy = { audioId: "flac-md5:1", album: "Palette" }
    serve({ configured: true, authenticated: true }, [cloudSong("a.flac", copy), cloudSong("b.flac", copy), cloudSong("c.flac")])
    const { result } = renderLibrary()
    await waitFor(() => expect(result.current.songCount).toBe(2))
  })

  it("folds the cloud in again when what is known of a local song changes", async () => {
    serve({ configured: true, authenticated: true }, [cloudSong("a.flac")])
    const setSongs = jest.fn()
    const { result, rerender } = renderHook(({ songs }) => useCloudLibrary({ isReady: true, songs, setSongs }), {
      initialProps: { songs: NO_SONGS },
    })
    await waitFor(() => expect(result.current.songCount).toBe(1))
    setSongs.mockClear()
    rerender({ songs: [{ id: "a", title: "A", url: "", audioId: "flac-md5:1" } as Song] })
    expect(setSongs).toHaveBeenCalledTimes(1)
  })
})
