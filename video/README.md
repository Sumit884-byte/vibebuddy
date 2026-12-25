# Demo video

How the demo video (about 3.5 minutes) is made. It's a screen recording of the real app, framed Recordly-style, with VibeBuddy's own voice.

1. **Record the voice.** `TAPE_DIR=video/tape VIBEBUDDY_PROFILE=/tmp/vb-demo .venv/bin/python video/tape_engine.py` runs VibeBuddy on port 8799 with a fresh profile. It saves every audio chunk the window would play, with timestamps, into `video/tape/`.
2. **Record the screen.** Start `video/watch.sh`, which copies frames out of Aside's REPL session folders. Then play each scene in the [Aside](https://aside.com) browser with `aside repl --file video/scenes/<scene>.js`. Each scene types into the app and saves screenshots (about 10 fps) to `video/frames/<scene>/`. To write a new scene, run `python video/mkscene.py <name> '<steps as JSON>'`. Keep each scene under 2 minutes, which is how long one `aside repl` run may last, and split longer ones. Aside skips a `sleep()` that follows a click, so use a busy-wait to hold the camera on something.
3. **Intro.** `video/intro_gemini.mp4` is a 10-second clip that Gemini (Veo) generated, through Aside, from a prompt describing the app's glowing orb. Extract it with `ffmpeg -i video/intro_gemini.mp4 -vf "crop=iw*0.88:ih*0.88:0:0,scale=1920:1080,fps=30" video/intro_frames/%04d.jpg`. The crop hides Gemini's watermark.
4. **Compose.** Run `python video/compose.py --preview` to get stills, then `python video/compose.py` to render `video/vibebuddy_demo.mp4`. It needs Pillow, numpy, soundfile and kokoro-onnx, plus ffmpeg and the Inter fonts in `~/.cache/narrated-video/fonts`.

The compositor puts each recording in a rounded window on a gradient wallpaper and eases the camera onto the typing box, the chat or the badge. It fast-forwards waits under a narrator (Kokoro `am_michael`), plays VibeBuddy's real voice at normal speed where it speaks, and normalizes loudness to −16 LUFS.
