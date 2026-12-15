import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import ffmpeg from "fluent-ffmpeg";

ffmpeg.setFfmpegPath(ffmpegInstaller.path);
ffmpeg.setFfprobePath(ffprobeInstaller.path);

/**
 * The real length of an audio buffer, measured by ffprobe (decoding it if the container carries no
 * duration). Used wherever a duration drives something -- the word 10 s cap, the scene
 * long-description bonus, the per-recording segment limit -- so it is the server's measurement
 * rather than the client's claim. Returns null when it can't be measured (unreadable audio, ffmpeg
 * unavailable); callers fall back to the claimed value rather than refusing the upload. Never throws.
 */
export async function measureDurationMs(input: Buffer, format: string): Promise<number | null> {
  const workDir = path.join(tmpdir(), `lexlingo-probe-${randomUUID()}`);
  const inPath = path.join(workDir, `in.${format}`);
  try {
    await mkdir(workDir, { recursive: true });
    await writeFile(inPath, input);
    // Bounded: for a container with no stored duration the probe decodes the whole file, and this
    // runs inside the submission worker -- one pathological file must not stall everything queued
    // behind it. On a timeout the caller keeps the client's claimed duration.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ms = await Promise.race([
      probeDurationMs(inPath),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${MEASURE_TIMEOUT_MS} ms`)), MEASURE_TIMEOUT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  } catch (err) {
    console.error("[audio-trim] could not measure duration:", err);
    return null;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

const MEASURE_TIMEOUT_MS = 120_000;

/**
 * A browser's MediaRecorder produces webm by streaming chunks rather than
 * finalizing a seekable file, so the container's own header never gets a
 * duration written into it -- ffprobe reports `format.duration` as the
 * string "N/A" for exactly this case (confirmed against real MediaRecorder-
 * shaped output, not just a hypothetical). The old `seconds == null` check
 * didn't catch that (a non-empty string isn't null), so `Math.round("N/A" *
 * 1000)` silently produced NaN -- which every downstream caller then tried
 * to persist as durationMs, failing the whole submission with a Postgres
 * "invalid input syntax for type integer" error. This was the actual cause
 * behind WORD submissions consistently failing for real microphone
 * recordings (synthetic WAV test fixtures never hit it, since WAV always
 * has an exact duration in its own header).
 */
function probeDurationMs(filePath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, (err, data) => {
      if (err) return reject(err);
      const seconds = data.format.duration;
      if (typeof seconds === "number" && Number.isFinite(seconds)) {
        resolve(Math.round(seconds * 1000));
        return;
      }
      // Fall back to actually decoding the file -- this always yields a
      // real duration regardless of what the container's own metadata says.
      decodeDurationMs(filePath).then(resolve, reject);
    });
  });
}

function decodeDurationMs(filePath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    let lastMs = 0;
    ffmpeg(filePath)
      .format("null")
      .output("-")
      .on("progress", (p: { timemark?: string }) => {
        const ms = parseTimemark(p.timemark);
        if (ms != null) lastMs = ms;
      })
      .on("error", reject)
      .on("end", () => resolve(lastMs))
      .run();
  });
}

function parseTimemark(timemark: string | undefined): number | null {
  if (!timemark) return null;
  const match = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(timemark);
  if (!match || !match[1] || !match[2] || !match[3]) return null;
  return (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000;
}
