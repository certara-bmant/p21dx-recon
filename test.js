const assert = require("assert");
const fs = require("fs");
const path = require("path");
const P21Recon = require("./core.js");
const { buildDemoData } = require("./demo.js");

const { manifestHeaders, manifestRows, labHeaders, labRows, samplePlan } = buildDemoData();

console.log(`manifest rows: ${manifestRows.length}, lab rows: ${labRows.length}`);

// ---- 1. Key suggestion: accession columns must outrank subject columns ----
const suggestion = P21Recon.suggestKeys(manifestRows, manifestHeaders, labRows, labHeaders);
console.log("\nTop ranked pairs:");
suggestion.rankedPairs.forEach((p) =>
  console.log(`  ${p.colA} <-> ${p.colB}  score=${p.score.toFixed(3)} overlap=${p.overlap.toFixed(3)} variant=${p.normVariant} category=${p.category}`)
);

assert.strictEqual(suggestion.primary.colA, "AccessionNo");
assert.strictEqual(suggestion.primary.colB, "AccessionNumber");
assert.ok(suggestion.primary.score > 0.8, "primary key score should be high");

const subjectPair = suggestion.rankedPairs.find((p) => p.colA === "SiteSubjNo" && p.colB === "LabPatientID");
console.log("\nSubject-column pair (for comparison):", subjectPair || "not in top 10 — overlap too low to rank");
if (subjectPair) {
  assert.ok(subjectPair.score < suggestion.primary.score, "subject pair must score lower than accession pair");
  assert.ok(subjectPair.overlap < 0.5, "subject-ID overlap should be poor given inconsistent nomenclature");
}

console.log("\n[PASS] Accession-ID columns correctly identified as the primary key, ranked above subject-ID columns.");

// ---- 2. Reconciliation ----
const primaryKey = { colA: "AccessionNo", colB: "AccessionNumber", normVariant: suggestion.primary.normVariant };
const fallbackKey = {
  components: [
    { label: "Subject", colA: "SiteSubjNo", colB: "LabPatientID" },
    { label: "Visit", colA: "VisitLabel", colB: "VisitName" },
    { label: "Sample type", colA: "SpecimenType", colB: "Analyte" },
  ],
};
const demographicMappings = [
  { label: "Sex", colA: "SubjectSex", colB: "Sex", type: "exact" },
  { label: "DOB", colA: "SubjectDOB", colB: "DOB", type: "date", toleranceDays: 0 },
  { label: "Collection Time", colA: "CollectionTime", colB: "DrawTime", type: "time", toleranceDays: 15 },
];

const result = P21Recon.reconcile({ rowsA: manifestRows, rowsB: labRows, primaryKey, fallbackKey, demographicMappings });
console.log("\nReconciliation summary:", result.summary);

// subject 7's blank-accession manifest row can't be indexed -> lab row becomes an orphan
assert.ok(result.missingInA.length >= 1, "expected at least one unmatched lab record (subject 7 orphan)");
const orphan = result.missingInA.find((m) => m.row.LabPatientID === "007");
assert.ok(orphan, "subject 7's orphan lab record should appear in missingInA");

// subject 12's reused accession number must be flagged as a duplicate on both sides
const dupA = result.duplicates.find((d) => d.side === "A" && d.key.includes("PK012000"));
assert.ok(dupA, "reused accession number should be flagged as a duplicate in manifest data");

// demographic mismatches for subjects 5 (DOB) and 14 (Sex) must surface
const allMatched = result.matchedHigh.concat(result.matchedLow);
const dobMismatches = allMatched.filter((m) => m.rowA.SiteSubjNo === "07-005" && m.fieldResults.find((f) => f.label === "DOB" && f.status === "mismatch"));
const sexMismatches = allMatched.filter((m) => m.rowA.SiteSubjNo === "07-014" && m.fieldResults.find((f) => f.label === "Sex" && f.status === "mismatch"));
assert.ok(dobMismatches.length > 0, "subject 5 DOB mismatch should be detected");
assert.ok(sexMismatches.length > 0, "subject 14 Sex mismatch should be detected");

// subject 9's WEEK 4 PK Trough draw time is a deliberate ~2h15m timing error
// (CollectionTime 07:45 vs DrawTime 10:00 AM) — must be flagged at a 15-minute
// tolerance, while every other subject's benign ±0-2 minute clock-sync noise
// must NOT be flagged at that same tolerance.
const timeMismatches = allMatched.filter((m) => m.fieldResults.find((f) => f.label === "Collection Time" && f.status === "mismatch"));
assert.strictEqual(timeMismatches.length, 1, `expected exactly one Collection Time mismatch, got: ${JSON.stringify(timeMismatches.map((m) => m.rowA.SiteSubjNo))}`);
assert.strictEqual(timeMismatches[0].rowA.SiteSubjNo, "07-009", "the single Collection Time mismatch should be subject 9");
const subj9TimeField = timeMismatches[0].fieldResults.find((f) => f.label === "Collection Time");
assert.strictEqual(subj9TimeField.diffMinutes, 135, `expected subject 9's draw-time gap to be 135 minutes, got: ${JSON.stringify(subj9TimeField)}`);

console.log("[PASS] Duplicate accession, orphan record, demographic mismatches, and the subject 9 draw-time error all detected correctly.");

// ---- 2b. cross-format date comparison (regression guard) ----
// Same calendar date, three different textual formats — must all report zero
// difference. This is the exact bug class that caused "1967-08-17" vs
// "17-AUG-1967" to falsely mismatch by an hour before parseCalendarDate existed
// (Date.parse treats ISO dates as UTC but other formats as local time).
const sameDateFormats = [
  ["1967-08-17", "17-AUG-1967"],
  ["1967-08-17", "08-17-1967"],
  ["1967-08-17", "1967/08/17"],
  ["2026-02-11", "11-Feb-2026"],
];
sameDateFormats.forEach(([a, b]) => {
  const r = P21Recon.compareField(a, b, "date", 0);
  assert.strictEqual(r.status, "match", `"${a}" and "${b}" are the same calendar date and must match, got: ${JSON.stringify(r)}`);
  assert.strictEqual(r.diffDays, 0, `"${a}" vs "${b}" should have zero day difference, got: ${JSON.stringify(r)}`);
});
console.log("[PASS] Same calendar date compares equal across ISO / DD-MON-YYYY / MM-DD-YYYY / slash formats (no timezone artifacts).");

