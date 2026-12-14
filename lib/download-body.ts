/**
 * Reading a song's download to its end, and giving the result to the person
 * as a file. Client only.
 */

/** Less of a song arrived than there is of it. */
export class IncompleteDownloadError extends Error {
  constructor() {
    super("Only part of the song arrived")
    this.name = "IncompleteDownloadError"
  }
}

export interface DownloadProgress {
  /** 0 to 100; 0 throughout when the size is not known. */
  percent: number
  received: number
  /** 0 when it is not known. */
  total: number
}

/** The size a response says its body has, or 0 when it does not say. */
export function bodyLength(response: Response): number {
  return Number(response.headers.get("content-length") || 0)
}

/**
 * The body of `response`, in the chunks it came in. Reports progress once per
 * percent: one report per network chunk would re-render the player hundreds
 * of times a second. Throws `IncompleteDownloadError` when the body ends
 * before the size it gave.
 */
export async function readBody(response: Response, onProgress: (progress: DownloadProgress) => void): Promise<BlobPart[]> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error("No response body")

  const total = bodyLength(response)
  const chunks: BlobPart[] = []
  let received = 0
  let reported = -1
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    received += value.length

    const percent = total > 0 ? Math.round((received / total) * 100) : 0
    if (percent === reported) continue
    reported = percent
    onProgress({ percent, received, total })
  }
  if (received < total) throw new IncompleteDownloadError()
  return chunks
}

/** How long a file's URL is kept for the browser to start saving it. */
const SAVE_URL_LIFETIME_MS = 5000

/** Save `blob` to the browser's downloads folder as `fileName`. */
export function saveToDownloads(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), SAVE_URL_LIFETIME_MS)
}
