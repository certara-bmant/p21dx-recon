# P21 Reconciliation: POC → MVP — what changed and why

## Where this picks up

The original proof of concept reconciled two files (a sample manifest and a lab/vendor export) entirely inside a browser tab, with no server and no stored data. A PK reconciliation group then ran a formal assessment of that POC against their real, SAS-based reconciliation process — the same assessment a data manager would have written for any vendor tool. It's a genuinely thorough piece of work: a step-by-step comparison of what the real 10-step process does against what the POC covered, tab by tab. (The original POC's own plain-language summary is preserved, unchanged, in `SUMMARY_POC.md` for reference.)

This update is the direct response to that assessment. Nothing about the core idea changed — match on the barcode/accession number first, not subject ID; check expected samples independently of that; handle messy cohort/vendor terminology without guessing — the assessment confirmed that idea holds up. What changed is everything the assessment flagged as missing or wrong.

## What changed

**A third data source, merged the same way the real process does it.** The real process doesn't join three files at once — it merges the manifest against the lab data first, then merges that result against EDC data using a second key (accession number + timepoint). The tool now works the same way: Source C (e.g. EDC) is an optional third upload, and when it's loaded, a second merge stage runs automatically against the result of the first one. Nothing about the original two-source flow changes if you don't use a third source.

**Keys are no longer limited to fixed roles.** The fallback key used to be hardcoded as exactly "Subject + Visit + Sample type." The assessment pointed out — correctly — that real studies sometimes need Subject + Visit + Timepoint instead, or Subject + Collection date + Collection time, or something else entirely. Both the fallback key and (where a single column genuinely isn't unique on its own, like EDC's accession-number-plus-timepoint) the primary key are now a free-form, editable list: add as many "Key 1, Key 2, ..." components as the study actually needs.

**A warning when the same column gets used twice.** If a column already picked for one role (a key, a field cross-check) gets picked again somewhere else, the tool now flags it with a note rather than silently allowing it with no signal at all.

**One report per sample, not four separate lists.** The original results screen split everything into separate tabs — matched, missing from one side, missing from the other, duplicates — which meant there was no single place to look at one sample and see everything about it. There's now one table, one row per sample, every source's columns side by side, with three new columns: a **Reconciliation status** (Yes / No / Not applicable), a **Query text** that spells out in plain language every issue found for that sample, and a **Merge flag** showing which key resolved it and at which stage. Running the expected-sample check (Step 5) now folds its findings into this same table instead of leaving them in a separate report.

**A real "not collected on purpose" signal.** Previously, a missing sample was just missing — there was no way to tell "this was never supposed to happen" from "this should be here and isn't." If EDC marks a sample as deliberately not done, and it's genuinely absent from the other sources too, that sample now reads as **Not applicable** instead of a flagged **No**. This only happens when that signal is explicitly turned on and confirmed — the tool never guesses this on its own.

**A report header.** Every export now states which files were used, when it was generated, and a free-text field for who ran it.

**A genuine bug fix.** Selecting "None" for the primary key used to leave the previous key silently in effect — the screen said "None" but the tool kept using whatever was selected before. That's fixed, and a test now specifically checks it.

**Checking expected samples against more than one source at once.** Step 5 used to check only one source at a time, with no option for EDC at all — confirming a sample against all three files meant running the check three separate times and cross-referencing the results by hand. Now you tick a box per loaded source and check as many at once as you like; a sample counts as found if it turns up in any of them.

**One plan row can now cover more than one cohort.** The sample plan's Cohort/Arm field accepts a list ("Cohort A, Cohort B") instead of needing a separate, identical row per cohort for a requirement that applies to several of them.

**A rough first pass at "not yet due."** Giving each visit a sequence number in the plan (optional) lets the tool tell "this subject genuinely hasn't reached this visit yet" apart from "this is a missing sample," showing the former as an informational note rather than a flagged problem. It's a visit-order-based approximation, not a true calendar-date check — see "What's still not covered" below for exactly where that falls short.

**A second report format, matching how Pinnacle 21 itself reports issues.** Step 4 now has a second export button alongside the CSV: "Export P21-Style Report (XLSX)." It's the same findings, reshaped into the same style of report P21's own data-conformance checks already produce — a glossary of issue types, a summary rolled up by issue type, a full line-by-line list, and a per-source breakdown, all in one spreadsheet with several tabs. Worth having since this reconciliation capability may eventually live inside P21 itself, and this way the two kinds of report already look and read the same way.

**A first step toward saving your settings.** Everything that configures a reconciliation — the matching keys, the field cross-checks, the sample plan, the aliases — can now be saved to a file and loaded back in later, instead of re-entering it every time. There's a button for it above the step list: "Export configuration" saves a file, "Import configuration" loads one (after you've loaded your Source A and B files, so it has something to check the saved column names against). It never saves subject data — only column names and settings, the same category of thing the sample plan already was. This is a first step, not the full picture: it's a file you manage yourself, not something the tool remembers automatically between visits — see "What's still not covered."

**That same saved configuration, as a spreadsheet you can actually edit.** The settings file above is JSON, which is fine for the tool but awkward to hand-edit. There's now a second export button, "Export configuration (XLSX)," that saves the identical settings as a multi-tab spreadsheet instead — one tab for the sample plan, one for the matching keys, one for field cross-checks, and so on — so updating the sample plan for a new study, say, means editing rows in Excel rather than JSON by hand. "Import configuration" takes either file format back in.

## What this means in practice

Click "Load Demo Data" and the demo now includes three files (manifest, lab, and a synthetic EDC extract) instead of two, with two new deliberately broken cases added to prove the new mechanics work: one sample that's genuinely never collected and is confirmed "not done" in EDC (showing up as Not applicable, not a false alarm), and one sample where EDC's own accession number has a typo — caught by the primary key failing and the fallback key correctly rescuing it, the same safety net that already existed for the manifest-vs-lab merge.

## What's still not covered

This round focused on the things the assessment flagged as structural gaps in how the tool matches and reports, not everything in it. Still missing, and worth being upfront about:

- **Saving your settings is now a file you manage, not something the tool remembers for you.** You can export and import a configuration (see above), but there's no in-browser list of saved configurations yet, no automatic saving, and no history of which file you used last time.
- **No history** of past reconciliations or which files were used when.
- **Harmonization is still limited to the expected-sample check.** A genuine vocabulary difference (one system calling a visit something different from another) only gets resolved there today, not everywhere a comparison happens.
- **"Not due yet" is now approximated, not fully solved.** You can optionally give each visit a sequence number in the plan (Screening, then WEEK 4, then WEEK 8, and so on), and a missing sample for a visit nobody's reached yet shows as an informational note instead of a flagged problem. But this only knows visit order, not actual calendar dates — so it genuinely can't tell "hasn't happened yet because the study's still running" apart from "the subject dropped out before getting there." A real fix needs each subject's own schedule compared against today's date, which is a bigger piece of work still ahead.
- **No handling of backup samples standing in for a missing primary sample** — a real part of how PK sample management plans work, not modeled yet.

None of these are signs the underlying approach doesn't work — they're the next things in line, roughly in the order above.

## Why it still doesn't need to "store" anything

That part hasn't changed. Everything still happens inside the browser tab — three files instead of two now, but still nothing uploaded to a server, saved to a database, or sent anywhere. Close the tab and it's gone, except for whatever configuration file you deliberately chose to download — and that file only ever holds column names and settings, never a row of subject data.