// ---- 2c. "contains" field type — site-prefixed subject number vs bare subject number ----
// Ben's exact scenario: a manifest subject number that embeds the site ("007-001")
// compared against an EDC/vendor export that only carries the bare subject part
// ("001"). Deliberately only offered as a field cross-check type, never as a
// reconciliation join key — see the containsMatch comment in core.js for why.
const containsCases = [
  [["007-001", "001"], "match", false],   // site-prefixed vs bare — matches, flagged non-exact
  [["001-007", "001"], "match", false],   // prefix variant (subject-first) also matches
  [["007-001", "007-001"], "match", true],// identical — matches, no "verify" note
  [["007-014", "001"], "mismatch", null], // different subject entirely — must NOT match
  [["9", "1"], "mismatch", null],         // both too short to compare reliably — must not match
];
containsCases.forEach(([[a, b], expectedStatus, expectExact]) => {
  const r = P21Recon.compareField(a, b, "contains");
  assert.strictEqual(r.status, expectedStatus, `"${a}" vs "${b}" (contains) expected ${expectedStatus}, got: ${JSON.stringify(r)}`);
  if (expectExact !== null) assert.strictEqual(r.exact, expectExact, `"${a}" vs "${b}" exact-flag mismatch, got: ${JSON.stringify(r)}`);
});
console.log("[PASS] 'contains' field type correctly matches site-prefixed vs bare subject numbers, and correctly rejects a genuinely different subject.");

// genuinely ambiguous day/month order must be flagged, not silently guessed
const ambiguousCase = P21Recon.compareField("2026-02-11", "11/02/2026", "date", 0);
assert.strictEqual(ambiguousCase.ambiguous, true, "day-first vs month-first ambiguity must be flagged");
console.log(`[PASS] Ambiguous numeric date order (11/02/2026) is flagged rather than silently assumed: ${JSON.stringify(ambiguousCase)}`);

// ---- 2d. "datetime" field type — date + time together, minute tolerance ----
// A 6-minute draw-time difference must mismatch at tolerance 0 but match once
// tolerance covers it; this is the exact gap Ben raised (the "date" type collapses
// same-day timestamps to a match because it discards time entirely).
const sixMinApart = P21Recon.compareField("2026-02-11T14:36:00", "2026-02-11T14:30:00", "datetime", 0);
assert.strictEqual(sixMinApart.status, "mismatch", `6-minute apart datetimes must mismatch at zero tolerance, got: ${JSON.stringify(sixMinApart)}`);
assert.strictEqual(sixMinApart.diffMinutes, 6, `expected diffMinutes 6, got: ${JSON.stringify(sixMinApart)}`);
const sixMinTolerant = P21Recon.compareField("2026-02-11T14:36:00", "2026-02-11T14:30:00", "datetime", 10);
assert.strictEqual(sixMinTolerant.status, "match", `6-minute apart datetimes must match within a 10-minute tolerance, got: ${JSON.stringify(sixMinTolerant)}`);

// cross-format datetimes, same instant, must still match (reuses parseCalendarDate's
// format coverage for the date portion)
const sameInstantFormats = P21Recon.compareField("2026-02-11T14:30:00", "11-Feb-2026 14:30", "datetime", 0);
assert.strictEqual(sameInstantFormats.status, "match", `same instant across ISO/named-month formats must match, got: ${JSON.stringify(sameInstantFormats)}`);
assert.strictEqual(sameInstantFormats.diffMinutes, 0);

// ambiguous numeric date must still be flagged even with a time attached — this
// was the actual gap: before datetime support existed, a trailing time pushed
// ambiguous numeric dates through the native Date.parse fallback, silently
// dropping the ambiguous flag.
const ambiguousDatetime = P21Recon.compareField("03/04/2026 14:30", "03/04/2026 14:30", "datetime", 0);
assert.strictEqual(ambiguousDatetime.ambiguous, true, `ambiguous numeric date must still be flagged when a time is attached, got: ${JSON.stringify(ambiguousDatetime)}`);

// a bare date value (no time) is treated as midnight, so it can still be compared
// against a true datetime field
const dateOnlyVsMidnight = P21Recon.compareField("2026-02-11", "2026-02-11T00:00:00", "datetime", 0);
assert.strictEqual(dateOnlyVsMidnight.status, "match", `bare date must be treated as midnight for datetime comparison, got: ${JSON.stringify(dateOnlyVsMidnight)}`);
const dateOnlyVsMorning = P21Recon.compareField("2026-02-11", "2026-02-11T08:00:00", "datetime", 0);
assert.strictEqual(dateOnlyVsMorning.status, "mismatch", `bare date (midnight) vs 08:00 must mismatch at zero tolerance, got: ${JSON.stringify(dateOnlyVsMorning)}`);
console.log("[PASS] 'datetime' field type compares date+time with minute tolerance, preserves cross-format date matching, and still flags ambiguous numeric dates.");

// ---- 2e. "time" field type — time-of-day only, no date component ----
// For a field like "actual draw time" kept separate from the collection date.
const timeCases = [
  [["2:30 PM", "14:30"], "match", 0],      // 12hr vs 24hr equivalence
  [["12:00 AM", "00:00"], "match", 0],     // midnight edge case
  [["12:00 PM", "12:00"], "match", 0],     // noon edge case
  [["09:05", "09:12"], "mismatch", 7],     // 7 min apart, default tolerance 0
];
timeCases.forEach(([[a, b], expectedStatus, expectedDiff]) => {
  const r = P21Recon.compareField(a, b, "time", 0);
  assert.strictEqual(r.status, expectedStatus, `"${a}" vs "${b}" (time) expected ${expectedStatus}, got: ${JSON.stringify(r)}`);
  assert.strictEqual(r.diffMinutes, expectedDiff, `"${a}" vs "${b}" (time) expected diffMinutes ${expectedDiff}, got: ${JSON.stringify(r)}`);
});
const timeWithTolerance = P21Recon.compareField("09:05", "09:12", "time", 10);
assert.strictEqual(timeWithTolerance.status, "match", `7-minute apart times must match within a 10-minute tolerance, got: ${JSON.stringify(timeWithTolerance)}`);
console.log("[PASS] 'time' field type correctly compares time-of-day values (12hr/24hr equivalence, minute tolerance), independent of any date.");

// fallback key should rescue ~nothing, proving subject/visit nomenclature alone is unusable here
console.log(`Fallback-matched (low confidence) count: ${result.matchedLow.length} (expected 0 — subject ID formats never coincide)`);
assert.strictEqual(result.matchedLow.length, 0);
console.log("[PASS] Fallback subject/visit key correctly fails to rescue any records — confirms accession-ID matching is required, not optional.");

// ---- 3. Expected-sample reconciliation (cohort-scoped, timepoint-qualified) ----
const expCols = { subjectCol: "SiteSubjNo", cohortCol: "Cohort", visitCol: "VisitLabel", periodCol: "", timepointCol: "Timepoint", sampleTypeCol: "SpecimenType" };
const expected = P21Recon.expectedSampleCheck([{ label: "Manifest", rows: manifestRows, cols: expCols }], samplePlan);
console.log(`\nExpected-sample check across ${expected.subjectCount} subjects, ${expected.findings.length} findings.`);

const subj3Missing = expected.findings.find((f) => f.subject === "07-003" && f.visit === "WEEK 8" && f.sampleType === "PK Trough" && f.severity === "ERROR");
assert.ok(subj3Missing, "subject 3 should be flagged as missing WEEK 8 / PK Trough");

