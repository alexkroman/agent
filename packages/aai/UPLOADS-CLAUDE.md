---
summary: >-
  The client half of workflow uploads: the upload and parts routes, the
  contiguous-prefix `size`, the platform claim, coverage, width and resume
read_when: >-
  changing `workflow-upload*.ts`, `step-uploads.ts`, `upload-coverage.ts` or
  `_upload-resume.ts`
---

# packages/aai — uploads (the client half)

Moved out of `packages/aai/src/sdk/CLAUDE.md` to keep that auto-loaded guide
under its cap (#1964); paths are relative to `src/sdk/`.

## Uploads (the client half)

The store and why record and bytes pair off one `DATABASE_URL` are in
`packages/aai-runtime/src/CLAUDE.md`, "An upload's bytes are OBJECTS".

- **`POST /workflows/uploads`** answers once every byte is stored.
  **`PUT /workflows/uploads/:id`** lets the caller name the id first; the record
  exists from the first byte with `complete: false` and a growing `size`.
  **`complete` is the only field a body may exit on** (a stalled `size` is a
  slow link or a dead client). Reader: `step-uploads.ts`.
- **Parts** (`POST …/parts?total=`, `PUT …/parts?offset=`) are the DEFAULT for
  `api.upload(file)` unless `parallel: false`. A part starts on an
  `UPLOAD_CHUNK_BYTES` boundary, and **`size` is the CONTIGUOUS prefix, never
  the sum** — else a reader reads a hole. `complete` = prefix reaches the
  declared total.
- **On the platform the bytes go to a platform route** and a bodyless
  `PUT …&stored=1` claim tells the agent; the store asks the BUCKET for the
  size, never the caller. The claim (`directParts`) picks the path. Batched
  receipts: `UPLOAD_CLAIM_BATCH` / `UploadCreated.claimBatch`.
- **`UploadInfo.ranges` coverage is ONE rule**, `upload-coverage.ts`:
  `uploadCovers` & co. and the read clamp.
- **Width 8 × 8 MiB** — `UPLOAD_PART_CONCURRENCY`'s doc owns why; read it and
  `scripts/upload-sweep.mjs` (`pnpm bench:uploads`) before moving either.
- **An outage-shaped failure RE-ENTERS the upload with `resume: true`**
  (`_upload-resume.ts`), except an abort (also how PAUSE arrives), a refusal
  status, or an acknowledged-never-written record.
- **The parts path DECLINES rather than fails** (uncuttable body, one-part file
  for `upload`, 404 on declaration), and is the only path that may RETRY — a
  retried single `POST` mints a second upload. `workflow-upload-parts.ts` and
  `aai-runtime/src/uploads/store.ts` carry backoff and `Retry-After`.
