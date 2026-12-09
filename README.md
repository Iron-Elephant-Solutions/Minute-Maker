# Minute Maker

Minute Maker is a local-first desktop app that turns meeting recordings into editable transcripts and minutes.

**Prototype:** Minute Maker is under active development. Expect bugs and changes. Review generated minutes before relying on or sharing them.

## Features

- Transcribe audio and video recordings locally with Whisper.
- Import an agenda PDF or enter agenda text manually.
- Review and edit transcripts before generating minutes with a local model.
- Edit and export minutes as Word, PDF, or plain text.
- Optionally export and email results automatically with Auto Mode.

Audio, video, transcripts, and minutes are processed locally. Recordings are not uploaded to a transcription service. Optional email delivery sends the selected attachments to your configured mail server.

## Download

Installers for macOS, Windows, and Linux will be available on the [Releases page](https://github.com/Iron-Elephant-Solutions/Minute-Maker/releases). Early builds may be unsigned and trigger operating system warnings.

The Whisper model downloads during first-run setup, and the minutes model downloads when first used. An internet connection is required for these downloads; after setup, transcription and minutes generation can work offline. Allow about 2 GB of disk space for the minutes model.

## Run From Source

Requires Node.js 24 or newer and pnpm 10.

```sh
pnpm install
pnpm start
```

To run the tests:

```sh
pnpm test
```

## Notes

- Auto Mode bypasses transcript review. Generated minutes are a first draft and may omit or invent details.
- Transcription currently supports English only. Processing runs on the CPU and can take several minutes.
- Original agenda PDFs and recordings are referenced, not copied into the event archive. Keep those files available at their selected paths.
- If secure system storage is unavailable, SMTP settings last only for the current session.

## License

[MIT](LICENSE)