const subj15Missing = expected.findings.filter((f) => f.subject === "07-015" && f.visit === "WEEK 8");
assert.strictEqual(subj15Missing.length, 2, "subject 15 (dropout) should show 2 missing WEEK 8 findings (trough + peak, Cohort A)");

// subject 7's blank-accession row still counts as *present* for expected-sample purposes —
// this check only cares whether the manifest row exists, independent of key resolution.
const subj7Wk4Peak = expected.findings.find((f) => f.subject === "07-007" && f.visit === "WEEK 4" && f.sampleType === "PK Peak");
assert.strictEqual(subj7Wk4Peak, undefined, "subject 7's WEEK 4/PK Peak sample should NOT be flagged missing (manifest row exists despite blank accession)");

console.log("[PASS] Expected-sample reconciliation correctly flags real gaps (subjects 3 & 15) and is unaffected by the accession-matching problem (subject 7).");

// ---- 3b. cohort-scoped plan rows ----
// Cohort B (subjects 16-20) never draws a PK Peak sample — the plan rows requiring
// PK Peak are scoped to Cohort A only, so Cohort B subjects must show zero PK Peak
// findings of *any* kind (neither "missing" nor "unexpected").
const cohortBPeakFindings = expected.findings.filter((f) => /^07-01[6-9]|^07-020/.test(f.subject) && f.sampleType === "PK Peak");
assert.strictEqual(cohortBPeakFindings.length, 0, `Cohort B subjects must have no PK Peak findings at all, got: ${JSON.stringify(cohortBPeakFindings)}`);
console.log("[PASS] Cohort-scoped plan rows correctly exclude Cohort B from PK Peak requirements (no false positives).");

// A clean Cohort A subject (07-001) should have zero findings — proving the
// timepoint-qualified WEEK 4 plan rows (trough @ PRE-DOSE, peak @ 2H POST) match
// correctly against the manifest's own timepoint values rather than false-flagging.
const subj001Findings = expected.findings.filter((f) => f.subject === "07-001");
assert.strictEqual(subj001Findings.length, 0, `Clean Cohort A subject 07-001 should have zero expected-sample findings, got: ${JSON.stringify(subj001Findings)}`);
console.log("[PASS] Timepoint-qualified plan rows (PRE-DOSE / 2H POST) match cleanly against a subject with no exceptions.");

// ---- 3c. value aliases resolve cross-vendor formatting differences (not real vocabulary gaps) ----
// If the *data* used different casing/punctuation for the same timepoint ("Pre Dose"
// instead of "PRE-DOSE"), it should still match the plan without needing an alias,
// because comparison is alphanumeric-normalized. Simulate that by cloning subject 1's
// WEEK 4 trough row with a cosmetically different timepoint spelling.
const cosmeticRows = manifestRows.map((r) => r.SiteSubjNo === "07-001" && r.VisitLabel === "WEEK 4" && r.SpecimenType === "PK Trough"
  ? { ...r, Timepoint: "Pre Dose" } : r);
const cosmeticCheck = P21Recon.expectedSampleCheck([{ label: "Manifest", rows: cosmeticRows, cols: expCols }], samplePlan);
const cosmeticSubj001 = cosmeticCheck.findings.filter((f) => f.subject === "07-001");
assert.strictEqual(cosmeticSubj001.length, 0, "cosmetic timepoint spelling ('Pre Dose' vs 'PRE-DOSE') must still match without an alias");
console.log("[PASS] Cosmetic formatting differences in qualifier values (case/punctuation) resolve without an alias.");

// A *genuine* vocabulary difference ("0H" instead of any variant of "pre-dose") does
// NOT resolve on its own — and an explicit alias fixes it. This is the deliberate
// limitation: the tool flags real terminology gaps rather than guessing at them.
const vocabRows = manifestRows.map((r) => r.SiteSubjNo === "07-001" && r.VisitLabel === "WEEK 4" && r.SpecimenType === "PK Trough"
  ? { ...r, Timepoint: "0H" } : r);
const vocabCheckNoAlias = P21Recon.expectedSampleCheck([{ label: "Manifest", rows: vocabRows, cols: expCols }], samplePlan);
const vocabFindingNoAlias = vocabCheckNoAlias.findings.filter((f) => f.subject === "07-001");
assert.ok(vocabFindingNoAlias.length > 0, "a genuine vocabulary difference ('0H' vs 'PRE-DOSE') must NOT silently resolve");

const aliases = [{ dimension: "timepoint", raw: "0H", canonical: "PRE-DOSE" }];
const vocabCheckWithAlias = P21Recon.expectedSampleCheck([{ label: "Manifest", rows: vocabRows, cols: expCols }], samplePlan, aliases);
const vocabFindingWithAlias = vocabCheckWithAlias.findings.filter((f) => f.subject === "07-001");
assert.strictEqual(vocabFindingWithAlias.length, 0, "an explicit value alias should resolve the genuine vocabulary difference");
console.log("[PASS] Genuine cross-vendor vocabulary differences are flagged, not guessed — and resolve once an explicit alias is supplied.");

// ==================== MVP additions (3rd source, generalized keys, status/query) ====================

// ---- 4. A blank ("None"/"None") primary key must not crash, and must not collapse
// every row into one bucket — it should simply skip the primary tier and let the
// fallback key do all the work. This was a real bug in the POC UI: selecting "None"
// left the previous primary key silently in effect rather than actually disabling it.
const noPrimaryResult = P21Recon.reconcile({
  rowsA: manifestRows, rowsB: labRows,
  primaryKey: { colA: "", colB: "" },
  fallbackKey: { components: [{ label: "Subject", colA: "SiteSubjNo", colB: "LabPatientID" }] },
  demographicMappings: [],
});
assert.strictEqual(noPrimaryResult.summary.matchedHigh, 0, "a blank primary key must match nothing on the primary tier");
assert.ok(noPrimaryResult.summary.matchedLow + noPrimaryResult.summary.missingInA + noPrimaryResult.summary.missingInB > 0, "a blank primary key must still fall through to the fallback tier / unmatched lists, not crash or vanish");
console.log("[PASS] A blank ('None') primary key no longer crashes and no longer silently keeps a stale key — it cleanly falls through to the fallback key.");

// ---- 5. keyHealthCheck: blank/duplicate pre-check, before a key is even committed to ----
const health = P21Recon.keyHealthCheck(manifestRows, "AccessionNo");
assert.strictEqual(health.blankCount, 1, `expected exactly 1 blank AccessionNo (subject 7's gap), got: ${JSON.stringify(health)}`);
assert.ok(health.duplicateCount >= 1, `expected at least 1 duplicate AccessionNo (subject 12's reused barcode), got: ${JSON.stringify(health)}`);
const healthClean = P21Recon.keyHealthCheck(manifestRows, "SubjectDOB");
assert.strictEqual(P21Recon.keyHealthCheck(manifestRows, "").blankCount, 0, "keyHealthCheck on no column should report zero rather than throw");
console.log("[PASS] keyHealthCheck correctly pre-flags blank and duplicate key values before the user commits to a key.");

