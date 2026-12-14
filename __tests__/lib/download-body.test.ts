/**
 * @jest-environment node
 */
import { IncompleteDownloadError, readBody } from "@/lib/download-body"

function response(chunks: number[], length?: number): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const size of chunks) controller.enqueue(new Uint8Array(size))
      controller.close()
    },
  })
  return new Response(body, { headers: length === undefined ? {} : { "content-length": String(length) } })
}

describe("readBody", () => {
  it("returns every chunk, reporting each percent once", async () => {
    const onProgress = jest.fn()
    const chunks = await readBody(response([500, 1, 1, 498], 1000), onProgress)
    expect(new Blob(chunks).size).toBe(1000)
    expect(onProgress.mock.calls.map(([progress]) => progress.percent)).toEqual([50, 100])
    expect(onProgress).toHaveBeenLastCalledWith({ percent: 100, received: 1000, total: 1000 })
  })

  it("throws when the body ends before the size it gave", async () => {
    await expect(readBody(response([400], 1000), jest.fn())).rejects.toThrow(IncompleteDownloadError)
  })

  it("takes a body without a size as it comes", async () => {
    const onProgress = jest.fn()
    expect(await readBody(response([400]), onProgress)).toHaveLength(1)
    expect(onProgress).toHaveBeenCalledWith({ percent: 0, received: 400, total: 0 })
  })
})
