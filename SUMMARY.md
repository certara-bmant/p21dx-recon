# P21 Reconciliation: POC → MVP — what changed and why

## Where this picks up

The original proof of concept reconciled two files (a sample manifest and a lab/vendor export) entirely inside a browser tab, with no server and no stored data. A PK reconciliation group then ran a formal assessment of that POC against their real, SAS-based reconciliation process — the same assessment a data manager would have written for any vendor tool. It's a genuinely thorough piece of work: a step-by-step comparison of what the real 10-step process does against what the POC covered, tab by tab.

This update is the direct response to that assessment. Nothing about the core idea changed — match on the barcode/accession number first, not subject ID; check expected samples independently of that; handle messy cohort/vendor terminology without guessing — the assessment confirmed that idea holds up. What changed is everything the assessment flagged as missing or wrong.

## What changed

**A third data source, merged the same way the real process does it.** The real process doesn't join three files at once — it merges the manifest against the lab data first, then merges that result against EDC data using a second key (accession number + timepoint). The tool now works the same way: Source C (e.g. EDC) is an optional third upload, and when it's loaded, a second merge stage runs automatically against the result of the first one. Nothing about the original two-source flow changes if you don't use a third source.

**Keys are no longer limited to fixed roles.** The fallback key used to be hardcoded as exactly "Subject + Visit + Sample type." The assessment pointed out — correctly — that real studies sometimes need Subject + Visit + Timepoint instead, or Subject + Collection date + Collection time, or something else entirely. Both the fallback key and (where a single column genuinely isn't unique on its own, like EDC's accession-number-plus-timepoint) the primary key are now a free-form, editable list: add as many "Key 1, Key 2, ..." components as the study actually needs.

**A warning when the same column gets used twice.** If a column already picked for one role (a key, a field cross-check) gets picked again somewhere else, the tool now flags it with a note rather than silently allowing it with no signal at all.

**One report per sample, not four separate lists.** The original results screen split everything into separate tabs — matched, missing from one side, missing from the other, duplicates — which meant there was no single place to look at one sample and see everything about it. There's now one table, one row per sample, every source's columns side by side, with three new columns: a **Reconciliation status** (Yes / No / Not applicable), a **Query text** that spells out in plain language every issue found for that sample, and a **Merge flag** showing which key resolved it and at which stage. Running the expected-sample check (Step 5) now folds its findings into this same table instead of leaving them in a separate report.

**A real "not collected on purpose" signal.** Previously, a missing sample was just missing — there was no way to tell "this was never supposed to happen" from "this should be here and isn't." If EDC marks a sample as deliberately not done, and it's genuinely absent from the other sources too, that sample now reads as **Not applicable** instead of a flagged **No**. This only happens when that signal is explicitly turned on and confirmed — the tool never guesses this on its own.

**A report header.** Every export now states which files were used, when it was generated, and a free-text field for who ran it.

**A genuine bug fix.** Selecting "None" for the primary key used to leave the previous key silently in effect — the screen said "None" but the tool kept using whatever was selected before. That's fixed, and a test now specifically checks it.

## What this means in practice

Click "Load Demo Data" and the demo now includes three files (manifest, lab, and a synthetic EDC extract) instead of two, with two new deliberately broken cases added to prove the new mechanics work: one sample that's genuinely never collected and is confirmed "not done" in EDC (showing up as Not applicable, not a false alarm), and one sample where EDC's own accession number has a typo — caught by the primary key failing and the fallback key correctly rescuing it, the same safety net that already existed for the manifest-vs-lab merge.

## What's still not covered

This round focused on the things the assessment flagged as structural gaps in how the tool matches and reports, not everything in it. Still missing, and worth being upfront about:

- **No saved configuration.** Every batch still means re-entering the keys, field mappings, and plan from scratch. This is next — and safe to build, since a configuration is just settings, not subject data.
- **No history** of past reconciliations or which files were used when.
- **Harmonization is still limited to the expected-sample check.** A genuine vocabulary difference (one system calling a visit something different from another) only gets resolved there today, not everywhere a comparison happens.
- **No awareness of whether a sample is simply not due yet.** The expected-sample check can't yet tell "hasn't happened yet" apart from "should have happened and didn't."
- **No handling of backup samples standing in for a missing primary sample** — a real part of how PK sample management plans work, not modeled yet.

None of these are signs the underlying approach doesn't work — they're the next things in line, roughly in the order above.

## Why it still doesn't need to "store" anything

That part hasn't changed. Everything still happens inside the browser tab — three files instead of two now, but still nothing uploaded to a server, saved to a database, or sent anywhere. Close the tab and it's gone. Configuration (keys, plan, aliases) is the one category of thing worth eventually saving between sessions, and even that hasn't been built yet — it's a deliberate choice to wait until the shape of the rest of the tool has settled, not an oversight.