// ---- 6. composite (multi-column) keys — needed for a key like EDC's "accession
// number + timepoint", which has no single column that's unique on its own ----
const compositeResult = P21Recon.reconcile({
  rowsA: [{ Acc: "A1", Tpt: "PRE" }, { Acc: "A2", Tpt: "POST" }],
  rowsB: [{ Acc2: "A1", Tpt2: "PRE" }, { Acc2: "A2", Tpt2: "PRE" }], // 2nd row's timepoint deliberately wrong
  primaryKey: { components: [{ label: "Accession", colA: "Acc", colB: "Acc2" }, { label: "Timepoint", colA: "Tpt", colB: "Tpt2" }] },
  fallbackKey: { components: [] },
  demographicMappings: [],
});
assert.strictEqual(compositeResult.summary.matchedHigh, 1, "composite primary key should match only the row where both components agree");
assert.strictEqual(compositeResult.matchedHigh[0].keyLabel, "Accession + Timepoint", "composite key's keyLabel should name both components");
console.log("[PASS] Composite (multi-column) primary keys work, with a correctly labeled Merge flag.");

// ---- 7. Three-source chained merge (Sample Manifest x Lab/Vendor Data, then x EDC) ----
// This is the core of the MVP upgrade: Merge 1 runs exactly as before, then Merge 2
// re-runs the same engine against a flattened view of Merge 1's output.
const demoAll = buildDemoData();
const stage1 = P21Recon.reconcile({
  rowsA: demoAll.manifestRows, rowsB: demoAll.labRows,
  primaryKey: { colA: "AccessionNo", colB: "AccessionNumber", normVariant: "alnum-upper" },
  fallbackKey: { components: [
    { label: "Subject", colA: "SiteSubjNo", colB: "LabPatientID" },
    { label: "Visit", colA: "VisitLabel", colB: "VisitName" },
  ]},
  demographicMappings: [],
});
const flattened = P21Recon.flattenStageResult(stage1, "Merge 1");
assert.strictEqual(flattened.length, stage1.summary.matchedHigh + stage1.summary.matchedLow + stage1.summary.missingInB + stage1.summary.missingInA, "flattened row count must equal every Stage 1 record (matched + unmatched on both sides)");

const stage2 = P21Recon.reconcile({
  rowsA: flattened, rowsB: demoAll.edcRows,
  primaryKey: { components: [
    { label: "Accession", colA: "AccessionNo", colB: "PKAccessionNo", normVariant: "alnum-upper" },
    { label: "Timepoint", colA: "Timepoint", colB: "Timepoint" },
  ]},
  fallbackKey: { components: [
    { label: "Subject", colA: "SiteSubjNo", colB: "EDCSubjNo" },
    { label: "Visit", colA: "VisitLabel", colB: "EDCVisit" },
  ]},
  demographicMappings: [],
});

// Subject 4's deliberately wrong EDC accession number must miss the Stage 2 primary
// key and get rescued by the Stage 2 fallback key instead — proving the same
// tiered primary-then-fallback design that already works for Stage 1 also works
// for the EDC merge.
const subj4Rescue = stage2.matchedLow.find((m) => m.rowA.SiteSubjNo === "07-004");
assert.ok(subj4Rescue, "subject 4's mismatched EDC accession number should be rescued by Stage 2's fallback key");
assert.strictEqual(subj4Rescue.keyLabel, "Subject + Visit");

// Subject 3's confirmed-not-done EDC record (WEEK 8 / PK Trough, genuinely never
// collected by any source) has no Stage 1 counterpart at all, so it surfaces as a
// Stage 2 "missingInA" (EDC-only) record — exactly the case the "not done" flag
// exists to catch.
const subj3NotDoneRecord = stage2.missingInA.find((e) => e.row.EDCSubjNo === "07-003" && e.row.SampleNotDone === "Y");
assert.ok(subj3NotDoneRecord, "subject 3's EDC 'not done' record must appear as an EDC-only (missingInA) Stage 2 record");
console.log("[PASS] Three-source chained merge: Stage 2 re-runs the same engine against Stage 1's flattened output, with its own primary/fallback tiering.");

// ---- 8. computeStatusAndQuery: Yes / No / Not applicable, query text, merge flag ----
const cleanStatus = P21Recon.computeStatusAndQuery({
  present: [{ label: "Manifest", present: true }, { label: "Lab", present: true }],
  fieldResults: [{ label: "Sex", status: "match" }],
  mergeFlags: [{ stage: "Merge 1", method: "primary key", keyLabel: "AccessionNo / AccessionNumber" }],
});
assert.strictEqual(cleanStatus.status, "Yes", "a fully present, fully matching record must be status Yes");
assert.strictEqual(cleanStatus.queryText, "", "a clean record must have empty query text");

const missingStatus = P21Recon.computeStatusAndQuery({
  present: [{ label: "Manifest", present: true }, { label: "Lab", present: false }],
  fieldResults: [],
  mergeFlags: [],
});
assert.strictEqual(missingStatus.status, "No");
assert.strictEqual(missingStatus.queryText, "Missing in Lab");

// "Not applicable" is only ever reached when the caller explicitly confirms it (e.g.
// EDC's "not done" flag) — never guessed from absence alone.
const unconfirmedAbsence = P21Recon.computeStatusAndQuery({
  present: [{ label: "Manifest", present: false }, { label: "Lab", present: false }],
  fieldResults: [], mergeFlags: [], notApplicable: false,
});
assert.strictEqual(unconfirmedAbsence.status, "No", "absence alone must stay 'No', not be silently upgraded to 'Not applicable'");
const confirmedNotDone = P21Recon.computeStatusAndQuery({
  present: [{ label: "Manifest", present: false }, { label: "Lab", present: false }],
  fieldResults: [], mergeFlags: [], notApplicable: true,
});
assert.strictEqual(confirmedNotDone.status, "Not applicable");
console.log("[PASS] computeStatusAndQuery: Yes/No reflect presence + field mismatches; 'Not applicable' requires an explicit confirmed signal, never a guess.");

// ---- 9. expectedSampleCheck: checking multiple sources at once (union, not intersection) ----
// Replaces running the check three times and cross-referencing by hand: a sample counts
// as found if it's present in ANY of the checked sources. Subject S1 is "known" to source A
// via an unrelated Screening record, but their actual W1/PK sample only shows up in source
// B's data (e.g. EDC) — checking A alone must miss it; checking A+B together must find it.
const multiSourcePlan = [{ cohort: "", visit: "W1", period: "", timepoint: "", sampleType: "PK", required: "Y" }];
const srcA_subjOnly = { label: "Manifest", rows: [{ Subj: "S1", Visit: "Screening", Type: "Demo" }], cols: { subjectCol: "Subj", visitCol: "Visit", sampleTypeCol: "Type", cohortCol: "", periodCol: "", timepointCol: "" } };
const srcB_sample = { label: "EDC", rows: [{ Subj: "S1", Visit: "W1", Type: "PK" }], cols: { subjectCol: "Subj", visitCol: "Visit", sampleTypeCol: "Type", cohortCol: "", periodCol: "", timepointCol: "" } };
const singleSourceCheck = P21Recon.expectedSampleCheck([srcA_subjOnly], multiSourcePlan);
assert.ok(singleSourceCheck.findings.some((f) => f.subject === "S1" && f.issue === "Expected sample not found"), "checking only source A (whose only S1 record is unrelated to the plan) should flag W1/PK as missing");
const multiSourceCheck = P21Recon.expectedSampleCheck([srcA_subjOnly, srcB_sample], multiSourcePlan);
assert.strictEqual(multiSourceCheck.findings.filter((f) => f.issue === "Expected sample not found").length, 0, "checking both sources together should find S1's W1/PK sample (it's in source B) and stop flagging it missing");
console.log("[PASS] Checking multiple sources in one run finds a sample present in ANY of them, instead of requiring N separate runs cross-referenced by hand.");

