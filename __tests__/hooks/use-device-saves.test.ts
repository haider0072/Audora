import { useState } from "react"
import { act, renderHook, waitFor } from "@testing-library/react"

import { useDeviceSaves } from "@/hooks/use-device-saves"
import { toast } from "@/hooks/use-toast"
import { saveCloudSong } from "@/lib/cloud/save-to-device"
import type { Song } from "@/lib/song"
import { StorageFullError } from "@/lib/storage-quota"

jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }))
jest.mock("@/lib/cloud/save-to-device", () => ({ saveCloudSong: jest.fn() }))

const mockSave = jest.mocked(saveCloudSong)

interface OpenSave {
  song: Song
  signal: AbortSignal
  progress: (percent: number) => void
  finish: () => void
  fail: (error: unknown) => void
}
let open: OpenSave[] = []

function cloudSong(id: string): Song {
  return { id, title: id, url: "", cloud: { key: `library/${id}`, streamUrl: "https://r2.test/a" } }
}
const FILE = new File([], "a.flac")

function renderSaves(songs: Song[]) {
  return renderHook(() => {
    const [library, setSongs] = useState(songs)
    return { library, saves: useDeviceSaves(setSongs) }
  })
}

const settle = (action: () => void) => act(async () => action())
const openIds = () => open.map(({ song }) => song.id)

beforeEach(() => {
  open = []
  jest.mocked(toast).mockClear()
  mockSave.mockImplementation(
    (song, { signal, onProgress }) =>
      new Promise((resolve, reject) => {
        const close = () => (open = open.filter((other) => other.song !== song))
        open.push({
          song,
          signal,
          progress: (percent) => onProgress({ percent, received: 0, total: 0 }),
          finish: () => {
            close()
            resolve({ ...song, file: FILE })
          },
          fail: (error) => {
            close()
            reject(error)
          },
        })
      }),
  )
})

describe("useDeviceSaves", () => {
  const A = cloudSong("a")
  const B = cloudSong("b")
  const C = cloudSong("c")
  const LOCAL: Song = { id: "local", title: "local", url: "", file: FILE }

  it("saves the songs that live only in the cloud, two at a time, each in its own place in the library", async () => {
    const { result } = renderSaves([LOCAL, A, B, C])
    await settle(() => result.current.saves.save([LOCAL, A, B, C]))
    expect(openIds()).toEqual(["a", "b"])
    expect(result.current.saves.remaining).toBe(3)

    await settle(() => open[1].finish())
    expect(openIds()).toEqual(["a", "c"])
    expect(result.current.library.map(({ id, file }) => [id, !!file])).toEqual([
      ["local", true], ["a", false], ["b", true], ["c", false],
    ])

    await settle(() => open.slice().forEach((save) => save.finish()))
    await waitFor(() => expect(result.current.saves).toMatchObject({ remaining: 0, progress: 0 }))
    expect(jest.mocked(toast).mock.calls.map(([{ title }]) => title)).toEqual([
      "Saving to this device: 3 songs",
      "Saved to this device: 3 songs",
    ])
  })

  it("adds the song when its cloud entry is gone by the time it is here", async () => {
    const { result } = renderSaves([LOCAL])
    await settle(() => result.current.saves.save([A]))
    await settle(() => open[0].finish())
    expect(result.current.library).toEqual([LOCAL, { ...A, file: FILE }])
  })

  it("says how far all of it has come", async () => {
    const { result } = renderSaves([A, B])
    await settle(() => result.current.saves.save([A, B]))
    await settle(() => open[0].progress(50))
    expect(result.current.saves.progress).toBeCloseTo(0.25)
    await settle(() => open[1].finish())
    expect(result.current.saves.progress).toBeCloseTo(0.75)
  })

  it("does not save a song asked for twice twice", async () => {
    const { result } = renderSaves([A, B, C])
    await settle(() => result.current.saves.save([A, B, C]))
    await settle(() => result.current.saves.save([C]))
    await settle(() => result.current.saves.save([A]))
    expect(result.current.saves.remaining).toBe(3)
    expect(toast).toHaveBeenCalledTimes(1)
  })

  it("names a song that fails and goes on with the rest", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {})
    const { result } = renderSaves([A, B])
    await settle(() => result.current.saves.save([A, B]))
    await settle(() => open[0].fail(new Error("Only part of the song arrived")))
    await settle(() => open[0].finish())
    expect(jest.mocked(toast).mock.calls.map(([{ title, description }]) => [title, description])).toEqual([
      ["Saving to this device: 2 songs", undefined],
      ["Couldn't save a", "Only part of the song arrived"],
      ["Saved to this device: b", undefined],
    ])
    expect(result.current.library[0].file).toBeUndefined()
    error.mockRestore()
  })

  it("stops when there is no room left", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {})
    const { result } = renderSaves([A, B, C])
    await settle(() => result.current.saves.save([A, B, C]))
    await settle(() => open[0].fail(new StorageFullError(100, 10)))
    expect(openIds()).toEqual(["b"])
    expect(result.current.saves.remaining).toBe(1)
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "No room left on this device" }))
    error.mockRestore()
  })

  it("stops fetching when the player goes away", async () => {
    const { result, unmount } = renderSaves([A])
    await settle(() => result.current.saves.save([A]))
    const { signal } = open[0]
    unmount()
    expect(signal.aborted).toBe(true)
  })
})
