import { IncompleteDownloadError, readBody, saveToDownloads, type DownloadProgress } from "@/lib/download-body"
import type { Song } from "@/lib/song"
import { assertRoomFor } from "@/lib/storage-quota"
import { storeLocalSong } from "@/lib/store-local-song"

import { audioContentType } from "./audio-files"

/**
 * Bring a song that lives only in the cloud library down to this device:
 * into the app, to play without a connection, and into the downloads folder
 * as any other download is. Client only.
 *
 * The song keeps its id, so the queue and the song playing go on as they
 * were, and it keeps its link to the cloud, so it is not sent up again.
 * Throws `StorageFullError` before fetching anything that would not fit.
 */
export async function saveCloudSong(
  song: Song,
  { signal, onProgress }: { signal: AbortSignal; onProgress: (progress: DownloadProgress) => void },
): Promise<Song> {
  const { cloud, fileName, fileSize = 0 } = song
  if (!cloud || !fileName) throw new Error("This song is not in the cloud")
  await assertRoomFor(fileSize)

  // Kept in the library, so a second copy in the browser's cache is room wasted.
  const response = await fetch(cloud.streamUrl, { signal, cache: "no-store" })
  if (!response.ok) throw new Error(`The cloud did not send the song (${response.status})`)
  const file = new File(await readBody(response, onProgress), fileName, { type: audioContentType(fileName) })
  if (file.size !== fileSize) throw new IncompleteDownloadError()

  const stored = await storeLocalSong(song.id, file)
  saveToDownloads(file, fileName)
  return { ...stored, cloud }
}