// ---- 10. expectedSampleCheck: a dimension nobody maps must not silently fail every subject ----
// The bug Ben caught: if "Period" is turned off (no checked source maps a period column)
// but the plan still has period-specific rows (e.g. imported from a file that had a period
// column before Period was switched off), those rows must be treated as wildcards rather
// than compared against an unconditionally-blank actual value — otherwise every subject
// would be falsely flagged "missing" for a dimension nobody is even checking.
const periodOffSource = { label: "Manifest", rows: [{ Subj: "S1", Visit: "W1", Type: "PK" }], cols: { subjectCol: "Subj", visitCol: "Visit", sampleTypeCol: "Type", cohortCol: "", periodCol: "", timepointCol: "" } };
const periodSpecificPlan = [{ cohort: "", visit: "W1", period: "Period 1", timepoint: "", sampleType: "PK", required: "Y" }];
const periodOffCheck = P21Recon.expectedSampleCheck([periodOffSource], periodSpecificPlan);
assert.strictEqual(periodOffCheck.findings.length, 0, "a period-specific plan row must not falsely fail when no checked source maps a period column at all");
// But if a source DOES map period, and the actual value genuinely doesn't match the plan,
// it must still be correctly flagged — the fix is "dimension inactive", not "always lenient".
const periodOnSource = { label: "Manifest", rows: [{ Subj: "S1", Visit: "W1", Type: "PK", Per: "Period 2" }], cols: { subjectCol: "Subj", visitCol: "Visit", sampleTypeCol: "Type", periodCol: "Per", cohortCol: "", timepointCol: "" } };
const periodOnCheck = P21Recon.expectedSampleCheck([periodOnSource], periodSpecificPlan);
assert.ok(periodOnCheck.findings.some((f) => f.subject === "S1"), "a genuine period mismatch must still be flagged once a source actually maps that dimension");
console.log("[PASS] Turning a dimension off (no source maps it) treats it as a wildcard instead of falsely failing every subject; a real mismatch once mapped is still caught.");

// ---- 11. expectedSampleCheck: subject identity matches across sources despite formatting ----
// Different sources often format the same subject ID differently (e.g. "S1" vs "s-1").
// Subject matching across sources uses the same alphanumeric-normalized comparison as
// everything else in this tool, so these must be recognized as the same subject rather
// than silently treated as two distinct ones (which would wrongly double-count or miss).
const fmtSourceA = { label: "Manifest", rows: [{ Subj: "S-1", Visit: "W1", Type: "PK" }], cols: { subjectCol: "Subj", visitCol: "Visit", sampleTypeCol: "Type", cohortCol: "", periodCol: "", timepointCol: "" } };
const fmtSourceB = { label: "EDC", rows: [{ Subj: "s1", Visit: "W2", Type: "PK2" }], cols: { subjectCol: "Subj", visitCol: "Visit", sampleTypeCol: "Type", cohortCol: "", periodCol: "", timepointCol: "" } };
const fmtPlan = [
  { cohort: "", visit: "W1", period: "", timepoint: "", sampleType: "PK", required: "Y" },
  { cohort: "", visit: "W2", period: "", timepoint: "", sampleType: "PK2", required: "Y" },
];
const fmtCheck = P21Recon.expectedSampleCheck([fmtSourceA, fmtSourceB], fmtPlan);
assert.strictEqual(fmtCheck.subjectCount, 1, "'S-1' and 's1' should be recognized as the same subject across sources (cosmetic formatting only)");
assert.strictEqual(fmtCheck.findings.length, 0, "the same subject's records from both sources together should satisfy both plan rows");
console.log("[PASS] Subject identity across checked sources tolerates cosmetic formatting differences, same as every other comparison in this tool.");

// ---- 12. expectedSampleCheck: Cohort/Arm accepts a comma-separated list ----
// One plan row covering "Cohort A, Cohort B" should apply to subjects in either cohort,
// instead of needing a duplicate row per cohort — and must still correctly EXCLUDE a
// cohort that isn't named in the list.
const cohortListSource = {
  label: "Manifest",
  rows: [
    { Subj: "S1", Cohort: "Cohort A", Visit: "W1", Type: "PK" },
    { Subj: "S2", Cohort: "Cohort B", Visit: "W1", Type: "PK" },
    { Subj: "S3", Cohort: "Cohort C", Visit: "W1", Type: "PK" },
  ],
  cols: { subjectCol: "Subj", cohortCol: "Cohort", visitCol: "Visit", sampleTypeCol: "Type", periodCol: "", timepointCol: "" },
};
const cohortListPlan = [{ cohort: "Cohort A, Cohort B", visit: "W1", period: "", timepoint: "", sampleType: "PK", required: "Y" }];
const cohortListCheck = P21Recon.expectedSampleCheck([cohortListSource], cohortListPlan);
assert.strictEqual(cohortListCheck.findings.filter((f) => f.issue === "Expected sample not found").length, 0, "Cohort A and Cohort B subjects both have the W1/PK sample required of them, satisfied — a listed-cohort row must apply to both without a duplicate row");
const cohortListPlanSingle = [{ cohort: "Cohort A, Cohort B", visit: "W2", period: "", timepoint: "", sampleType: "PK2", required: "Y" }];
const cohortListExclude = P21Recon.expectedSampleCheck([cohortListSource], cohortListPlanSingle);
const cohortListSubjectsFlagged = new Set(cohortListExclude.findings.filter((f) => f.issue === "Expected sample not found").map((f) => f.subject));
assert.ok(cohortListSubjectsFlagged.has("S1") && cohortListSubjectsFlagged.has("S2"), "Cohort A and Cohort B subjects should both be flagged missing W2/PK2");
assert.ok(!cohortListSubjectsFlagged.has("S3"), "Cohort C subject must NOT be flagged — it isn't named in the 'Cohort A, Cohort B' list");
console.log("[PASS] A comma-separated Cohort/Arm list on one plan row applies to every cohort named, correctly excluding cohorts not listed.");

