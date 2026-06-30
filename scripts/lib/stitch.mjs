// Local assembly with ffmpeg: normalize clips -> concat -> lay VO at shot offsets ->
// duck music under it -> burn captions -> one finished mp4. No cloud calls here.
import { spawnSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { ensureDir, log } from "./util.mjs";

const SIZE = { "9:16": [1080, 1920], "16:9": [1920, 1080], "1:1": [1080, 1080] };

function ff(args, cwd) {
  const r = spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (r.status !== 0) {
    throw new Error(`ffmpeg failed:\n${r.stderr || r.stdout || "(no output)"}`);
  }
}

function probeDuration(file) {
  const r = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file],
    { encoding: "utf8" }
  );
  return parseFloat((r.stdout || "0").trim()) || 0;
}

// SRT timestamp -> "HH:MM:SS,mmm"
function ts(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
  const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, "0");
  const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, "0");
  const mm = String(ms % 1000).padStart(3, "0");
  return `${h}:${m}:${s},${mm}`;
}

// Group word timings into short caption cues (max ~6 words / ~2.5s), offset to the timeline.
export function buildSrt(shots, srtPath) {
  const cues = [];
  let offset = 0;
  for (const s of shots) {
    const words = s.words || [];
    let chunk = [];
    const flush = () => {
      if (!chunk.length) return;
      cues.push({
        start: offset + chunk[0].start,
        end: offset + chunk[chunk.length - 1].end,
        text: chunk.map((w) => w.word).join(" "),
      });
      chunk = [];
    };
    for (const w of words) {
      chunk.push(w);
      const span = w.end - chunk[0].start;
      if (chunk.length >= 6 || span >= 2.5) flush();
    }
    flush();
    offset += s.duration;
  }
  const body = cues
    .map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${c.text.toUpperCase()}\n`)
    .join("\n");
  fs.writeFileSync(srtPath, body, "utf8");
  return cues.length;
}

// shots: [{ clipPath, duration, voPath|null, words }]
export function assemble({ shots, musicPath, aspect, fps, outPath, workDir }) {
  ensureDir(workDir);
  const [W, H] = SIZE[aspect] || SIZE["9:16"];
  const FPS = fps || 30;

  // 1. Normalize every clip to identical codec/size/fps/duration, strip source audio.
  log.step("normalizing clips");
  const normList = [];
  shots.forEach((s, i) => {
    const out = path.join(workDir, `clip_${String(i).padStart(2, "0")}.mp4`);
    ff(
      [
        "-i", s.clipPath,
        "-t", String(s.duration),
        "-an",
        "-vf",
        `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${FPS},setsar=1`,
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", String(FPS),
        out,
      ],
      workDir
    );
    normList.push(out);
  });

  // 2. Concat the normalized clips.
  log.step("concatenating video");
  const listFile = path.join(workDir, "concat.txt");
  fs.writeFileSync(
    listFile,
    normList.map((p) => `file '${path.basename(p)}'`).join("\n"),
    "utf8"
  );
  const videoNoAudio = path.join(workDir, "video.mp4");
  ff(["-f", "concat", "-safe", "0", "-i", "concat.txt", "-c", "copy", path.basename(videoNoAudio)], workDir);
  const total = shots.reduce((a, s) => a + s.duration, 0);

  // 3. Voiceover track: each shot's VO delayed to its start offset, mixed, padded to total length.
  let voTrack = null;
  const voShots = shots.filter((s) => s.voPath);
  if (voShots.length) {
    log.step("placing voiceover");
    const inputs = [];
    const filters = [];
    let offset = 0;
    let mixIdx = 0;
    shots.forEach((s) => {
      if (s.voPath) {
        const dur = probeDuration(s.voPath);
        if (dur > s.duration + 0.4) {
          log.warn(`shot VO is ${dur.toFixed(1)}s but clip is ${s.duration}s; trim the line or bump duration.`);
        }
        inputs.push("-i", s.voPath);
        filters.push(`[${mixIdx}:a]adelay=${Math.round(offset * 1000)}:all=1[a${mixIdx}]`);
        mixIdx++;
      }
      offset += s.duration;
    });
    const mixIns = filters.map((_, i) => `[a${i}]`).join("");
    voTrack = path.join(workDir, "vo.wav");
    ff(
      [
        ...inputs,
        "-filter_complex",
        `${filters.join(";")};${mixIns}amix=inputs=${mixIdx}:normalize=0,apad`,
        "-t", String(total),
        "-ar", "44100", "-ac", "2",
        path.basename(voTrack),
      ],
      workDir
    );
  }

  // 4. Music bed: trim/pad to total, duck low so VO sits on top.
  let musicTrack = null;
  if (musicPath) {
    log.step("preparing music bed");
    musicTrack = path.join(workDir, "music.wav");
    ff(
      [
        "-stream_loop", "-1", "-i", musicPath,
        "-t", String(total),
        "-af", voTrack ? "volume=0.18" : "volume=0.5",
        "-ar", "44100", "-ac", "2",
        path.basename(musicTrack),
      ],
      workDir
    );
  }

  // 5. Mix audio sources into one track.
  let audioTrack = null;
  const stems = [voTrack, musicTrack].filter(Boolean);
  if (stems.length === 1) {
    audioTrack = stems[0];
  } else if (stems.length === 2) {
    log.step("mixing audio");
    audioTrack = path.join(workDir, "audio.wav");
    ff(
      [
        "-i", voTrack, "-i", musicTrack,
        "-filter_complex", "[0:a][1:a]amix=inputs=2:normalize=0:duration=longest",
        "-t", String(total),
        path.basename(audioTrack),
      ],
      workDir
    );
  }

  // 6. Burn captions (if any) and mux final audio. Run inside workDir so the
  //    subtitles filter gets a plain relative path (avoids Windows escaping pain).
  log.step("burning captions + final mux");
  const srt = path.join(workDir, "captions.srt");
  const hasSrt = fs.existsSync(srt);
  ensureDir(path.dirname(outPath));
  const vf = hasSrt
    ? "subtitles=captions.srt:force_style='FontName=Arial,Bold=1,Fontsize=16,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,Outline=2,Shadow=0,Alignment=2,MarginV=120'"
    : null;

  const args = ["-i", "video.mp4"];
  if (audioTrack) args.push("-i", path.basename(audioTrack));
  if (vf) args.push("-vf", vf);
  args.push("-map", "0:v");
  if (audioTrack) args.push("-map", "1:a", "-c:a", "aac", "-b:a", "192k");
  args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", String(FPS), "-shortest");
  const absOut = path.resolve(outPath);
  args.push(absOut);
  ff(args, workDir);

  return outPath;
}
