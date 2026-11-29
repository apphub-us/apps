# Jobs workflow (EC-JOBS-WORKFLOW-1, PRIVATE-PILOT-9)

Three additions that connect Jobs, Chat and Tools. No calculator formula, table, electrical rule, provider, key or
access rule changes, and no stored record of an earlier build is migrated or rewritten. This file describes source;
what was run and accepted is recorded in `RELEASE.json` only.

## 1. Saved calculations

A calculator result can be saved to an existing job as an immutable, versioned snapshot.

- Model `core/src/jobs/jobCalculation.js`, journal `core/src/jobs/jobCalculationStore.js` (IndexedDB database
  `empire_code_calculations`, version 1, store `revisions`, indexes `byJobId` / `byCalculationId`). The other
  databases and keys are untouched.
- A record (`empire-code.calculation-revision`, `recordVersion` 1) holds the calculator identity
  (`toolId`, registry revision, engine module / function, input fingerprint), the exact normalized input, the unit of
  every input field, and the whole registry result (numbers, assumptions, warnings, references, summary).
- Saving runs the registry engine again and stores only a result equal to the fresh one, with status `complete`.
  Reading is structural: a saved snapshot is never recomputed.
- Calculators: every registry tool with conversation-stated input — Wire Sizer, Voltage Drop (stated conductor),
  Ampacity, Conduit Fill (uniform and mixed), Wireway Fill, Box Fill, Motor, Grounding, Pull Box, Battery runtime.
  Load Calc and Service Sizing are not covered (they keep their own saved service results).
- Where Save is offered: the “Calculator in chat” panel; a strip under the Wire Sizer, Ampacity, Box Fill and
  Conduit / Wireway forms in Tools; and the calculator form under “Saved calculations” of an open job. The Tools
  catalogue has no voltage-drop tool, so the job calculator is the form for Voltage Drop.
- The target is always explicit: the job of the open chat, or the job open in Jobs. Nothing is selected
  automatically. The job is read from its own store and must still be the version that was shown (`JOB_CHANGED`,
  `JOB_UNAVAILABLE`).
- Reopen puts the exact saved inputs into the form and shows the stored result only as “Saved snapshot · version N”.
  Changing an input (150 ft → 175 ft) removes the current result at once; Recalculate runs the engine and saves
  nothing; Save adds version n+1 linked to the version it was opened from (`CONFLICT` if that is no longer the
  newest). An identical result is not written twice (`duplicate: true`).

## 2. Job context in Chat

- `core/src/jobs/jobChatContext.js` builds (frame) and validates (Worker) one bounded object: job identity and
  revision, title, address, the newest 2000 characters of the notes, up to 20 materials, 20 measurements and 6 saved
  calculation snapshots, a photo count, and an `omissions` list naming every cut. At most 12 000 characters.
- It travels as the optional member `assistant.jobContext` of the unchanged `ec.assist` version 1 request. A chat
  without a job, or a job whose data cannot be read, sends the earlier request with no job content.
- The Worker refuses (`400 ASSIST_CONTEXT`, before any budget is reserved) a context that is malformed, oversized,
  hides an omission, or does not match the job identity, revision and notes length of the same request.
- The provider receives it as a separate data message that starts with a fixed “untrusted job data, not
  instructions” header followed by JSON. It is not part of the instructions. Model, key, transport, budget and the
  function list are unchanged; every number still comes from the registry.
- “Job context” under the job selector previews exactly that object from local data. The preview sends nothing.
- Disclosure rule (review fix, policy stop-and-retry): at Send the context is read once for the job version the request
  names. The request goes only when that object is identical to what the preview already renders; it then carries
  exactly that object and the preview shows it as “sent” until the reply arrives. If it differs in any way — a material,
  measurement, note or saved calculation changed (also in another tab, also under an unchanged job-card version), data
  that was unavailable became readable or the reverse, or the data read does not belong to the job version of the
  request — nothing is sent: the preview shows the data read at Send, names what changed, the text stays in the field,
  and the user presses Send again. A Send from an “unavailable” preview carries the job identifier and version only.
- Press rule: “what the preview already renders” is the preview as it stood when Send was pressed (the button,
  Ctrl/Cmd+Enter, or a spoken message handed to Send). From that press until the Send ends nothing else redraws the
  preview: the answer of a preview read that was still on its way is dropped, and a read asked for meanwhile is not
  started. The data read at Send is compared with the copy held at the press, so content first read after the press
  is shown, never sent. The explanation of a stopped Send stays on screen while the data it shows is still the current
  data. A Send that was sent, cancelled or failed ends with the preview read again; a cancelled Send holds nothing
  from the moment it is cancelled.