// ---- 13. expectedSampleCheck: ordinal "not yet due" via the optional plan Order column ----
// Subject hasn't reached WEEK 8 yet (their only record is at WEEK 4) — a WEEK 8 requirement
// should show as "Not yet due" (informational), not a real "Expected sample not found" gap.
const orderPlan = [
  { cohort: "", visit: "WEEK 4", period: "", timepoint: "", sampleType: "PK", required: "Y", order: "1" },
  { cohort: "", visit: "WEEK 8", period: "", timepoint: "", sampleType: "PK", required: "Y", order: "2" },
];
const orderSourceMidStudy = { label: "Manifest", rows: [{ Subj: "S1", Visit: "WEEK 4", Type: "PK" }], cols: { subjectCol: "Subj", visitCol: "Visit", sampleTypeCol: "Type", cohortCol: "", periodCol: "", timepointCol: "" } };
const orderCheckMidStudy = P21Recon.expectedSampleCheck([orderSourceMidStudy], orderPlan);
const wk8Finding = orderCheckMidStudy.findings.find((f) => f.subject === "S1" && f.visit === "WEEK 8");
assert.ok(wk8Finding, "WEEK 8 should still produce a finding (it's missing)");
assert.strictEqual(wk8Finding.issue, "Not yet due", "a subject who hasn't reached WEEK 8 yet (only WEEK 4 on record) should show WEEK 8 as 'Not yet due', not a real gap");
assert.strictEqual(wk8Finding.severity, "INFO");
const wk4Finding = orderCheckMidStudy.findings.find((f) => f.subject === "S1" && f.visit === "WEEK 4");
assert.strictEqual(wk4Finding, undefined, "WEEK 4 itself is present and must not be flagged");

// Once the subject HAS reached (or passed) WEEK 8 — i.e. some record exists at that order
// or later — a genuinely missing WEEK 8 sample must go back to being a real ERROR, not INFO.
const orderSourceReachedWk8 = { label: "Manifest", rows: [{ Subj: "S1", Visit: "WEEK 8", Type: "Other" }], cols: { subjectCol: "Subj", visitCol: "Visit", sampleTypeCol: "Type", cohortCol: "", periodCol: "", timepointCol: "" } };
const orderCheckReached = P21Recon.expectedSampleCheck([orderSourceReachedWk8], orderPlan);
const wk8FindingReached = orderCheckReached.findings.find((f) => f.subject === "S1" && f.visit === "WEEK 8" && f.sampleType === "PK");
assert.ok(wk8FindingReached, "WEEK 8's required PK sample is still missing and must still be flagged once the subject has reached WEEK 8");
assert.strictEqual(wk8FindingReached.issue, "Expected sample not found", "once the subject has reached (or passed) this visit order, a genuine gap must be a real finding, not 'Not yet due'");
console.log("[PASS] An optional plan Order column reclassifies a missing sample as 'Not yet due' only while the subject hasn't reached that visit order yet; a real gap at or past that order still flags normally.");

// A plan with no Order values at all (the default, and every existing plan in this test
// file before this section) must behave exactly as before — this feature is opt-in.
const noOrderPlan = [{ cohort: "", visit: "WEEK 8", period: "", timepoint: "", sampleType: "PK", required: "Y" }];
const noOrderSource = { label: "Manifest", rows: [{ Subj: "S1", Visit: "WEEK 4", Type: "PK" }], cols: { subjectCol: "Subj", visitCol: "Visit", sampleTypeCol: "Type", cohortCol: "", periodCol: "", timepointCol: "" } };
const noOrderCheck = P21Recon.expectedSampleCheck([noOrderSource], noOrderPlan);
assert.strictEqual(noOrderCheck.findings[0].issue, "Expected sample not found", "a plan with no Order values set must keep today's exact behavior (no 'Not yet due' reclassification)");
console.log("[PASS] Leaving the Order column blank (the default) preserves the original missing/found behavior exactly — this feature is fully opt-in.");

// ---- 14. computeStatusAndQuery: an informational note alone must not flip status to "No" ----
const infoOnlyStatus = P21Recon.computeStatusAndQuery({
  present: [{ label: "Manifest", present: true }, { label: "Lab", present: true }],
  fieldResults: [], infoNotes: ["Not yet due: WEEK 8 PK Trough"], mergeFlags: [],
});
assert.strictEqual(infoOnlyStatus.status, "Yes", "an informational note alone (e.g. 'Not yet due') must not turn a fully-present, fully-matching record into 'No'");
assert.ok(infoOnlyStatus.queryText.includes("Not yet due"), "the informational note should still appear in the query text for visibility");
const infoPlusRealGap = P21Recon.computeStatusAndQuery({
  present: [{ label: "Manifest", present: true }, { label: "Lab", present: false }],
  fieldResults: [], infoNotes: ["Not yet due: WEEK 8 PK Trough"], mergeFlags: [],
});
assert.strictEqual(infoPlusRealGap.status, "No", "a genuine blocking issue alongside an informational note must still result in 'No'");
console.log("[PASS] computeStatusAndQuery: an informational note (e.g. 'Not yet due') is shown but never on its own turns a clean record into 'No'.");

// ==================== Configuration export/import (config.schema.json) ====================

// ---- 15. config.example.json: a minimal structural check against the documented shape ----
// Not a full JSON-Schema validator (this project stays framework-free) — just enough to
// catch the file and the schema drifting apart: every top-level section the schema
// requires is present and is the right basic shape.
const exampleConfigRaw = fs.readFileSync(path.join(__dirname, "config.example.json"), "utf8");
const exampleConfig = JSON.parse(exampleConfigRaw);
assert.strictEqual(typeof exampleConfig.schemaVersion, "number", "schemaVersion must be present and numeric");
assert.ok(exampleConfig.merge1 && exampleConfig.merge1.primaryKey && exampleConfig.merge1.fallbackKey, "merge1 must have both a primaryKey and a fallbackKey");
assert.ok(Array.isArray(exampleConfig.merge1.fallbackKey.components), "merge1.fallbackKey.components must be an array");
assert.ok(Array.isArray(exampleConfig.fieldMappings), "fieldMappings must be an array");
assert.ok(exampleConfig.expectedSample && exampleConfig.expectedSample.sources && Array.isArray(exampleConfig.expectedSample.samplePlan), "expectedSample must have sources and a samplePlan array");
exampleConfig.expectedSample.samplePlan.forEach((p, i) => {
  assert.ok(p.visit && p.sampleType, `samplePlan row ${i} must have at least visit and sampleType`);
});
console.log("[PASS] config.example.json matches the documented top-level shape (config.schema.json).");

// ---- 16. config.example.json, fed straight into the real engine, reproduces the exact
// same results as the hand-written configuration used earlier in this file. This is the
// test that actually matters: it proves the exported/imported JSON isn't just
// well-shaped, it's a faithful, working configuration end to end — not just documentation.
const cfgStage1 = P21Recon.reconcile({
  rowsA: manifestRows, rowsB: labRows,
  primaryKey: exampleConfig.merge1.primaryKey,
  fallbackKey: exampleConfig.merge1.fallbackKey,
  demographicMappings: exampleConfig.fieldMappings.filter((f) => f.include),
});
assert.deepStrictEqual(cfgStage1.summary, result.summary, "config.example.json's merge1 must reproduce the exact same Stage 1 summary as the hand-written test configuration above");

