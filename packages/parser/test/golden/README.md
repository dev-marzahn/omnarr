# Golden corpus

The parser's golden corpus. `golden.test.ts` parses every line and fails on any difference, printing the fields that differ. There is no update mode: an expectation changes only by editing its line. How to add a case, and where its title may come from, is in [CONTRIBUTING.md](../../../../CONTRIBUTING.md#parser-corpus).

## Format

[The loader](corpus.ts) defines the file names (`FILES`) and validates each nonblank line against `Case`. Here is a record from [series.jsonl](series.jsonl), expanded for readability:

```json
{
  "title": "The.Long.Harbor.S01E02.1080p.WEB-DL.DDP5.1.H.264-GRPA",
  "kind": "series",
  "expected": {
    "title": "The Long Harbor",
    "normalizedTitle": "the long harbor",
    "episodes": [{ "season": 1, "episode": 2 }],
    "resolution": 1080,
    "source": "webdl",
    "videoCodec": "h264",
    "audioCodec": "eac3",
    "audioChannels": "5.1",
    "group": "GRPA",
    "languages": [],
    "notes": ["languageAssumed"]
  },
  "source": "handwritten",
  "addedIn": "M2"
}
```

The outer `source` says where the title came from: `handwritten` for a title invented for the corpus, `indexer` for one collected from a contributor's own indexer. `expected.source` describes the release itself (`webdl` here).

[Comparison rules](corpus.ts):

- `notes` is always checked, as `[]` when not listed, except `unparsedTokens:` entries.
- Objects (`edition`, `pack`, `revision`) compare by content; lists compare in order.
- A title appears once in the whole corpus.

## The corpus rule

[The tests](../golden.test.ts) require at least 20 non-empty expectations per `ParsedRelease` field. Missing values, `null`, `false`, empty strings, empty lists and empty objects don't count. A `revision` counts only if `version > 1`, `real > 0` or `repack` is true.

The category minimums in [`corpusRule`](corpus.ts) apply even without indexer titles. If any case has `source: "indexer"`, the tests also require at least 500 cases overall, including at least 250 from indexers.
