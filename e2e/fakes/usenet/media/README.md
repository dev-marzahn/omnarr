# Sample media

The files the Newznab and NNTP fakes serve as the e2e catalogue's releases (`../catalogue.ts`). The torrent fakes serve `sample.mkv` under every torrent's name (`../../torrent/catalogue.ts`). All of them are generated from ffmpeg's `testsrc2` pattern and a 440 Hz tone, not taken from anywhere.

| File                      | Release                                                            | What it is                                                                                                                |
| ------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `webdl.mkv`               | `Harbour.Lights.S01E01.1080p.WEB-DL.DDP5.1.H.264-GRPB`             | Worker fixture (see below)                                                                                                |
| `sample.mkv`              | `Harbour.Lights.S01E02…-GRPB` (served damaged) and the unclear one | 2 s, H.264 (High, 160×90, 25 fps) and AAC (LC, 48 kHz stereo) in Matroska, about 19 KB                                    |
| `two-audio.mkv`           | `Harbour.Lights.S01E02.1080p.WEB-DL.AAC2.0.H.264-GRPF`             | `sample.mkv` with a second AAC track: English (default, 440 Hz) and Japanese (660 Hz), about 28 KB                        |
| `generated/hevc-1min.mkv` | `Harbour.Lights.S02E01.1080p.WEB-DL.DDP5.1-GRPB`                   | A minute of 1920×1080 HEVC Main 10 (libx265 `ultrafast`, 1 Mbit/s) with E-AC-3 5.1, about 10 MB; not committed, see below |
| `cut-short.mkv`           | `Harbour.Lights.S02E02.1080p.WEB-DL.DDP5.1-GRPB`                   | Worker fixture (see below)                                                                                                |

The two copies keep the fakes self-contained: each fake's container mounts only `e2e/fakes/`. Copy them again when the worker's fixtures are regenerated ([their README](../../../../apps/worker/test/fixtures/media/README.md)).

**The S02E01 file** gives the test time to kill the worker during a transcode and check that it starts again. [Stack setup](../../../stack.ts) skips an existing `generated/hevc-1min.mkv`. Otherwise it tries to hard-link the [cached file](../../../../CONTRIBUTING.md#setup) and copies it if the link fails. On a cache miss it runs ffmpeg in the worker image with the arguments from `GENERATED_MEDIA` in [the catalogue](../catalogue.ts). To force regeneration, remove both the local file and its cache entry, keyed by the ffmpeg arguments.

`sample.mkv` was made with ffmpeg 8 with libx264 (the bytes may differ between ffmpeg builds):

```sh
ffmpeg -f lavfi -i testsrc2=size=160x90:rate=25:duration=2 -f lavfi -i sine=frequency=440:sample_rate=48000:duration=2 \
  -c:v libx264 -preset veryslow -crf 35 -pix_fmt yuv420p -profile:v high -c:a aac -b:a 32k -ac 2 \
  -map_metadata -1 -fflags +bitexact -flags:v +bitexact -flags:a +bitexact -shortest sample.mkv
```

`two-audio.mkv` the same way, with a second tone:

```sh
ffmpeg -f lavfi -i testsrc2=size=160x90:rate=25:duration=2 -f lavfi -i sine=frequency=440:sample_rate=48000:duration=2 \
  -f lavfi -i sine=frequency=660:sample_rate=48000:duration=2 -map 0:v -map 1:a -map 2:a \
  -c:v libx264 -preset veryslow -crf 35 -pix_fmt yuv420p -profile:v high -c:a aac -b:a 32k -ac 2 \
  -metadata:s:a:0 language=eng -metadata:s:a:1 language=jpn -disposition:a:0 default -disposition:a:1 0 \
  -map_metadata -1 -fflags +bitexact -flags:v +bitexact -flags:a +bitexact -shortest two-audio.mkv
```

Without ffmpeg on the host, run the same command in a container of the worker image, for example `docker run --rm -v "$PWD":/out -w /out --entrypoint ffmpeg ghcr.io/dev-marzahn/omnarr-worker:<version> <the arguments above>`.