const cfgFlattened = P21Recon.flattenStageResult(cfgStage1, "Merge 1");
const cfgStage2 = P21Recon.reconcile({
  rowsA: cfgFlattened, rowsB: demoAll.edcRows,
  primaryKey: exampleConfig.merge2.primaryKey,
  fallbackKey: exampleConfig.merge2.fallbackKey,
  demographicMappings: exampleConfig.fieldMappings2.filter((f) => f.include),
});
const cfgSubj4Rescue = cfgStage2.matchedLow.find((m) => m.rowA.SiteSubjNo === "07-004");
assert.ok(cfgSubj4Rescue, "config.example.json's merge2 must still rescue subject 4's mismatched EDC accession via the fallback key");
assert.strictEqual(cfgSubj4Rescue.keyLabel, "Subject + Visit");

const cfgExpSources = Object.entries(exampleConfig.expectedSample.sources)
  .filter(([, cfg]) => cfg.enabled)
  .map(([key, cfg]) => ({
    label: key === "A" ? "Manifest" : key === "B" ? "Lab" : "EDC",
    rows: key === "A" ? manifestRows : key === "B" ? labRows : demoAll.edcRows,
    cols: { subjectCol: cfg.subjectCol, visitCol: cfg.visitCol, sampleTypeCol: cfg.sampleTypeCol, cohortCol: cfg.cohortCol, periodCol: cfg.periodCol, timepointCol: cfg.timepointCol },
  }));
const cfgExpected = P21Recon.expectedSampleCheck(cfgExpSources, exampleConfig.expectedSample.samplePlan, exampleConfig.expectedSample.valueAliases);
assert.strictEqual(cfgExpected.subjectCount, expected.subjectCount, "config.example.json's expected-sample check must cover the same 20 subjects as the hand-written test configuration above");
assert.strictEqual(cfgExpected.findings.length, expected.findings.length, "config.example.json's expected-sample check must reproduce the same 3 findings as the hand-written test configuration above");
console.log("[PASS] config.example.json, run through the real engine with no UI involved, exactly reproduces the demo dataset's known-correct reconciliation and expected-sample results.");

// ==================== P21-style report (buildP21StyleReport) ====================

// ---- 17. buildP21StyleReport: Rules glossary is always present, independent of what fired ----
const emptyReport = P21Recon.buildP21StyleReport({ finalRecords: [], expectedFindings: [], sourceLabels: { A: "A", B: "B", C: "" } });
assert.strictEqual(emptyReport.rules.length, 6, "the Rules glossary should list all 6 catalog rules (RX0001-RX0006) even when nothing fired");
assert.deepStrictEqual(emptyReport.rules.map((r) => r.id), ["RX0001", "RX0002", "RX0003", "RX0004", "RX0005", "RX0006"]);
assert.strictEqual(emptyReport.issues.length, 0);
assert.strictEqual(emptyReport.issueDetails.length, 0);
assert.strictEqual(emptyReport.overview.totalIssues, 0);
console.log("[PASS] buildP21StyleReport's Rules glossary is a fixed catalog, present even with zero findings.");

// ---- 18. buildP21StyleReport: one occurrence per actual problem, correctly typed and mapped ----
const p21FinalRecords = [
  { identity: "PK100001", status: "Yes", present: [{ label: "Manifest", present: true }, { label: "Lab", present: true }], fieldResults: [{ label: "Sex", status: "match" }], duplicate: false },
  { identity: "PK100002", status: "No", present: [{ label: "Manifest", present: true }, { label: "Lab", present: false }], fieldResults: [], duplicate: false },
  { identity: "PK100003", status: "No", present: [{ label: "Manifest", present: true }, { label: "Lab", present: true }], fieldResults: [{ label: "DOB", status: "mismatch" }], duplicate: false },
  { identity: "PK100004", status: "No", present: [{ label: "Manifest", present: true }, { label: "Lab", present: true }], fieldResults: [], duplicate: true },
  // Confirmed not-applicable (e.g. EDC "not done"): present flags still look like gaps, but
  // this must NOT generate any RX0001/RX0002/RX0003 occurrence — it isn't a problem.
  { identity: "PK100005", status: "Not applicable", present: [{ label: "Manifest", present: false }, { label: "Lab", present: false }], fieldResults: [], duplicate: false },
];
const p21ExpectedFindings = [
  { subject: "07-003", cohort: "Cohort A", visit: "WEEK 8", period: "", timepoint: "", sampleType: "PK Trough", severity: "ERROR", issue: "Expected sample not found" },
  { subject: "07-009", cohort: "Cohort A", visit: "WEEK 8", period: "", timepoint: "", sampleType: "PK Trough", severity: "INFO", issue: "Not yet due" },
  { subject: "07-002", cohort: "", visit: "WEEK 4", period: "", timepoint: "0H", sampleType: "PK Trough", severity: "INFO", issue: "Unexpected — not in sample plan" },
];
const p21Report = P21Recon.buildP21StyleReport({
  finalRecords: p21FinalRecords, expectedFindings: p21ExpectedFindings,
  sourceLabels: { A: "Sample Manifest", B: "Lab / Vendor Data", C: "" },
  generatedAt: "2026-12-01T00:00:00.000Z", analystName: "Test Analyst",
});

assert.strictEqual(p21Report.overview.totalSamples, 5);
assert.deepStrictEqual(p21Report.overview.statusCounts, { Yes: 1, No: 3, "Not applicable": 1 });
assert.strictEqual(p21Report.issueDetails.length, 6, "5 real occurrences (missing/mismatch/duplicate) + 3 expected-sample findings minus zero from the Not-applicable record = 6");
assert.ok(!p21Report.issueDetails.some((d) => d.record === "PK100005"), "the confirmed not-applicable record must not appear in Issue Details at all");

const missingDetail = p21Report.issueDetails.find((d) => d.ruleId === "RX0001");
assert.strictEqual(missingDetail.dataset, "Lab", "RX0001's dataset should name the specific source the record is missing from");
assert.strictEqual(missingDetail.impact, "Reject");
assert.strictEqual(missingDetail.type, "Error");

const mismatchDetail = p21Report.issueDetails.find((d) => d.ruleId === "RX0002");
assert.strictEqual(mismatchDetail.message, "DOB mismatch");
assert.deepStrictEqual([mismatchDetail.impact, mismatchDetail.type], ["Medium", "Warning"]);

const dupDetail = p21Report.issueDetails.find((d) => d.ruleId === "RX0003");
assert.deepStrictEqual([dupDetail.impact, dupDetail.type], ["Medium", "Warning"]);

const notYetDueDetail = p21Report.issueDetails.find((d) => d.ruleId === "RX0005");
assert.deepStrictEqual([notYetDueDetail.impact, notYetDueDetail.type], ["Low", "Notice"], "an INFO-severity finding (e.g. 'Not yet due') must map to Low/Notice, never Reject/Error");

