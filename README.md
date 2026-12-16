<p align="center">
  <img src="src/assets/logo.svg" alt="OpenWhispr" width="120" />
</p>

<h1 align="center">OpenWhispr</h1>

<p align="center">
  <a href="https://github.com/OpenWhispr/openwhispr/blob/main/LICENSE"><img src="https://img.shields.io/github/license/OpenWhispr/openwhispr?style=flat" alt="License" /></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey?style=flat" alt="Platform" />
  <a href="https://github.com/OpenWhispr/openwhispr/releases/latest"><img src="https://img.shields.io/github/v/release/OpenWhispr/openwhispr?style=flat&sort=semver" alt="GitHub release" /></a>
  <a href="https://github.com/OpenWhispr/openwhispr/releases"><img src="https://img.shields.io/github/downloads/OpenWhispr/openwhispr/total?style=flat&color=blue" alt="Downloads" /></a>
  <a href="https://github.com/OpenWhispr/openwhispr/stargazers"><img src="https://img.shields.io/github/stars/OpenWhispr/openwhispr?style=flat" alt="GitHub stars" /></a>
</p>

<p align="center">
  The open-source and free alternative to WisprFlow and Granola.<br/>
  Privacy-first voice-to-text dictation with AI agents, meeting transcription, and notes. Cross-platform for macOS, Windows, and Linux.
</p>

<p align="center">
  <a href="https://openwhispr.com">Website</a> &middot;
  <a href="https://docs.openwhispr.com">Docs</a> &middot;
  <a href="https://github.com/OpenWhispr/openwhispr/releases/latest">Download</a> &middot;
  <a href="https://docs.openwhispr.com/api/overview">API</a> &middot;
  <a href="https://github.com/OpenWhispr/openwhispr/blob/main/CHANGELOG.md">Changelog</a>
</p>

---

OpenWhispr turns your voice into text, notes, and actions from your desktop. Press a hotkey, speak, and your words appear at your cursor. Choose between fully private offline transcription with local speech-to-text models like OpenWhispr Ribbon 1, Whisper, NVIDIA Parakeet, Cohere Transcribe, and Orukeet — where your audio never leaves your device — or cloud processing for speed. No data collection, no telemetry, fully open source.

## Download

