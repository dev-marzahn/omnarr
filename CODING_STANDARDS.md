# Coding standards

Reviewers check every change against these, beside the diff and the
engineering rules in [CONTRIBUTING.md](CONTRIBUTING.md#engineering-rules).
Format, lint and types are `vp check`'s; these are the calls no check can
make. A breach fails review.

## Code that deletes files

Every path that can delete or retire a file under the library or
`/data/originals` (`deleteLibraryFiles`, `retireOldVersions`, a swap's
`replacesPath`, `deleteWork`, the worker's `maintenance` and `prepare`
jobs) is the riskiest code in Omnarr: one wrong branch deletes the user's
only playable copy.

- **Named in the pull request.** A pull request that touches such a path
  says which files it deletes and when, and what changed in that list. A
  deletion the pull request doesn't name fails review, even when it looks
  right.
- **The four cases tested.** A test for each kind of file the path can
  meet: a **scanned** file (the user's own), a **misread** one (parsed to
  the wrong Unit), a **kept original** (under `originals/`), and a
  **pending** one (a Rendition not yet done). Each test asserts which files
  survive, not just which are deleted.
- **Paths checked.** A path built from data (a title, a client's
  `contentPath`) is tested with `..`, an empty string and a path outside its
  area.

## Queries on growing tables

A query over a table that grows with use (blocklist, grabs, jobs, events,
search attempts) reads more on every call until it passes Convex's read
limits. A query a page reads uses `order('desc').take(CAP)` with the cap
in `packages/contracts`, or paginates, and the page says when the cap is
reached. Each bound has a case in `packages/backend/test/queryCost.test.ts`
(its counter files `db.get` reads under `get`). A `.collect()` on such a
table fails review; a `.collect()` on an index narrowed to one Work or Unit
is fine.