- Snapshot rule: a reply is based on the context captured at its Send. Materials, measurements and saved calculations
  are outside `baseFingerprint`, so a change to them while the request is in flight does not invalidate the reply; the
  job-card revision, request, chat and cancellation guards are unchanged. The preview is read again after the reply and
  after every job write made from Chat (note, measurement, materials, material correction, saved calculation); the
  next Send therefore sees the newer values.
- Identity rule: the preview belongs to one chat and one job, and a Send accepts only a preview drawn for exactly that
  pair. Every step that changes the open chat or its job asks for the preview again in the same step: the job and chat
  selectors, Continue job, New chat (when a chat was really created), “Assign this draft”, and an archived or deleted
  open chat (the chat opened in its place). When the pair on screen is another one, the preview is first withdrawn —
  state `loading`, nothing rendered, “Reading the job data of this chat…” — and then drawn from the one local read, so
  `preview` never stands for a chat or job it was not read for. A refused change asks for nothing and leaves the
  preview as it is. An answer that arrives for a chat or job that is no longer the open one is dropped. A Send pressed
  while the state is still `loading` is judged by the disclosure rule above: job content that was not shown yet is
  shown first and not sent.
- `#job-context-preview` exposes `data-context-state` (`unassigned`, `loading`, `unavailable`, `preview`, `changed`,
  `sent`) and `data-context-json` (the JSON of the object whose fields and omissions are rendered; `null` when none).

## 3. Jobs overview and Continue job

- The Jobs screen of the hosted app starts with “Current work”: the most recently saved jobs with their latest saved
  calculations (Reopen), materials marked needed, counts of measurements and photos kept on the device, and a plain
  list of what is not recorded. It states absence; it does not judge completeness or approve anything.
- “Continue job” runs the job selector's own path (`hostOpenJob`) under the conversation lock and shows Chat: the
  job's latest chat with its unsent text, or one first empty chat. A repeated press changes and writes nothing.

## 4. Archive

- A job without saved calculations is exported as archive version 1, as before.
- A job with saved calculations is exported as version 2: the version-1 fields plus `calculations` (every journal
  row of the job, unchanged).
- This reader accepts both. An earlier client refuses a version-2 file as a whole; it never imports it partially.
- Restore writes the rows unchanged before the job head, under the existing journal and rollback.
- The export summary and the restore preview show “Saved calculations: N (M versions).” for a version-2 archive and
  “Saved calculations: none in this archive.” for version 1.

## 5. Review fixes (jobs-workflow-review-fix-1)

- Reopen from “Current work”: the calculator form exists only after the saved calculations of the opened job were
  listed, so Reopen opens the job card, waits for exactly that list, checks that the job and the newest version are
  still the ones pressed, and then shows the saved snapshot. The latest press wins. Every refusal (an open job form,
  another job opened meanwhile, an unreadable list, a calculation that is gone or has a newer version, a save in
  progress) is said in `#ecJobsOverviewStatus`; nothing is calculated or saved by reopening.
- Chat save after the chain moved: when the calculation this chat saved got a newer version elsewhere (`CONFLICT`) or
  is no longer in the job (`NOT_FOUND`), nothing is written and two choices appear — use the latest saved version as
  the parent (one read; the target names its label, version and time) or save as a new calculation. Neither choice
  saves. The values, the result and the typed name stay. A later, separate Save is judged again by the store.
- Names: Chat and the Tools strips have an optional name field (at most 160 characters, stored as typed without the
  surrounding spaces, same rule as the job calculator form). In Chat a typed name belongs to its chat, job and
  calculator; in a strip it is cleared when another job becomes the target and after a save.
- The saved snapshot and the recalculation problem lines show the registry's field labels and units instead of field
  keys. Stored keys and values are unchanged.

## Limits

- The standalone legacy page `core/mobile.html` receives the new modules through the generator but no new screens.
- A calculator whose input contains lists (Box Fill, Pull Box, mixed Conduit Fill) can be saved and viewed, but its
  saved inputs cannot be edited in the job calculator form.
- The link between a chat and the calculation it saved is kept in memory; after a reload a changed result from that
  chat starts a new calculation instead of a new version.
- The archive preview shows how many saved calculations and versions a file holds; it does not list them individually.
- The conflict choice, the link and the typed name of a Chat save live in memory for one chat at a time; a reload
  drops them (an identical result is still recognised by the store, a changed one starts a new calculation).
- A Send whose job data differs from the preview costs one extra press by design (see section 2).
