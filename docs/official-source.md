# Official source: build pipeline and sync (official-source.md)

v1.0 | t18 | Owner: software-architect | Depends on: docs/cask-conversion.md (v1.0)

## 0. Overview

The official mup source is a git repository, [Melieahs/mup-packages](https://github.com/Melieahs/mup-packages),
holding pre-converted mup manifests for the Homebrew Cask catalog. The
`mup` client itself never converts Casks and never talks to Homebrew: it
downloads `index.json` + manifests from an HTTPS source registered with
`mup repo add`. Generation happens in `scripts/build-source.mjs` (local and
CI), scheduled by a GitHub Actions daily workflow that commits only what
actually changed.

## 1. Repository layout (mup-packages)

```
mup-packages/
+-- .github/
|   +-- workflows/
|       +-- sync-casks.yml        # daily sync job (clones the public mup toolchain)
+-- source/
    +-- manifests/
    |   +-- <id>.json             # one mup Manifest per converted cask (native V1-V12)
    +-- index.json                # native source index (schemaVersion 1, sorted by id)
    +-- upstream.json             # provenance metadata (NOT part of change detection)
    +-- conversion-report.json    # per-cask conversion report (informational)
```

`index.json` is the native index the client fetches on `mup update`:

```
json
{
  "schemaVersion": 1,
  "generatedAt": "2026-01-01T00:00:00.000Z",
  "arch": "x86_64",
  "packages": [
    {
      "id": "1password",
      "name": "1Password",
      "version": "8.10.0",
      "manifest": "manifests/1password.json",
      "download": { "format": "zip" }
    }
  ]
}
```

`upstream.json` records provenance and is intentionally excluded from
change detection (see 4.4):

```
json
{
  "fetchedAt": "2026-01-01T00:00:00.000Z",   // determinism: see 4.2
  "source": "https://formulae.brew.sh/api/cask.json",
  "tap_git_head": null,                      // populated when the source provides a git head
  "converterVersion": "1.0.0",
  "arch": "x86_64",
  "macos": "26",
  "counts": { "total": 7000, "ok": 6200, "skipped": 400, "failed": 0, "unsupported": 15000 },
  "unsupportedByFeature": { "artifact:pkg": 120, "uninstall:pkgutil": 120, "...": 0 }
}
```

## 2. Client usage

```
sh
# Register the official source (HTTPS, sha256-verified artifacts):
mup repo add https://raw.githubusercontent.com/Melieahs/mup-packages/main/source

# Fetch the source index only (conditional requests; manifests are fetched
# lazily on first show/install and cached under repos/<name>/manifests/):
mup update

# Query:
mup search firefox
mup show firefox
mup install firefox
```

Notes:

- One target (`arch` + `macos`) per source directory. A client on Apple
  silicon adds an `arm64` source directory registered the same way once
  generated (`source-arm64/`, not part of the P0 pipeline).
- The index of the official source lists thousands of packages, so the client
  syncs only index.json: a package manifest is downloaded on first use and
  cached, which keeps `repo add`/`mup update` fast. A manifest that cannot be
  fetched or validated fails only that package (exit code 4 or 1), never the
  whole source.
- Artifact downloads go through the manifest `download` URL with SHA-256
  verification enforced by the client (docs/p0-requirements.md 3.x).
- `upstream.json` / `conversion-report.json` are for humans and CI
  summaries; the client only reads `index.json` and `manifests/`.

## 3. build-source.mjs reference

```
sh
node scripts/build-source.mjs --input <dir|file> --output <dir> [options]
node scripts/build-source.mjs --casks [url] --output <dir> [options]
```

Requires Node >= 20; zero runtime dependencies; imports the converter from
`dist/converter` (run `npm run build` first).

| Option | Default | Meaning |
| --- | --- | --- |
| `--input <dir\|file>` | (required unless `--casks`) | Local Cask JSON file(s); CI and tests |
| `--casks [url]` | `https://formulae.brew.sh/api/cask.json` | Fetch the Cask JSON endpoint with built-in `fetch` |
| `--output <dir>` | `source/` | Output directory (manifests/, index.json, upstream.json) |
| `--arch x86_64\|arm64` | `x86_64` | Conversion target architecture |
| `--macos <major\|codename>` | latest supported | Target macOS major (e.g. `26`, `sonoma`) |
| `--limit N` | all | Convert only the first N casks (disables pruning; for smoke runs) |
| `--concurrency N` | `4` | Parallel HEAD probes in network mode |
| `--format-hints <file>` | none | JSON `{ "<url>": "dmg\|zip\|tar\|pkg" }` for extension-less URLs |
| `--now <iso>` | derived | Force the timestamp used everywhere (tests/CI determinism) |

### 4.1 Pipeline

1. Read the cask list (`--input` files or one `fetch` of the endpoint; the
   response must be a JSON array of objects).
2. Convert every cask through the mup converter (`dist/converter` is
   imported, never re-implemented). One failing cask becomes a
   `failed`/`skipped` report entry with its reason; the batch continues.
   A whole-batch failure exits non-zero.
3. Network mode only: extension-less artifact URLs that failed with
   `unknown-format` are probed with HEAD (docs/cask-conversion.md 4.7) and
   the batch is re-converted with the resolved hints. Probes are HTTPS
   (loopback HTTP allowed for tests), 30s timeout, bounded by
   `--concurrency`.
4. Every produced manifest is re-validated with the core checker
   (`checkManifest`, rules V1-V12); a manifest that fails validation is
   downgraded to a `failed` entry and never reaches the index.
5. Write `manifests/<id>.json`, `index.json`, `conversion-report.json`,
   `upstream.json` - only files whose content changed (4.3). Pruning
   removes manifests no longer in the ok set (disabled under `--limit`).
6. Refuse to write an empty source: if the input has entries but zero ok
   conversions, exit `6` and write nothing.

### 4.2 Deterministic timestamps (idempotency)

`fetchedAt` (and `now` passed to the converter, hence `generatedAt`) is
derived deterministically, so re-running with the same input writes
nothing:

- `--input`: the max mtime of the input files (ISO 8601).
- `--casks`: the response `Last-Modified` header parsed to ISO 8601;
  wall-clock time only when the header is absent.
- `--now <iso>` overrides both (tests).

### 4.3 Idempotent writing

Every file is written only when its serialized content differs from the
one on disk (`writeIfChanged`). `upstream.json` additionally keeps its old
copy untouched when nothing else was written and the upstream payload is
stable after stripping `fetchedAt`/`etag`/`lastModified` - so a no-op sync
run produces a clean git tree and therefore no commit.

### 4.4 Change detection

Commits include `manifests/`, `index.json`, `conversion-report.json`.
`upstream.json` is committed too, but never *triggers* a commit by itself:
if only its volatile fields (`fetchedAt`, `etag`, `lastModified`) changed,
the old file is kept and the run reports `wrote=nothing-new`.

### 4.5 Exit codes

| Code | Meaning |
| --- | --- |
| `0` | success |
| `1` | usage error, or `dist/converter` missing (run `npm run build`) |
| `2` | input error (unreadable file, invalid JSON, non-array endpoint payload) |
| `3` | fetch error (network/timeout/HTTP status) |
| `4` | output write error |
| `5` | whole-batch conversion failure |
| `6` | empty source refused (entries present, zero ok) |

## 5. CI (sync-casks.yml)

The workflow lives in the **mup-packages** data repository at
`.github/workflows/sync-casks.yml` (not in this repository): it checks out
mup-packages, clones the public `Melieahs/mup` toolchain and commits only
changed files under `source/`.

1. The file is maintained in mup-packages; edit it there.
2. Triggers: daily `cron: '30 3 * * *'` plus manual `workflow_dispatch`.
3. Steps: checkout mup-packages -> clone `Melieahs/mup` (depth 1) ->
   setup-node 20 -> `npm ci && npm run build` ->
   `node /tmp/mup/scripts/build-source.mjs --casks --output source --arch x86_64 --macos 26`.
4. Commit gate: `git status --porcelain source`; empty means
   *no changes - nothing to commit* (recorded in the step summary and the
   job still succeeds). Otherwise commit as `mup-sync-bot` with the
   fetchedAt/counts from `upstream.json` in the message, then push.
5. Failure policy: any non-zero build-source exit (bad endpoint, empty
   source, batch failure) fails the job - nothing is committed. A failed
   scheduled run is retried by the next day's run; no manual action is
   needed unless the failure persists.
6. Step summary: fetchedAt and counts from `upstream.json`.

The toolchain version is pinned implicitly by the mup `main` HEAD at run
time; `upstream.json` records `converterVersion` so every commit is
traceable to the converter that produced it.

## 6. Rollback

- Source data: `git revert <commit>` in mup-packages (single commit per
  sync run, bot identity); push immediately restores the previous index
  and manifests for all clients.
- Manifests and index.json are regenerated from scratch each run, so a
  reverted commit is not resurrected by the next run unless the upstream
  cask data changed back.

## 7. Tests

`tests/scripts/build-source.test.ts` runs the script as a subprocess
(asynchronous spawn - a synchronous spawn would block the test worker's
event loop and deadlock the in-process fixture servers):

- offline generation: manifests/index/upstream shape, counts, sorted ids,
  every manifest passes `checkManifest`
- idempotency: identical second run changes no file (content + mtime),
  reports `wrote=nothing-new`
- `--limit` truncation
- failure isolation: one failing cask does not abort the batch; reason
  recorded in stderr and the report
- input errors: malformed JSON -> exit 2; conflicting modes -> exit 1
- network mode: `Last-Modified`/`etag` capture, HEAD probing against a
  local TLS fixture (self-signed cert injected via `NODE_EXTRA_CA_CERTS`
  - test process only), HTTP 404 -> exit 3

## 8. Out of scope

- Signature/codesign metadata in the official source (P2, see
  docs/p0-requirements.md N-list).
- `tap_git_head` is `null` unless the upstream provides a git head;
  the Homebrew JSON API does not expose one.
- Multi-target source layout (one directory per arch/macos) is a
  convention; the P0 workflow generates the x86_64/26 target only.
- Differential/incr. sync of the Cask catalog (full fetch each run).

