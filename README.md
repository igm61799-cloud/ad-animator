# Ad Animator

Turn a product photo + landing page into a finished, scroll-stopping animated ad, ready for Meta, TikTok, Reels, and Shorts. The agent reads your product and page, writes the script, picks the animation style (claymation, pixar 3D, anime, paper cutout, lego, wes anderson, or one you name), storyboards it, renders every keyframe with your product locked in, animates each into a clip, adds voiceover + music + captions, and stitches one finished video.

**You run it on your own machine with your own API keys. Nothing routes through anyone else.**

---

## What you need (one time)
1. **Node 20+**: https://nodejs.org
2. **ffmpeg** (full build, on your PATH): https://ffmpeg.org/download.html
3. **Claude Code**: the CLI that runs the agent.
4. Two API keys, paid by you:
   - **fal.ai** (images, video, music): https://fal.ai/dashboard/keys
   - **ElevenLabs** (voiceover): https://elevenlabs.io > Profile > API Keys

## Setup (5 minutes)
1. Copy `.env.example` to `.env` and paste your two keys.
2. (Optional) rename `.claude/settings.example.json` to `.claude/settings.json` so render commands run without permission prompts.
3. Check everything: `npm run doctor`

## Make an ad
Open this folder in Claude Code and say, for example:

> Make a TikTok ad for this product. Photo: `inputs/product.jpg`, page: https://yourbrand.com/product. Style: claymation.

The agent will: read the product + page, write the script, show you a shot-by-shot table with an estimated cost, and wait for your go. Say **go** and it renders the finished mp4 into `projects/<name>/render/`.

You can also drive the scripts directly:
```
npm run doctor                                    # check setup
node scripts/run.mjs --dry-run projects/example/storyboard.json   # plan + cost, no spend
node scripts/run.mjs projects/example/storyboard.json             # full render
```

## How it works
`Claude (the agent) = the brain`, reads, writes the script, storyboards. `scripts/ = the render farm`:
- `gen image` keyframe (your product passed as a reference so the label stays correct)
- `gen video` animates each keyframe into a clip
- `gen voice` voiceover with word timings
- `gen music` background bed
- captions built from the voice timings
- `ffmpeg` stitches clips + voice + ducked music + burned captions into one mp4

Re-running **resumes**: anything already rendered is reused. To redo one shot, delete its `frame_NN.png` and `clip_NN.mp4` in `render/` and run again.

## Cost control
- `--dry-run` shows an estimate and spends nothing.
- `MAX_CLIPS` in `.env` caps clips per run so a bad storyboard can't blow your budget.
- Swap any model in `config/providers.json` (cheaper/faster) without touching code.

## Folder map
```
ad-animator/
  .claude/agents/ad-animator.md   the agent (the brain)
  .env.example                    your API keys go here (as .env)
  config/providers.json           which model runs each step
  brand-kits/                     reusable brand profiles
  projects/<name>/                one ad: storyboard.json + inputs/ + render/
  scripts/                        the render pipeline (Node + ffmpeg)
  sop/Ad-Animator-SOP.pdf         the full guide to send to people
```

## Privacy + safety
Your keys live only in your local `.env` (git-ignored). No telemetry. You pay your own provider usage. Generated media stays on your machine.