console.log("[PASS] buildP21StyleReport correctly derives one Issue Details occurrence per real problem, skips confirmed not-applicable records entirely, and maps severity to Impact/Type as documented.");

// ---- 19. buildP21StyleReport: Issues rollup aggregates by (dataset, rule, message) with an Affected count ----
const p21TwoDuplicates = [
  { identity: "PK200001", status: "No", present: [{ label: "A", present: true }, { label: "B", present: true }], fieldResults: [], duplicate: true },
  { identity: "PK200002", status: "No", present: [{ label: "A", present: true }, { label: "B", present: true }], fieldResults: [], duplicate: true },
];
const rollupReport = P21Recon.buildP21StyleReport({ finalRecords: p21TwoDuplicates, expectedFindings: [], sourceLabels: { A: "A", B: "B", C: "" } });
assert.strictEqual(rollupReport.issueDetails.length, 2, "two separate duplicate-key occurrences");
assert.strictEqual(rollupReport.issues.length, 1, "both occurrences are the same (dataset, rule, message) combination, so they roll up into one Issues row");
assert.strictEqual(rollupReport.issues[0].affected, 2, "the rolled-up row's Affected count must equal the number of underlying occurrences");
const dsEntry = rollupReport.datasets.find((d) => d.dataset === "Merge key");
assert.strictEqual(dsEntry.total, 2);
assert.strictEqual(rollupReport.datasetTotals.total, 2);
console.log("[PASS] The Issues sheet aggregates by (dataset, rule, message) with a correct Affected count; the Datasets sheet rolls up the same occurrences per source/dataset, with a matching grand total.");

// ==================== Configuration workbook (buildConfigWorkbookSheets / parseConfigWorkbookSheets) ====================
// These are pure array-of-arrays transforms — the same shape a sheet-writing/reading library
// hands back — so they're tested directly, without the real xlsx npm package (this project
// stays framework-free; the real SheetJS round trip was verified manually, as a one-time,
// uncommitted check, the same way buildP21StyleReport's xlsx output was).

// ---- 20. Round trip: config.example.json -> sheets -> config reproduces the same configuration ----
const roundTripInput = { ...exampleConfig, generatedAt: "2026-12-01T00:00:00.000Z" };
const roundTripSheets = P21Recon.buildConfigWorkbookSheets(roundTripInput).sheets;
const roundTripOutput = P21Recon.parseConfigWorkbookSheets(roundTripSheets);
assert.deepStrictEqual(roundTripOutput, roundTripInput, "config.example.json, converted to the tabular workbook shape and back, must reproduce the exact same configuration object");
console.log("[PASS] buildConfigWorkbookSheets/parseConfigWorkbookSheets round-trip config.example.json losslessly.");

// ---- 21. Sheet shape: fixed sheet order/names, and a human can tell Stage 1 from Stage 2 rows ----
const { order: cfgSheetOrder, sheets: cfgSheets } = P21Recon.buildConfigWorkbookSheets(roundTripInput);
assert.deepStrictEqual(cfgSheetOrder, ["Overview", "Merge Keys", "Field Mappings", "Expected Sample Sources", "Sample Plan", "Value Aliases"]);
const mergeKeysBody = cfgSheets["Merge Keys"].slice(1);
assert.ok(mergeKeysBody.some((r) => r[0] === "1" && r[1] === "Primary"), "Merge Keys must carry a Stage 1 Primary row");
assert.ok(mergeKeysBody.some((r) => r[0] === "2" && r[1] === "Primary"), "Merge Keys must carry Stage 2 Primary rows (config.example.json uses a composite Merge 2 primary key)");
assert.strictEqual(cfgSheets["Sample Plan"].slice(1).length, exampleConfig.expectedSample.samplePlan.length, "one Sample Plan sheet row per plan row, no more, no less");
console.log("[PASS] buildConfigWorkbookSheets produces a fixed, documented sheet order and keeps Stage 1 vs Stage 2 key rows distinguishable.");

// ---- 22. Blank-cell and boolean parsing: a hand-edited sheet with blanks/case-insensitive
// Y/N must parse the same defaults applyImportedConfig already relies on for JSON, and the
// no-Stage-2 case (blank "Has Stage 2 merge?") must come back as merge2: null, not an object ----
const handEditedSheets = {
  "Overview": [
    ["Setting", "Value"],
    ["Schema version", 1],
    ["Source A label", "Manifest"],
    ["Source B label", ""],
    ["Has Stage 2 merge (Source C)?", ""], // blank -> no Stage 2
  ],
  "Merge Keys": [
    ["Stage", "Role", "Label", "Column (Left)", "Column (Right)", "Normalization"],
    ["1", "Primary", "Primary Key", "AccessionNo", "AccessionNumber", "alnum-upper"],
  ],
  "Field Mappings": [
    ["Stage", "Include", "Label", "Column (Left)", "Column (Right)", "Type", "Tolerance (days, or minutes for Time)"],
    ["1", "", "Sex", "SubjectSex", "Sex", "exact", 0],   // blank Include -> defaults true
    ["1", "n", "DOB", "SubjectDOB", "DOB", "date", 0],   // lowercase "n" -> false
  ],
  "Expected Sample Sources": [
    ["Source", "Enabled", "Subject Column", "Visit Column", "Sample Type Column", "Cohort Column", "Period Column", "Timepoint Column"],
    ["A", "yes", "SiteSubjNo", "VisitLabel", "SpecimenType", "", "", ""], // "yes" -> true
    ["B", "", "", "", "", "", "", ""], // blank -> false (not checked)
  ],
  "Sample Plan": [["Cohort", "Visit", "Period", "Timepoint", "Sample Type", "Required (Y/W/O/N)", "Order"]],
  "Value Aliases": [["Dimension", "Raw Value", "Canonical Value"]],
};
const handEditedCfg = P21Recon.parseConfigWorkbookSheets(handEditedSheets);
assert.strictEqual(handEditedCfg.merge2, null, "a blank 'Has Stage 2 merge?' cell must parse as no Stage 2 merge at all, not an empty object");
assert.strictEqual(handEditedCfg.fieldMappings[0].include, true, "a blank Include cell must default to true, matching the JSON schema's default");
assert.strictEqual(handEditedCfg.fieldMappings[1].include, false, "a lowercase 'n' must still parse as excluded");
assert.strictEqual(handEditedCfg.expectedSample.sources.A.enabled, true, "'yes' must be accepted as truthy, not just 'Y'");
assert.strictEqual(handEditedCfg.expectedSample.sources.B.enabled, false, "a blank Enabled cell must default to false (not checked)");
assert.strictEqual(handEditedCfg.merge1.primaryKey.normVariant, "alnum-upper");
console.log("[PASS] parseConfigWorkbookSheets handles blank cells and case-insensitive Y/N/yes the same way the rest of the tool's config import does, and a blank Stage-2 flag correctly means no Stage 2 merge.");

console.log("\nALL TESTS PASSED");
