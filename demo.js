// demo.js — synthetic demo data for the P21 Reconciliation POC.
//
// Mirrors two real-world scenarios discussed:
// 1. A sample manifest (site-entered) vs vendor lab data, where subject-ID
//    nomenclature differs completely between sources but the lab-issued
//    accession/barcode number is the one value that travels unchanged.
// 2. A study with two cohorts on different PK sampling schedules, where one
//    visit (WEEK 4) draws two specimens distinguished only by a timepoint
//    qualifier (pre-dose vs 2h post-dose) — exercising the cohort-scoped,
//    multi-qualifier expected-sample plan.
//
// Deliberate gaps/exceptions are injected to exercise every finding type.

(function (root) {
  "use strict";

  function pad3(n) { return String(n).padStart(3, "0"); }

  // Cohort A (subjects 1-15): full PK schedule — trough + peak at WEEK 4 and WEEK 8,
  // with WEEK 4's two draws distinguished by a timepoint qualifier.
  // Cohort B (subjects 16-20): reduced/extension cohort — trough only, no peak, ever.
  // `time` is the nominal/site-recorded clock time for that draw (24hr HH:MM) —
  // separate from `collectionDate`, so the demo can exercise the "time" field
  // comparison type (a draw-time column kept apart from the collection date).
  const COHORT_A_EVENTS = [
    { visit: "SCREENING", sampleType: "PD Biomarker", timepoint: "", time: "08:00" },
    { visit: "WEEK 4", sampleType: "PK Trough", timepoint: "PRE-DOSE", time: "07:45" },
    { visit: "WEEK 4", sampleType: "PK Peak", timepoint: "2H POST", time: "09:45" },
    { visit: "WEEK 8", sampleType: "PK Trough", timepoint: "", time: "07:50" },
    { visit: "WEEK 8", sampleType: "PK Peak", timepoint: "", time: "09:50" },
  ];
  const COHORT_B_EVENTS = [
    { visit: "SCREENING", sampleType: "PD Biomarker", timepoint: "", time: "08:00" },
    { visit: "WEEK 4", sampleType: "PK Trough", timepoint: "PRE-DOSE", time: "07:45" },
    { visit: "WEEK 8", sampleType: "PK Trough", timepoint: "", time: "07:50" },
  ];

  // ---------- time helpers for CollectionTime (manifest, 24hr) vs DrawTime (lab, 12hr) ----------
  function addMinutesTo24h(hhmm, deltaMin) {
    const [h, m] = hhmm.split(":").map(Number);
    let total = ((h * 60 + m + deltaMin) % 1440 + 1440) % 1440;
    return { hh: Math.floor(total / 60), mm: total % 60 };
  }
  function to12Hour(hh, mm) {
    const period = hh < 12 ? "AM" : "PM";
    let h12 = hh % 12;
    if (h12 === 0) h12 = 12;
    return `${h12}:${String(mm).padStart(2, "0")} ${period}`;
  }
  // Most subjects: a couple of minutes' benign clock-sync noise between the
  // site's watch and the lab's logged-receipt time — well within any reasonable
  // tolerance. Subject 9 is the deliberate exception: the lab's WEEK 4 PK Trough
  // draw time is logged over two hours later than the site recorded it — a
  // genuine timing error (not noise) that matters for a trough sample
  // specifically, since the whole point of a trough draw is *when* it happens.
  function drawTimeJitterMinutes(n, ev) {
    if (n === 9 && ev.visit === "WEEK 4" && ev.sampleType === "PK Trough") return 135;
    return (n % 5) - 2; // -2..+2 minutes
  }

  const visitLabelMap = { SCREENING: "Screening", "WEEK 4": "Wk4", "WEEK 8": "Wk8" };
  const sampleTypeMap = { "PD Biomarker": "PD-Biomarker", "PK Trough": "PK-Trough", "PK Peak": "PK-Peak" };

  // Authored once, in the manifest's own canonical vocabulary. Cohort-blank rows
  // apply to every cohort; the two PK Peak rows are Cohort A-only since Cohort B
  // never draws a peak sample at all. This is the "safe to persist as a reference
  // table" artifact — a protocol template, no subject data.
  const samplePlan = [
    { cohort: "", visit: "SCREENING", sampleType: "PD Biomarker", required: "Y" },
    { cohort: "", visit: "WEEK 4", sampleType: "PK Trough", timepoint: "PRE-DOSE", required: "Y" },
    { cohort: "Cohort A", visit: "WEEK 4", sampleType: "PK Peak", timepoint: "2H POST", required: "Y" },
    { cohort: "", visit: "WEEK 8", sampleType: "PK Trough", required: "Y" },
    { cohort: "Cohort A", visit: "WEEK 8", sampleType: "PK Peak", required: "Y" },
  ];

  function buildDemoData() {
    const manifestHeaders = ["SiteSubjNo", "Cohort", "VisitLabel", "SpecimenType", "Timepoint", "AccessionNo", "CollectionDate", "CollectionTime", "SubjectSex", "SubjectDOB"];
    const labHeaders = ["LabPatientID", "VisitName", "Analyte", "AccessionNumber", "ReceivedDate", "DrawTime", "Sex", "DOB"];
    // EDC (Source C — optional third source, mirroring the real process's "accession
    // number + timepoint" unique key). EDC and the Sample Manifest share the same
    // Visit/Timepoint vocabulary and site-formatted subject ID, since both are
    // site-entered/derived the same way — it's specifically the lab/vendor file
    // that uses different naming, which is the harmonization problem the rest of
    // this demo already exercises. PKAccessionNo is EDC's own record of the
    // accession number issued for that sample (normally identical to the
    // manifest's AccessionNo for the same physical draw).
    const edcHeaders = ["EDCSubjNo", "EDCVisit", "Timepoint", "PKAccessionNo", "SampleNotDone", "CollectionDate", "CollectionTime"];

    const manifestRows = [];
    const labRows = [];
    const edcRows = [];
    let accessionSeq = 100000;
    const nextAccession = () => "PK" + String(accessionSeq++).padStart(6, "0");
    // Deliberate EDC-side data-entry error: subject 4's WEEK 4 PK Trough accession
    // number is transposed in EDC relative to what the manifest/lab actually used.
    // Stage 2's primary key (accession + timepoint) will miss this record; it
    // should be rescued by Stage 2's fallback key (Subject + Visit + Timepoint)
    // instead — proving the same tiered primary-then-fallback design that already
    // works for Stage 1 also works for the EDC merge.
    function edcAccessionFor(n, ev, realAcc) {
      if (n === 4 && ev.visit === "WEEK 4" && ev.sampleType === "PK Trough") {
        // Flip a middle digit to a value well outside the real PK100000-PK100199
        // sequence used by this demo, so the deliberate typo can never coincide
        // with another subject's genuine accession number.
        return realAcc.slice(0, 3) + "9" + realAcc.slice(4);
      }
      return realAcc;
    }

    function demographicsFor(n) {
      const baseSex = n % 2 === 0 ? "F" : "M";
      const baseDOB = `19${60 + (n % 30)}-0${1 + (n % 9)}-1${n % 9}`;
      let manifestSex = baseSex, labSex = baseSex;
      let manifestDOB = baseDOB, labDOB = baseDOB;
      if (n === 14) { manifestSex = "F"; labSex = "M"; } // transcription error
      if (n === 5) { manifestDOB = "1975-04-12"; labDOB = "1957-04-12"; } // digit transposition
      return { manifestSex, labSex, manifestDOB, labDOB };
    }

    for (let n = 1; n <= 20; n++) {
      const subjA = `07-${pad3(n)}`; // site-formatted, e.g. "07-007"
      const subjB = pad3(n);          // lab-formatted, no site prefix, e.g. "007" — NOT string-equal to subjA
      const cohort = n <= 15 ? "Cohort A" : "Cohort B";
      const events = n <= 15 ? COHORT_A_EVENTS : COHORT_B_EVENTS;
      const dem = demographicsFor(n);

      for (const ev of events) {
        // Subject 3: entire WEEK 8 / PK Trough sample never happened (gap in both the
        // manifest and the lab). EDC still carries a record of it, correctly flagged
        // "not done" — this is the one case where the engine can tell "genuinely not
        // applicable" apart from "missing, unconfirmed" (contrast with subject 15 below).
        if (n === 3 && ev.visit === "WEEK 8" && ev.sampleType === "PK Trough") {
          edcRows.push({
            EDCSubjNo: subjA, EDCVisit: ev.visit, Timepoint: ev.timepoint,
            PKAccessionNo: "", SampleNotDone: "Y", CollectionDate: "", CollectionTime: "",
          });
          continue;
        }
        // Subject 15: dropout after WEEK 4 — no WEEK 8 data anywhere, not even an EDC
        // "not done" flag. A realistic, messier case: nobody confirmed it, so it stays
        // a flagged gap rather than a confirmed not-applicable.
        if (n === 15 && ev.visit === "WEEK 8") continue;

        const manifestVisit = ev.visit;
        const manifestType = ev.sampleType;
        const labVisit = visitLabelMap[ev.visit];
        const labType = sampleTypeMap[ev.sampleType];
        const collectionDate = `2026-0${1 + (n % 6)}-1${n % 8}`;
        const manifestTime = ev.time;
        const { hh: labHH, mm: labMM } = addMinutesTo24h(ev.time, drawTimeJitterMinutes(n, ev));
        const labTime = to12Hour(labHH, labMM);

        // Subject 7, WEEK 4 / PK Peak: manifest accession left blank (data-entry gap).
        // The lab still received *a* sample and logged its own accession number,
        // but with no shared key the two records can never be linked automatically.
        // (Only Cohort A subjects reach this branch, since only Cohort A has a Peak event.)
        if (n === 7 && ev.visit === "WEEK 4" && ev.sampleType === "PK Peak") {
          const labAcc = nextAccession();
          manifestRows.push({
            SiteSubjNo: subjA, Cohort: cohort, VisitLabel: manifestVisit, SpecimenType: manifestType, Timepoint: ev.timepoint,
            AccessionNo: "", CollectionDate: collectionDate, CollectionTime: manifestTime,
            SubjectSex: dem.manifestSex, SubjectDOB: dem.manifestDOB,
          });
          labRows.push({
            LabPatientID: subjB, VisitName: labVisit, Analyte: labType,
            AccessionNumber: labAcc, ReceivedDate: collectionDate, DrawTime: labTime,
            Sex: dem.labSex, DOB: dem.labDOB,
          });
          // EDC still has its own record of the accession (it comes from the lab's
          // report back to the site, not from the manifest), but since the manifest
          // row that Stage 1 produces for this gap carries none of EDC's expected
          // merge-key columns, this is a genuine data gap Stage 2 can't retroactively
          // resolve either — a realistic limit worth keeping, not engineering around.
          edcRows.push({
            EDCSubjNo: subjA, EDCVisit: ev.visit, Timepoint: ev.timepoint,
            PKAccessionNo: labAcc, SampleNotDone: "", CollectionDate: collectionDate, CollectionTime: manifestTime,
          });
          continue;
        }

        // Subject 12: same accession number accidentally reused for two different
        // draws (WEEK 4 and WEEK 8 PK Trough) — classic relabeling error.
        if (n === 12 && ev.sampleType === "PK Trough" && (ev.visit === "WEEK 4" || ev.visit === "WEEK 8")) {
          const sharedAcc = "PK012000";
          manifestRows.push({
            SiteSubjNo: subjA, Cohort: cohort, VisitLabel: manifestVisit, SpecimenType: manifestType, Timepoint: ev.timepoint,
            AccessionNo: sharedAcc, CollectionDate: collectionDate, CollectionTime: manifestTime,
            SubjectSex: dem.manifestSex, SubjectDOB: dem.manifestDOB,
          });
          labRows.push({
            LabPatientID: subjB, VisitName: labVisit, Analyte: labType,
            AccessionNumber: sharedAcc, ReceivedDate: collectionDate, DrawTime: labTime,
            Sex: dem.labSex, DOB: dem.labDOB,
          });
          edcRows.push({
            EDCSubjNo: subjA, EDCVisit: ev.visit, Timepoint: ev.timepoint,
            PKAccessionNo: sharedAcc, SampleNotDone: "", CollectionDate: collectionDate, CollectionTime: manifestTime,
          });
          continue;
        }

        // Normal case: shared accession number, formatted with a dash on the lab
        // side to prove normalization handles cosmetic formatting differences.
        const acc = nextAccession();
        const accLabFormatted = acc.slice(0, 2) + "-" + acc.slice(2); // "PK-000101"
        manifestRows.push({
          SiteSubjNo: subjA, Cohort: cohort, VisitLabel: manifestVisit, SpecimenType: manifestType, Timepoint: ev.timepoint,
          AccessionNo: acc, CollectionDate: collectionDate, CollectionTime: manifestTime,
          SubjectSex: dem.manifestSex, SubjectDOB: dem.manifestDOB,
        });
        edcRows.push({
          EDCSubjNo: subjA, EDCVisit: ev.visit, Timepoint: ev.timepoint,
          PKAccessionNo: edcAccessionFor(n, ev, acc), SampleNotDone: "", CollectionDate: collectionDate, CollectionTime: manifestTime,
        });
        labRows.push({
          LabPatientID: subjB, VisitName: labVisit, Analyte: labType,
          AccessionNumber: accLabFormatted, ReceivedDate: collectionDate, DrawTime: labTime,
          Sex: dem.labSex, DOB: dem.labDOB,
        });
      }
    }

    return { manifestHeaders, manifestRows, labHeaders, labRows, edcHeaders, edcRows, samplePlan };
  }

  const P21ReconDemo = { buildDemoData };
  if (typeof module !== "undefined" && module.exports) module.exports = P21ReconDemo;
  else root.P21ReconDemo = P21ReconDemo;
})(typeof window !== "undefined" ? window : globalThis);
