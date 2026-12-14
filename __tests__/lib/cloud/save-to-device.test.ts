import { saveCloudSong } from "@/lib/cloud/save-to-device"
import { saveToDownloads } from "@/lib/download-body"
import type { Song } from "@/lib/song"
import { assertRoomFor, StorageFullError } from "@/lib/storage-quota"
import { storeLocalSong } from "@/lib/store-local-song"

jest.mock("@/lib/store-local-song", () => ({ storeLocalSong: jest.fn() }))
jest.mock("@/lib/storage-quota", () => ({ ...jest.requireActual("@/lib/storage-quota"), assertRoomFor: jest.fn() }))
jest.mock("@/lib/download-body", () => ({ ...jest.requireActual("@/lib/download-body"), saveToDownloads: jest.fn() }))

const SONG: Song = {
  id: "cloud:1",
  title: "Love is Blind",
  url: "",
  fileName: "Love is Blind.flac",
  fileSize: 4,
  cloud: { key: "library/Love is Blind.flac", streamUrl: "https://r2.test/a?sig=1" },
}

function serve(bytes: number[], ok = true) {
  let sent = false
  const read = async () => {
    if (sent) return { done: true }
    sent = true
    return { done: false, value: new Uint8Array(bytes) }
  }
  global.fetch = jest.fn().mockResolvedValue({
    ok,
    status: ok ? 200 : 403,
    headers: { get: () => null },
    body: { getReader: () => ({ read }) },
  })
}

const originalFetch = global.fetch
const save = (song = SONG) => saveCloudSong(song, { signal: new AbortController().signal, onProgress: jest.fn() })

beforeEach(() => {
  jest.mocked(assertRoomFor).mockReset()
  jest.mocked(saveToDownloads).mockReset()
  jest.mocked(storeLocalSong).mockReset().mockImplementation(async (id, file) => ({ id, file, title: "Love is Blind", url: "" }))
})
afterEach(() => {
  global.fetch = originalFetch
})

describe("saveCloudSong", () => {
  it("keeps the song here under its own id, still known to be in the cloud, and as a file in Downloads", async () => {
    serve([1, 2, 3, 4])
    const saved = await save()
    expect(saved).toMatchObject({ id: SONG.id, cloud: SONG.cloud })
    expect(saved.file).toMatchObject({ name: "Love is Blind.flac", size: 4, type: "audio/flac" })
    expect(saveToDownloads).toHaveBeenCalledWith(saved.file, "Love is Blind.flac")
  })

  it("stores nothing when less arrives than the cloud holds", async () => {
    serve([1, 2])
    await expect(save()).rejects.toThrow("Only part of the song arrived")
    expect(storeLocalSong).not.toHaveBeenCalled()
  })

  it("says so when the cloud refuses", async () => {
    serve([], false)
    await expect(save()).rejects.toThrow("The cloud did not send the song (403)")
  })

  it("fetches nothing that would not fit", async () => {
    serve([1, 2, 3, 4])
    jest.mocked(assertRoomFor).mockRejectedValue(new StorageFullError(4, 1))
    await expect(save()).rejects.toThrow(StorageFullError)
    expect(global.fetch).not.toHaveBeenCalled()
  })
})
