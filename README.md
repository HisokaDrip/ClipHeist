# ClipHeist

Paste a long video. Get short vertical clips with captions, ready for YouTube Shorts and Instagram Reels.

It listens to the whole video, picks the moments people are likely to watch to the end, and cuts them in HD. It's built with GTA streams and gameplay in mind, and works on any video where people talk. It runs on your own Windows PC.

![The home screen: paste a link, and the clips appear underneath](docs/home.jpg)

## Install

1. Open [**Releases**](../../releases/latest) and download **ClipHeist.exe**.
2. Double-click it. If Windows says "Windows protected your PC", press **More info**, then **Run anyway**. It says that because the app isn't signed with a paid certificate.
3. The first start downloads the free programs it needs: yt-dlp, and FFmpeg and Deno if you don't have them. That's up to about 160 MB, once.
4. The app opens in your browser at http://localhost:4700. Keep the black window open while you use it. Close it to quit.

Needs 64-bit Windows 10 or 11. An NVIDIA graphics card makes clips faster but isn't required.

## Add your free keys

Open **Settings** and scroll to **AI keys**.

| Key | What it does | Cost |
| --- | --- | --- |
| [Gemini](https://aistudio.google.com/apikey) | Picks the moments, writes titles, finds the facecam | Free, with a daily limit |
| [Deepgram](https://console.deepgram.com/) | Writes the captions, including Hindi and Hinglish | Free credit to start |
| [Claude](https://platform.claude.com/settings/keys) | Can do Gemini's job instead | Paid |

You can start with no keys. It then picks the loudest and most replayed parts and uses YouTube's own captions, but clips are much better with Gemini.

![Settings, with a box for each key](docs/settings.jpg)

## Make clips

1. Paste a YouTube, Twitch or Kick link, or use a video file from your PC.
2. Choose how many clips and how long. For a long stream, fill in **From** and **To** to use one part of it.
3. Tick the box to confirm you're allowed to clip it, then press **Make clips**.

Open a clip to change its start and end, the text at the start, the captions or the framing.

![Editing a clip](docs/edit.jpg)

## Post to YouTube and Instagram

![Posting a clip to both at once](docs/post.jpg)

Both need a one-time setup with your own free developer app. **Settings** has the steps with links.

- **YouTube**, about 5 minutes. While your Google app is in testing, Google asks you to connect again every 7 days.
- **Instagram**, about 10 minutes. You need a Creator or Business account linked to a Facebook Page.

You can always press **Download** and upload the clip yourself.

## Common problems

| What you see | What to do |
| --- | --- |
| "Windows protected your PC" | Press **More info**, then **Run anyway**. |
| "Something else is using port 4700" | Close the other program, or restart your PC. |
| "YouTube is asking this PC to prove it isn't a bot" | Wait an hour, or download the video yourself and drop the file in. |
| "The site stopped sending the video" | Try again in a few minutes. ClipHeist already tries four ways of asking YouTube. |
| "That key isn't valid" | Copy the whole key again, with no spaces. |
| "You've used up Gemini's free limit" | It resets at midnight Pacific time, about 1:30 pm in India. Then press **Pick again**. |
| Google says the app isn't verified | It's your own app. Press **Continue**. |
| No Instagram account shows up | It has to be a Creator or Business account, linked to a Facebook Page, and you need to tick that Page when Facebook asks. |
| Antivirus blocks FFmpeg or yt-dlp | Allow the `bin` folder inside `%LOCALAPPDATA%\ClipHeist`. |
| Anything else | Look at the end of `log.txt` in `%LOCALAPPDATA%\ClipHeist`. |

## Problems we hit while building it

- **Downloads stuck at 1%.** YouTube gives some streams that never send any data. The app now watches whether the file is growing, stops a dead download and asks for a different stream.
- **Whole videos took far too long.** A 22-minute video in HD is about 1 GB. Now only the sound is downloaded first, which is enough to find the moments, and then just those seconds in HD.
- **Captions drifting out of sync.** Each HD piece is matched against the full soundtrack, and any gap is corrected.
- **Free AI limits are small.** The best free model is used once per video to pick moments. Lighter free models do the small jobs, and it moves to the next model when one runs out.
- **The first .exe build was damaged.** The usual packing tool broke part of the Windows file, so the build script writes the app into the .exe itself.

## Your data

Your keys, sign-ins and clips stay in `%LOCALAPPDATA%\ClipHeist`. Don't share that folder. The sound goes to Deepgram, and the transcript with a few frames goes to Gemini or Claude. On Gemini's free plan, Google may use what's sent to improve its products.

Only clip videos you're allowed to: your own, or a creator who lets you. Many streamers run paid clipping campaigns.

## Run it from the code

With [Node.js](https://nodejs.org) 22 or newer:

```
npm install
npm start
npm test
npm run build
```

`npm run build` makes `dist/ClipHeist.exe`. Publish a release with a tag like `v2.0.1` and GitHub builds the .exe and adds it.

## Credits

[yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org) and [Deno](https://deno.com). The fonts are Mona Sans, Montserrat, Anton and Bangers, all under the SIL Open Font License. The film in the photos is *Tears of Steel*, © Blender Foundation, [mango.blender.org](https://mango.blender.org), CC BY 3.0.

ClipHeist isn't connected to Rockstar Games, YouTube, Instagram, Twitch or Kick.
