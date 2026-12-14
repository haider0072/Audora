import { isAudioFileName } from "./audio-files"

/**
 * Where songs live in the bucket. Kept apart from the indexer so the upload
 * and import routes can name keys without bundling the indexer's image library.
 */

export const LIBRARY_PREFIX = "library/"

/** What the indexer knows of every song, in one document. */
export const INDEX_KEY = "index/library-v1.json"

/** The last segment of a key: the file name as it was uploaded. */
export function fileNameOfKey(key: string): string {
  return key.slice(key.lastIndexOf("/") + 1)
}

export function isAudioKey(key: string): boolean {
  return key.startsWith(LIBRARY_PREFIX) && !key.endsWith("/") && isAudioFileName(key)
}