| Platform              | Download                                                                                                                                                                                                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS (Apple Silicon) | [`.dmg`](https://github.com/OpenWhispr/openwhispr/releases/latest)                                                                                                                                                                                                                        |
| macOS (Intel) \*      | [`.dmg`](https://github.com/OpenWhispr/openwhispr/releases/latest)                                                                                                                                                                                                                        |
| Windows               | [`.exe`](https://github.com/OpenWhispr/openwhispr/releases/latest)                                                                                                                                                                                                                        |
| Linux                 | [`.AppImage`](https://github.com/OpenWhispr/openwhispr/releases/latest) / [`.deb`](https://github.com/OpenWhispr/openwhispr/releases/latest) / [`.rpm`](https://github.com/OpenWhispr/openwhispr/releases/latest) / [`.tar.gz`](https://github.com/OpenWhispr/openwhispr/releases/latest) |

\* On Intel Macs, Cohere Transcribe 2 Nano, live speaker identification, and voice fingerprinting are unavailable: they depend on ONNX Runtime, which [stopped shipping macOS x86_64 binaries in 1.24](https://github.com/microsoft/onnxruntime/releases/tag/v1.24.1). Meetings still record and transcribe normally, other local speech models still run on macOS 15.5+ (or Whisper on earlier macOS), and notes search falls back to keyword matching instead of semantic search.

On macOS or x86_64 Linux, you can also install the community-maintained [Homebrew cask](https://formulae.brew.sh/cask/openwhispr):

```bash
brew install --cask openwhispr
```

## Features

- **Voice dictation** — global hotkey to dictate into any app with automatic pasting
- **Dictation translation** — dedicated hotkey to dictate in one language and paste the text in another
- **AI assistant** — talk to GPT-5, Claude, Gemini, Groq, Tinfoil, OpenRouter, or local models with the built-in voice assistant
- **Voice Assistant hotkey** — dedicated hotkey that sends what you say straight to your AI assistant as a command with no cleanup pass; highlighted text is edited in place. With auto-paste enabled, answers paste at a focused text cursor or stream into a floating panel and copy to the clipboard when no writable cursor is available. You can also opt in to sending a screenshot of your current screen as context
- **Meeting transcription** — auto-detect Zoom, Teams, and FaceTime calls with live speaker diarization, voice fingerprinting, and Google, Microsoft, or Apple Calendar integration
- **Local speaker diarization** — on-device speaker labelling with voice fingerprint recognition across meetings, no cloud required
- **Notes** — create, organize, and search notes with folders, semantic search, cloud sync, and AI actions
- **Team spaces & sharing** — free for signed-in users; share notes on the web with link, domain, or invite-only visibility, and collaborate in team spaces with roles, invitations, and server-enforced membership
- **Audio import** — transcribe existing audio and video: drag in files, batch-upload, or paste a YouTube/audio URL, with optional speaker detection
- **Local or cloud — your choice** — all core features (transcription, AI reasoning, speaker diarization, semantic search) work with local models or cloud providers — including Apple Neural Engine (Core ML) acceleration for Ribbon 1 and Parakeet on Apple Silicon, and GPU-accelerated local Whisper and cleanup on Metal, CUDA, and Vulkan (AMD/Intel)
- **Enterprise controls** — enforce organization policy, company SSO and SCIM, and centrally managed Anthropic, Amazon Bedrock, or Azure OpenAI access without distributing cloud keys
- **Public API & MCP** — manage notes and transcriptions programmatically or connect your AI assistant via the [MCP server](https://docs.openwhispr.com/integrations/mcp)

## Free vs. paid

OpenWhispr is MIT-licensed. Everything that runs on your device is free, with no account and no word limit:

| Free from OpenWhispr (on-device or your own keys)                              | Free OpenWhispr Cloud               | Paid Cloud plans                                                |
| ------------------------------------------------------------------------------ | ----------------------------------- | --------------------------------------------------------------- |
| Local transcription (Ribbon 1, Whisper, Parakeet, Cohere, Orukeet)             | 2,000 hosted words/week             | Unlimited cloud transcription                                   |
| Local AI models (OpenWhispr Text Edit, Qwen, Gemma, LFM) and local AI agent    | 5 hours of meeting recordings/month | 20 hours/month (Pro) or unlimited (Business) meeting recordings |
| Local speaker diarization                                                      | Teamspaces for signed-in users      | Sync across devices                                             |
| Local notes, folders, and semantic search\*                                    |                                     | Public note links                                               |
| Custom dictionary and 100+ languages                                           |                                     | Personal API access and MCP integration                         |
| Cloud transcription with your own API keys (provider charges and limits apply) |                                     | Mobile app, workspace roles, and SSO                            |

The free Cloud allowance is 2,000 words/week and 5 hours of meeting recordings/month; the remaining Cloud features in the third column require a paid plan. Teamspaces are free for signed-in users; creating a team inside a workspace requires the Business plan. See **Settings → Plans** in the app for current pricing.

\* On Intel Macs, notes search falls back to keyword matching instead of semantic search.

## Quick start

```bash
git clone https://github.com/OpenWhispr/openwhispr.git
cd openwhispr
npm install
npm run dev
```

Requires Node.js 24+. See the [full documentation](https://docs.openwhispr.com/quickstart) for setup guides, platform-specific instructions, and build details.

The list of models the desktop app offers lives in [`model-registry`](model-registry/); see its [`CONTRIBUTING.md`](model-registry/CONTRIBUTING.md) to add or correct a model.

The commands above run the desktop application, which remains at the repository root. The Expo mobile application lives in [`openwhispr-mobile`](openwhispr-mobile/) with its own dependencies, lockfile, build configuration, and release process. See the [mobile README](openwhispr-mobile/README.md) for its setup instructions.

## Meeting screenshots (this fork)

While a meeting note is recording, this fork can save pictures of the meeting window on the Mac so a later read of the notes database can see what was on screen (a shared screen, a pasted chat, a console). It is off until you turn it on under **Settings → Speech to Text → Note Recording → Save meeting screenshots**. Nothing is uploaded, and cloud sync does not include the files or the rows.

The capture follows the picture:

- **Gallery** (attendee tiles): every 30 seconds for the first 5 minutes, then every 5 minutes, and also when the grid changes enough that someone likely joined or left. The last 5 minutes of those 30-second frames are held in memory and written when recording stops. A later frame that is nearly the same replaces the buffered one.
- **Screenshare** (a shared terminal, document, slides, or browser): checked every 5 seconds. Unchanged frames are skipped. A real change, such as a new slide or a scrolled terminal, is saved.
- The mode switches only after two samples agree, so it does not flicker. Each saved row records `gallery` or `screenshare`.
- Those intervals, and the 5-minute opening and ending window, are editable. The minimum is 2 seconds.
- Only the meeting window is captured (Teams, Zoom, Google Meet in a browser, Webex), preferring a window whose title says a screen is being shared. If none is found, the main display is used unless you turn that fallback off. Windows and Linux do nothing.

Files land in the app's existing data folder, next to the notes database:

```text
~/Library/Application Support/open-whispr/meeting-screenshots/<note id>/<timestamp>.jpg
```

The timestamp is UTC ISO 8601 with colons replaced by hyphens, for example `2026-12-09T21-54-01.123Z.jpg`. Rows are in the same database as the notes, `~/Library/Application Support/open-whispr/transcriptions.db`, table `meeting_screenshots`:

| column         | meaning                                                                  |
| -------------- | ------------------------------------------------------------------------ |
| `note_id`      | the note that was recording                                              |
| `timestamp_ms` | Unix epoch milliseconds, the same clock as transcript segment timestamps |
| `file_path`    | absolute path of the JPEG                                                |
| `window_title` | title of the window that was captured                                    |
| `capture_mode` | `gallery` or `screenshare`                                               |

Deleting a note removes its screenshot rows and files. If Screen Recording is not granted, captures are skipped and the recording continues. macOS applies a Screen Recording grant on the next launch; the app already asks for Screen & System Audio Recording.

### Build and install on an Apple Silicon Mac

An unsigned local build is enough. You need Node.js 24 (`.nvmrc`) and the Xcode command line tools, which compile the small window-list helper.

```bash
nvm use
npm install
MICROSOFT_CALENDAR_CLIENT_ID='<Azure app client id>' CSC_IDENTITY_AUTO_DISCOVERY=false npm run build:mac -- --arm64
```

`npm run build:mac` runs the Mac prebuild (native helpers included) and then packages the app. `--arm64` selects Apple Silicon. The app is written to `dist/mac-arm64/OpenWhispr.app`.

Microsoft Calendar refresh uses `MICROSOFT_CALENDAR_CLIENT_ID`, a public OAuth client id (no client secret). Release builds write it into `.env` from the GitHub Actions secret of the same name, and electron-builder copies that file to `OpenWhispr.app/Contents/Resources/.env`. The packaged app loads it from there. It does not inherit the shell that ran the build, and the id is not in the repo: GitHub will not return a secret's value. Export it for the command above, or put it in a gitignored `.env` in the repo root. `npm run dev` reads that file directly and does not need the export. Do not commit the id.

Quit OpenWhispr first. The fork uses the same data folder as the installed app, so notes, transcriptions, and models stay in `~/Library/Application Support/open-whispr`. Do not delete that folder.

Replace `/Applications/OpenWhispr.app`:

```bash
osascript -e 'quit app "OpenWhispr"'
rm -rf /Applications/OpenWhispr.app
cp -R dist/mac-arm64/OpenWhispr.app /Applications/
xattr -dr com.apple.quarantine /Applications/OpenWhispr.app
```

The first launch of an unsigned build may be blocked as from an unidentified developer. Right-click the app and choose Open once, after the `xattr` command above.

To run the build beside the installed app instead of replacing it, open `dist/mac-arm64/OpenWhispr.app` directly. Quit the copy in `/Applications` first: both share one instance lock and the same data folder. A binary at a new path may need Screen Recording granted again. `npm run dev` runs the unpackaged app and compiles the window helper as part of that.

## Documentation

Visit **[docs.openwhispr.com](https://docs.openwhispr.com)** for:

- [Getting started](https://docs.openwhispr.com/quickstart)
- [Platform guides](https://docs.openwhispr.com/platform/macos) (macOS, Windows, Linux)
- [API reference](https://docs.openwhispr.com/api/overview)
- [MCP server setup](https://docs.openwhispr.com/integrations/mcp)
- [Troubleshooting](https://docs.openwhispr.com/troubleshooting)

Repo examples:

- [Custom ASR shim](examples/custom-asr-shim/) for Self-Hosted transcription against non-OpenAI-compatible ASR APIs

## Tech stack

React 19, TypeScript, Tailwind CSS v4, Electron 43, better-sqlite3, Core ML, whisper.cpp, sherpa-onnx, onnxruntime-node, llama.cpp, shadcn/ui

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=OpenWhispr/openwhispr&type=date&legend=top-left)](https://www.star-history.com/#OpenWhispr/openwhispr&type=date&legend=top-left)

## Sponsors

<p align="center">
  <a href="https://console.neon.tech/app/?promo=openwhispr">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://neon.com/brand/neon-logo-dark-color.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://neon.com/brand/neon-logo-light-color.svg">
      <img width="250" alt="Neon" src="https://neon.com/brand/neon-logo-light-color.svg">
    </picture>
  </a>
</p>

<p align="center"><a href="https://console.neon.tech/app/?promo=openwhispr">Neon</a> is the serverless Postgres platform powering OpenWhispr Cloud.</p>

## Contributing

We welcome contributions. Fork the repo, create a feature branch, and open a pull request. See the [contributing guide](https://docs.openwhispr.com/contributing) for development setup and guidelines.

## License

[MIT](LICENSE) — free for personal and commercial use.

## Acknowledgments

- **[OpenAI Whisper](https://github.com/openai/whisper)** — speech recognition model powering local and cloud transcription
- **[whisper.cpp](https://github.com/ggerganov/whisper.cpp)** — high-performance C++ implementation for local processing
- **[NVIDIA Parakeet](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)** — fast multilingual ASR model
- **[FluidAudio](https://github.com/FluidInference/FluidAudio)** — Core ML / Apple Neural Engine runtime for Parakeet and Ribbon 1 on macOS
- **[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)** — cross-platform ONNX runtime for transducer inference
- **[Hugging Face](https://huggingface.co/)** — model hub hosting Ribbon 1, OpenWhispr Text Edit, Whisper, Parakeet, Cohere, and embedding model weights
- **[llama.cpp](https://github.com/ggerganov/llama.cpp)** — local LLM inference for AI text processing
- **[Electron](https://www.electronjs.org/)** — cross-platform desktop framework
- **[React](https://react.dev/)** — UI component library
- **[shadcn/ui](https://ui.shadcn.com/)** — accessible components built on Radix primitives
- **[Neon](https://console.neon.tech/app/?promo=openwhispr)** — serverless Postgres powering OpenWhispr Cloud
