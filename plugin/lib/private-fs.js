/**
 * Private-path checks and durable directory sync, as far as the platform allows them.
 *
 * On POSIX a private path belongs to this user and gives nobody else access.
 * Windows has no uid and reports synthetic mode bits (0o666 for a file, 0o777
 * for a directory), so that question has no answer there; what keeps these
 * paths private is the ACL of the user profile the data directory lives under.
 * A directory handle cannot be fsynced on Windows either (EPERM): the file
 * system keeps the entry itself, so the call is skipped rather than failed.
 */
import { closeSync, constants, fsyncSync, openSync } from 'node:fs'

export const POSIX = typeof process.getuid === 'function'
export const currentUid = () => (POSIX ? process.getuid() : null)
export const currentGid = () => (typeof process.getgid === 'function' ? process.getgid() : null)
/** The path belongs to the current user. Always true where ownership is an ACL, not a uid. */
export const ownedByCurrentUser = stat => !POSIX || stat.uid === process.getuid()
/** A private path: the current user's, and reachable by nobody else. */
export const privateOwner = stat => !POSIX || (stat.uid === process.getuid() && (stat.mode & 0o077) === 0)
/** Make a written entry durable. Windows cannot sync a directory handle. */
export function syncDir(path) {
  const fd = openSync(path, 'r')
  try { fsyncSync(fd) } catch (error) { if (process.platform !== 'win32') throw error } finally { closeSync(fd) }
}

/** Flush an already-written file. Windows rejects fsync on a read-only handle, so open it for update there; a caller checking a private journal can keep POSIX O_NOFOLLOW so a swapped symlink is never opened. */
export function syncFile(path, { nofollow = false } = {}) {
  const fd = openSync(path, process.platform === 'win32' ? 'r+' : nofollow ? constants.O_RDONLY | constants.O_NOFOLLOW : 'r')
  try { fsyncSync(fd) } catch (error) { if (process.platform !== 'win32') throw error } finally { closeSync(fd) }
}
