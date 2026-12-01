// core.js — P21 Reconciliation POC core algorithms (framework-free, runs in browser or node)
// Shared by index.html (browser) and test.js (node verification).

(function (root) {
  "use strict";

  // ---------- normalization ----------
  function normTrimUpper(v) {
    if (v === undefined || v === null) return "";
    return String(v).trim().toUpperCase();
  }
  function normAlnumUpper(v) {
    return normTrimUpper(v).replace(/[^A-Z0-9]/g, "");
  }
  function normAlnumUpperNoLeadingZeros(v) {
    const a = normAlnumUpper(v);
    // strip leading zeros only from a purely-numeric string; leave alphanumeric ids alone
    if (/^[0-9]+$/.test(a)) return a.replace(/^0+(?=\d)/, "");
    return a;
  }
  const NORM_VARIANTS = [
    { name: "trim-upper", fn: normTrimUpper },
    { name: "alnum-upper", fn: normAlnumUpper },
    { name: "alnum-upper-no-leading-zeros", fn: normAlnumUpperNoLeadingZeros },
  ];

  // ---------- synonym dictionaries ----------
  const CATEGORY_SYNONYMS = {
    BARCODE: ["barcode", "accession", "accessionnumber", "accessionno", "accessionnum", "accessionid",
      "specimenid", "sampleid", "aliquotid", "tubeid", "kitid", "labelid", "specimenbarcode"],
    SUBJECT: ["subject", "subjid", "usubjid", "patient", "patid", "patientid", "participant",
      "participantid", "screeningnumber", "screeningno", "subjectid", "subjectnumber", "subjno"],
    VISIT: ["visit", "visitnum", "visitname", "event", "visitdate"],
    SAMPLETYPE: ["sampletype", "specimentype", "spectype", "analyte", "matrix", "specimen", "sampletypedesc"],
    SEX: ["sex", "gender"],
    DOB: ["dob", "birthdate", "dateofbirth", "birthdt"],
    AGE: ["age", "ageyears", "agey"],
    RACE: ["race", "ethnicity"],
    SITE: ["site", "siteid", "siteno", "center", "centre", "centerid"],
    COLLECTDATE: ["collectiondate", "drawdate", "sampledate", "receiveddate", "collectdt", "draweddate"],
    // Separate from COLLECTDATE deliberately — a site's "nominal protocol time"
    // and the lab's "actual draw time" are a time-of-day/datetime comparison
    // (type: "time"/"datetime"), not a calendar-date one. Exact-match synonyms
    // here (e.g. "collectiontime") score 1.0 and correctly outrank TIMEPOINT's
    // generic "time" substring synonym (0.7), which only matches real timepoint-
    // qualifier columns like "Timepoint" itself.
    COLLECTTIME: ["collectiontime", "collecttime", "drawtime", "sampletime", "timeofcollection", "actualdrawtime", "draweddtime", "draweddatetime"],
    COHORT: ["cohort", "arm", "armcd", "treatmentarm", "group", "cohortid", "cohortname"],
    PERIOD: ["period", "periodnum", "cycle", "cycleno"],
    TIMEPOINT: ["timepoint", "tpt", "time"],
  };

  function normalizeHeader(h) {
    return String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  function categoryForHeader(header) {
    const h = normalizeHeader(header);
    const scores = {};
    for (const [cat, syns] of Object.entries(CATEGORY_SYNONYMS)) {
      let best = 0;
      for (const syn of syns) {
        const s = normalizeHeader(syn);
        let score = 0;
        if (h === s) score = 1.0;
        else if (h.includes(s) || s.includes(h)) score = 0.7;
        if (score > best) best = score;
      }
      scores[cat] = best;
    }
    // SUBJECT is a broad, generic category and a common qualifying prefix
    // (e.g. "SubjectSex", "SubjectDOB") — down-weight it in the head-to-head
    // comparison so it doesn't swallow compound names that are really about a
    // more specific field. The *reported* score is still the undiscounted one.
    let bestCat = null, bestEffective = 0;
    for (const [cat, score] of Object.entries(scores)) {
      const effective = cat === "SUBJECT" ? score * 0.75 : score;
      if (effective > bestEffective) { bestEffective = effective; bestCat = cat; }
    }
    return { category: bestCat, score: bestCat ? scores[bestCat] : 0 };
  }

  // ---------- column profiling ----------
  function profileColumn(rows, header) {
    const raw = rows.map((r) => r[header]);
    const nonEmpty = raw.filter((v) => v !== undefined && v !== null && String(v).trim() !== "");
    const upperVals = nonEmpty.map(normTrimUpper);
    const distinct = new Set(upperVals);
    const uniquenessRatio = nonEmpty.length ? distinct.size / nonEmpty.length : 0;

    let barcodeLike = 0, dateLike = 0, numericLike = 0;
    for (const v of upperVals) {
      if (/^[A-Z0-9][A-Z0-9\-_]{3,19}$/.test(v)) barcodeLike++;
      if (/^[0-9]+$/.test(v) && v.length <= 12) numericLike++;
      if (!isNaN(Date.parse(v)) && /[0-9]{2,4}/.test(v) && v.length >= 6) dateLike++;
    }
    const n = Math.max(nonEmpty.length, 1);
    const barcodeRatio = barcodeLike / n;
    const dateRatio = dateLike / n;
    const numericRatio = numericLike / n;

    const cat = categoryForHeader(header);

    return {
      header,
      nonEmptyCount: nonEmpty.length,
      distinctCount: distinct.size,
      uniquenessRatio,
      looksBarcode: barcodeRatio > 0.8 && uniquenessRatio > 0.8,
      looksDate: dateRatio > 0.6,
      looksNumericId: numericRatio > 0.6,
      category: cat.category,
      categoryScore: cat.score,
      sample: nonEmpty.slice(0, 3),
    };
  }

  function profileFile(rows, headers) {
    const profiles = {};
    for (const h of headers) profiles[h] = profileColumn(rows, h);
    return profiles;
  }

  // ---------- value overlap between two columns ----------
  function computeOverlap(rowsA, colA, rowsB, colB) {
    let best = { score: 0, variant: null };
    for (const variant of NORM_VARIANTS) {
      const setA = new Set(rowsA.map((r) => variant.fn(r[colA])).filter(Boolean));
      const setB = new Set(rowsB.map((r) => variant.fn(r[colB])).filter(Boolean));
      if (!setA.size || !setB.size) continue;
      let intersection = 0;
      for (const v of setA) if (setB.has(v)) intersection++;
      const score = intersection / Math.min(setA.size, setB.size);
      if (score > best.score) best = { score, variant: variant.name, intersection, sizeA: setA.size, sizeB: setB.size };
    }
    return best;
  }

  // ---------- key suggestion ----------
  function suggestKeys(rowsA, headersA, rowsB, headersB) {
    const profA = profileFile(rowsA, headersA);
    const profB = profileFile(rowsB, headersB);

    const pairs = [];
    for (const colA of headersA) {
      for (const colB of headersB) {
        const overlap = computeOverlap(rowsA, colA, rowsB, colB);
        if (overlap.score <= 0) continue;
        const pA = profA[colA], pB = profB[colB];
        const nameSynergy = pA.category && pA.category === pB.category
          ? Math.min(pA.categoryScore, pB.categoryScore) : 0;
        const patternBonus = pA.looksBarcode && pB.looksBarcode ? 0.2 : 0;
        const score = 0.55 * overlap.score + 0.25 * nameSynergy + 0.20 * patternBonus;
        pairs.push({
          colA, colB, score,
          overlap: overlap.score, normVariant: overlap.variant,
          category: pA.category === pB.category ? pA.category : null,
          barcodeLike: pA.looksBarcode && pB.looksBarcode,
        });
      }
    }
    pairs.sort((a, b) => b.score - a.score);

    const primary = pairs[0] || null;

    // Fallback key: suggested as a generic, editable list of components rather
    // than fixed roles, since the right combination genuinely varies — Subject +
    // Visit + Sample type is common, but Subject + Visit + Timepoint or Subject +
    // Collection date + Collection time are equally valid depending on the study
    // and the source pair being merged. SUBJECT/VISIT/SAMPLETYPE are just a
    // sensible default starting point (the three categories most likely to make a
    // composite key), not a hardcoded requirement — the UI lets the user add,
    // remove, or relabel components freely from here.
    function bestOfCategory(cat) {
      const candidates = pairs.filter((p) => p.category === cat && p !== primary);
      return candidates[0] || null;
    }
    const fallbackComponents = [];
    [["SUBJECT", "Subject"], ["VISIT", "Visit"], ["SAMPLETYPE", "Sample type"]].forEach(([cat, label]) => {
      const p = bestOfCategory(cat);
      if (p) fallbackComponents.push({ label, colA: p.colA, colB: p.colB, normVariant: "trim-upper" });
    });
    const fallback = { components: fallbackComponents };

    return { profA, profB, rankedPairs: pairs.slice(0, 10), primary, fallback };
  }

  // ---------- key health (blank/duplicate pre-check, before committing to a key) ----------
  function keyHealthCheck(rows, col) {
    if (!col) return { blankCount: 0, duplicateCount: 0, duplicateValues: [], totalRows: rows.length };
    const counts = new Map();
    let blankCount = 0;
    rows.forEach((r) => {
      const v = r[col] === undefined || r[col] === null ? "" : String(r[col]).trim();
      if (!v) { blankCount++; return; }
      const k = v.toUpperCase();
      counts.set(k, (counts.get(k) || 0) + 1);
    });
    const duplicateValues = [...counts.entries()].filter(([, n]) => n > 1).map(([v]) => v);
    return { blankCount, duplicateCount: duplicateValues.length, duplicateValues, totalRows: rows.length };
  }

  // ---------- reconciliation ----------
  function buildIndex(rows, col, normFn) {
    const idx = new Map();
    rows.forEach((row, i) => {
      const key = normFn(row[col]);
      if (!key) return;
      if (!idx.has(key)) idx.set(key, []);
      idx.get(key).push(i);
    });
    return idx;
  }

  function normFnFor(variantName) {
    return (NORM_VARIANTS.find((v) => v.name === variantName) || NORM_VARIANTS[0]).fn;
  }

  // ---------- flexible date parsing ----------
  // Deliberately does NOT lean on the platform's native Date.parse for
  // cross-format comparison. Two problems with that: (1) Date.parse treats
  // bare ISO dates ("2026-02-11") as UTC but treats almost every other format
  // ("11-Feb-2026", "02/11/2026") as *local* time, so the same calendar date
  // written two different ways can come back an hour or more apart purely from
  // timezone arithmetic — a false mismatch with zero clinical meaning. (2) for
  // ambiguous numeric formats (03/04/2026) it silently guesses month-first with
  // no way to know it guessed. This parser extracts year/month/day directly for
  // every format it recognizes (so identical dates always net to zero difference
  // regardless of source format) and flags the result "ambiguous" when the
  // day/month order had to be assumed, so that can be surfaced rather than hidden.
  const MONTH_NAMES = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  function fixYear(y) { y = Number(y); return y < 100 ? (y < 50 ? 2000 + y : 1900 + y) : y; }

  function parseCalendarDate(str) {
    const s = String(str === undefined || str === null ? "" : str).trim();
    if (!s) return null;
    let m;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return { y: +m[1], mo: +m[2], d: +m[3] };
    if ((m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/))) return { y: +m[1], mo: +m[2], d: +m[3] };
    if ((m = s.match(/^(\d{1,2})[-\s]([A-Za-z]{3,})[-\s](\d{2,4})$/))) {
      const mo = MONTH_NAMES[m[2].toLowerCase().slice(0, 3)];
      if (mo) return { y: fixYear(m[3]), mo, d: +m[1] };
    }
    if ((m = s.match(/^([A-Za-z]{3,})[-\s](\d{1,2}),?[-\s](\d{2,4})$/))) {
      const mo = MONTH_NAMES[m[1].toLowerCase().slice(0, 3)];
      if (mo) return { y: fixYear(m[3]), mo, d: +m[2] };
    }
    if ((m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/))) {
      const a = +m[1], b = +m[2], y = fixYear(m[3]);
      if (a > 12 && b <= 12) return { y, mo: b, d: a };   // only valid as D/M/Y
      if (b > 12 && a <= 12) return { y, mo: a, d: b };   // only valid as M/D/Y
      return { y, mo: a, d: b, ambiguous: true };          // both <=12: assuming month-first
    }
    // last resort: hand off to the platform, but re-extract via UTC getters so
    // the *result* is at least self-consistent even though the input format
    // wasn't recognized.
    const t = Date.parse(s);
    if (!isNaN(t)) {
      const dt = new Date(t);
      return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate(), fallback: true };
    }
    return null;
  }

  function calendarDateToEpochDay(cd) {
    return Math.floor(Date.UTC(cd.y, cd.mo - 1, cd.d) / 86400000);
  }

  // ---------- datetime / time-of-day parsing ----------
  // Built on top of parseCalendarDate rather than duplicating its format list.
  // A trailing time component — "T14:30:00", " 14:30", " 2:30 PM" — is split off
  // first; whatever date text remains is handed to parseCalendarDate exactly as
  // before. That matters because it means a genuinely ambiguous numeric date like
  // "03/04/2026 14:30" still gets its day/month order flagged for review, instead
  // of silently falling through to the platform's own Date.parse guess (which is
  // what happens for any trailing-time string that doesn't go through this path).
  const TIME_SUFFIX_RE = /^(.*?)[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?\s*(?:Z|[+\-]\d{2}:?\d{2})?$/;
  const TIME_ONLY_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/;

  function buildTimeParts(hStr, miStr, sStr, ampm) {
    let h = Number(hStr), mi = Number(miStr), s = sStr ? Number(sStr) : 0;
    if (Number.isNaN(h) || Number.isNaN(mi) || Number.isNaN(s)) return null;
    if (ampm) {
      const isPM = /p/i.test(ampm);
      h = h % 12;
      if (isPM) h += 12;
    }
    if (h > 23 || mi > 59 || s > 59) return null;
    return { h, mi, s };
  }

  // Time-of-day only, no date part — e.g. a standalone "actual draw time" field
  // that's reconciled independently of the collection date column.
  function parseTimeOfDay(str) {
    const s = String(str === undefined || str === null ? "" : str).trim();
    if (!s) return null;
    const m = s.match(TIME_ONLY_RE);
    if (!m) return null;
    return buildTimeParts(m[1], m[2], m[3], m[4]);
  }

  // Full date + time. Falls back to date-only (midnight) when no time suffix is
  // present, so a "datetime" field still works against a plain date value.
  function parseDateTime(str) {
    const s = String(str === undefined || str === null ? "" : str).trim();
    if (!s) return null;
    const m = s.match(TIME_SUFFIX_RE);
    if (m) {
      const cd = parseCalendarDate(m[1]);
      const tm = buildTimeParts(m[2], m[3], m[4], m[5]);
      if (cd && tm) return { ...cd, ...tm, hasTime: true };
    }
    const cd = parseCalendarDate(s);
    if (cd) return { ...cd, h: 0, mi: 0, s: 0, hasTime: false };
    return null;
  }

  function dateTimeToEpochMinutes(p) {
    return calendarDateToEpochDay(p) * 1440 + (p.h || 0) * 60 + (p.mi || 0);
  }

  // "contains" is for field cross-checks where one source embeds extra context the
  // other doesn't — e.g. a manifest subject number "007-001" (site + subject) vs an
  // EDC export that only has "001" (subject alone). Deliberately NOT offered as a
  // reconciliation join key: numeric subject suffixes like "001" recur across many
  // sites, so using this as an identity match risks silently linking two different
  // people. As an informational field check on a record already matched by accession
  // ID, the failure mode is much milder (a spurious mismatch flag on a correct match),
  // so the looser rule is worth it there. Requires the shorter value to be a prefix
  // OR suffix of the longer (after alnum normalization), with a minimum length so a
  // single stray digit can't "match" everything.
  function containsMatch(a, b) {
    const na = normAlnumUpper(a), nb = normAlnumUpper(b);
    if (!na || !nb) return { status: "n/a" };
    const short = na.length <= nb.length ? na : nb;
    const long = na.length <= nb.length ? nb : na;
    if (short.length < 2) return { status: "mismatch", note: "value too short to compare reliably" };
    const matched = long.endsWith(short) || long.startsWith(short);
    return {
      status: matched ? "match" : "mismatch",
      exact: na === nb,
      note: matched && na !== nb ? "matched as a prefix/suffix, not identical — verify" : undefined,
    };
  }

  function compareField(valA, valB, type, tolerance) {
    const a = valA === undefined || valA === null ? "" : String(valA).trim();
    const b = valB === undefined || valB === null ? "" : String(valB).trim();
    if (!a || !b) return { status: "n/a" };
    if (type === "date") {
      const pa = parseCalendarDate(a), pb = parseCalendarDate(b);
      if (!pa || !pb) return { status: a.toUpperCase() === b.toUpperCase() ? "match" : "mismatch" };
      const diffDays = Math.abs(calendarDateToEpochDay(pa) - calendarDateToEpochDay(pb));
      return {
        status: diffDays <= (tolerance || 0) ? "match" : "mismatch",
        diffDays,
        ambiguous: !!(pa.ambiguous || pb.ambiguous),
      };
    }
    // "datetime": date + time, tolerance in minutes. Reuses parseCalendarDate's
    // format coverage and ambiguity flag for the date portion (see parseDateTime).
    if (type === "datetime") {
      const pa = parseDateTime(a), pb = parseDateTime(b);
      if (!pa || !pb) return { status: a.toUpperCase() === b.toUpperCase() ? "match" : "mismatch" };
      const diffMinutes = Math.abs(dateTimeToEpochMinutes(pa) - dateTimeToEpochMinutes(pb));
      return {
        status: diffMinutes <= (tolerance || 0) ? "match" : "mismatch",
        diffMinutes,
        ambiguous: !!(pa.ambiguous || pb.ambiguous),
      };
    }
    // "time": time-of-day only, no date — e.g. an "actual draw time" field kept
    // separate from the collection-date column. Tolerance in minutes.
    if (type === "time") {
      const pa = parseTimeOfDay(a), pb = parseTimeOfDay(b);
      if (!pa || !pb) return { status: a.toUpperCase() === b.toUpperCase() ? "match" : "mismatch" };
      const diffMinutes = Math.abs((pa.h * 60 + pa.mi) - (pb.h * 60 + pb.mi));
      return { status: diffMinutes <= (tolerance || 0) ? "match" : "mismatch", diffMinutes };
    }
    if (type === "contains") return containsMatch(a, b);
    return { status: a.toUpperCase() === b.toUpperCase() ? "match" : "mismatch" };
  }

  // fallbackKey: { components: [{ label, colA, colB, normVariant }] } — an ordered,
  // user-editable list rather than fixed Subject/Visit/Sample-type roles, since the
  // right combination genuinely varies by study and by which two sources are being
  // merged (Subject+Visit+Timepoint and Subject+Collection date+Collection time are
  // both real examples, not just Subject+Visit+Sample type). Components are joined
  // with "|" after normalizing each with its own chosen variant (default trim-upper).
  // Deliberately NOT offered: date/datetime/time/contains as a component's comparison
  // — a fallback key is still an *identity* key, so it stays restricted to the same
  // strict normalized-equality variants as the primary key, for the same reason
  // "contains" is barred from identity matching elsewhere in this file: a tolerant
  // match here risks silently linking two different subjects' records.
  function keyComponentsLabel(components) {
    return components.map((c) => c.label).join(" + ");
  }
  function compositeNorm(row, components, side) {
    return components.map((c) => {
      const col = side === "A" ? c.colA : c.colB;
      const normFn = normFnFor(c.normVariant || "trim-upper");
      return normFn(row[col]);
    }).join("|");
  }
  // Accepts either the simple single-column shape ({colA,colB,normVariant}, the
  // common case — a single barcode/accession column) or the composite shape
  // ({components:[...]}, needed when the "unique key" genuinely requires more
  // than one variable, e.g. EDC's accession-number-+-timepoint key, which has no
  // single column that's unique on its own). Both end up as a components list so
  // buildIndex/duplicate-detection/matching all go through one code path.
  function normalizeKeySpec(keySpec, defaultLabel) {
    if (!keySpec) return [];
    if (keySpec.components) return keySpec.components.filter((c) => c.colA && c.colB);
    if (keySpec.colA && keySpec.colB) return [{ label: defaultLabel || "Key", colA: keySpec.colA, colB: keySpec.colB, normVariant: keySpec.normVariant }];
    return [];
  }
  function buildCompositeIndex(rows, components, side) {
    const idx = new Map();
    rows.forEach((row, i) => {
      const key = compositeNorm(row, components, side);
      if (!key.replace(/\|/g, "")) return; // every component blank — not a usable key
      if (!idx.has(key)) idx.set(key, []);
      idx.get(key).push(i);
    });
    return idx;
  }

  function reconcile(opts) {
    const { rowsA, rowsB, primaryKey, fallbackKey, demographicMappings = [] } = opts;
    const primaryComponents = normalizeKeySpec(primaryKey, "Primary key");
    const hasPrimary = primaryComponents.length > 0;
    const idxA = hasPrimary ? buildCompositeIndex(rowsA, primaryComponents, "A") : new Map();
    const idxB = hasPrimary ? buildCompositeIndex(rowsB, primaryComponents, "B") : new Map();

    const matchedHigh = [];
    const duplicates = [];
    const unmatchedAIdx = new Set(rowsA.map((_, i) => i));
    const unmatchedBIdx = new Set(rowsB.map((_, i) => i));
    const primaryKeyLabel = hasPrimary
      ? (primaryKey.components ? keyComponentsLabel(primaryComponents) : `${primaryKey.colA} / ${primaryKey.colB}`)
      : null;

    for (const [key, aIdxs] of idxA.entries()) {
      if (aIdxs.length > 1) duplicates.push({ side: "A", key, count: aIdxs.length, rows: aIdxs });
      const bIdxs = idxB.get(key);
      if (!bIdxs) continue;
      if (bIdxs.length > 1) duplicates.push({ side: "B", key, count: bIdxs.length, rows: bIdxs });
      const ai = aIdxs[0], bi = bIdxs[0];
      unmatchedAIdx.delete(ai);
      unmatchedBIdx.delete(bi);
      const rowA = rowsA[ai], rowB = rowsB[bi];
      const fieldResults = demographicMappings.map((m) => ({
        label: m.label,
        ...compareField(rowA[m.colA], rowB[m.colB], m.type, m.toleranceDays),
      }));
      matchedHigh.push({ key, rowA, rowB, confidence: "high", keyLabel: primaryKeyLabel, fieldResults });
    }

    // tiered fallback match on remaining unmatched rows
    const matchedLow = [];
    const components = normalizeKeySpec(fallbackKey, "Fallback key");
    if (components.length >= 1) {
      const keyLabel = keyComponentsLabel(components);
      const remA = [...unmatchedAIdx];
      const remB = [...unmatchedBIdx];
      const fbIdxA = new Map();
      remA.forEach((i) => {
        const k = compositeNorm(rowsA[i], components, "A");
        if (!k.replace(/\|/g, "")) return; // every component blank — not a usable key
        if (!fbIdxA.has(k)) fbIdxA.set(k, []);
        fbIdxA.get(k).push(i);
      });
      remB.forEach((i) => {
        const k = compositeNorm(rowsB[i], components, "B");
        if (!k.replace(/\|/g, "")) return;
        if (fbIdxA.has(k)) {
          const aList = fbIdxA.get(k);
          if (aList.length) {
            const ai = aList.shift();
            unmatchedAIdx.delete(ai);
            unmatchedBIdx.delete(i);
            const rowA = rowsA[ai], rowB = rowsB[i];
            const fieldResults = demographicMappings.map((m) => ({
              label: m.label,
              ...compareField(rowA[m.colA], rowB[m.colB], m.type, m.toleranceDays),
            }));
            matchedLow.push({ key: k, rowA, rowB, confidence: "low", keyLabel, note: `matched via fallback key (${keyLabel}) — verify identity`, fieldResults });
          }
        }
      });
    }

    const missingInB = [...unmatchedAIdx].map((i) => ({ row: rowsA[i], source: "A" }));
    const missingInA = [...unmatchedBIdx].map((i) => ({ row: rowsB[i], source: "B" }));

    const fieldMismatchCount = matchedHigh.concat(matchedLow)
      .reduce((sum, m) => sum + m.fieldResults.filter((f) => f.status === "mismatch").length, 0);

    return {
      summary: {
        matchedHigh: matchedHigh.length,
        matchedLow: matchedLow.length,
        missingInB: missingInB.length,
        missingInA: missingInA.length,
        duplicateKeys: duplicates.length,
        fieldMismatches: fieldMismatchCount,
      },
      matchedHigh, matchedLow, missingInB, missingInA, duplicates,
    };
  }

  // ---------- chaining a stage result into a flat row list for a further merge ----------
  // Turns a reconcile() result (A x B) into a single flat row list usable as the
  // "left" side of a second reconcile() call against a third source (e.g. EDC).
  // Each flattened row merges whatever fields exist (B's values first, then A's on
  // top so A — typically the more specific/site-entered source — wins on any
  // overlapping column name), plus hidden provenance fields (double-underscore
  // prefixed, so they can never collide with a real header and never appear in any
  // column-selection dropdown) carrying the original rowA/rowB and how stage 1
  // resolved, so the final per-sample view can still show every source's columns
  // and build an accurate Merge flag across both stages.
  function flattenStageResult(stageResult, stageLabel) {
    const flat = [];
    stageResult.matchedHigh.concat(stageResult.matchedLow).forEach((m) => {
      flat.push({
        ...(m.rowB || {}), ...(m.rowA || {}),
        __stage_rowA: m.rowA, __stage_rowB: m.rowB,
        __stage_flags: [{ stage: stageLabel, method: m.confidence === "high" ? "primary key" : "fallback key", keyLabel: m.keyLabel }],
        __stage_fieldResults: m.fieldResults,
        __stage_key: m.key,
      });
    });
    stageResult.missingInB.forEach((e) => { // present in A only
      flat.push({ ...e.row, __stage_rowA: e.row, __stage_rowB: null, __stage_flags: [{ stage: stageLabel, method: "unmatched", keyLabel: null }], __stage_fieldResults: [], __stage_key: null });
    });
    stageResult.missingInA.forEach((e) => { // present in B only
      flat.push({ ...e.row, __stage_rowA: null, __stage_rowB: e.row, __stage_flags: [{ stage: stageLabel, method: "unmatched", keyLabel: null }], __stage_fieldResults: [], __stage_key: null });
    });
    return flat;
  }

  // ---------- per-sample Reconciliation status + Query text + Merge flag ----------
  // opts: { present: [{label, present: bool}], fieldResults: [{label,status,...}],
  //         expectedFindings: [string], duplicate: bool, mergeFlags: [{stage,method,keyLabel}],
  //         notApplicable: bool (true only when an explicit "not done, and absent everywhere
  //         else" signal was configured and confirmed — never guessed) }
  // Deliberately conservative: status is "Not applicable" only when the caller has
  // positively confirmed that signal (e.g. an EDC "sample not done" flag); otherwise
  // the engine only ever distinguishes Yes/No, which is honest given what it can
  // actually know without that flag configured.
  function computeStatusAndQuery(opts) {
    const { present = [], fieldResults = [], expectedFindings = [], infoNotes = [], duplicate = false, mergeFlags = [], notApplicable = false } = opts;
    const queries = [];
    let blocking = false;
    present.forEach((p) => { if (!p.present) { queries.push(`Missing in ${p.label}`); blocking = true; } });
    fieldResults.forEach((f) => {
      if (f.status === "mismatch") { queries.push(`${f.label} mismatch`); blocking = true; }
    });
    expectedFindings.forEach((msg) => { queries.push(msg); blocking = true; });
    // Informational notes (e.g. "Not yet due") are worth surfacing in the query text but,
    // unlike a genuine gap, don't on their own turn a clean record into a "No".
    infoNotes.forEach((msg) => queries.push(msg));
    if (duplicate) { queries.push("Duplicate key on at least one source — verify manually"); blocking = true; }

    let status;
    if (notApplicable) status = "Not applicable";
    else status = blocking ? "No" : "Yes";

    const mergeFlagText = mergeFlags
      .map((f) => f.keyLabel ? `${f.stage}: ${f.method} (${f.keyLabel})` : `${f.stage}: ${f.method}`)
      .join("; ");

    return { status, queryText: queries.join("; "), mergeFlagText };
  }

  // ---------- expected-sample reconciliation ----------
  // sources: [{ label, rows, cols }], one entry per source being checked for presence.
  //   cols: { subjectCol, cohortCol, visitCol, periodCol, timepointCol, sampleTypeCol }
  //   — cohortCol/periodCol/timepointCol are optional per source; pass "" or omit to skip
  //     that dimension for that source. A sample counts as found if it's present in ANY
  //     of the given sources (union, not intersection) — checking two or three sources at
  //     once is meant to replace running this three times and cross-referencing by hand.
  //     Each source may use its own column names; subject identity across sources is
  //     matched after alphanumeric-normalization (case/punctuation-insensitive), same as
  //     every other comparison in this tool, so "1001" and "Subj-1001" still collide if
  //     that's genuinely the same subject, but a real identifier scheme difference is not
  //     solved here — see README.
  //   A dimension (cohort/period/timepoint) is only enforced against the plan if at least
  //     one of the given sources actually maps a column for it; if none do, every plan
  //     value for that dimension is treated as a wildcard rather than compared against an
  //     unconditionally-blank actual value — otherwise turning a dimension off would make
  //     every plan row that uses it silently fail for every subject.
  // plan: [{ cohort, visit, period, timepoint, sampleType, required, order }]
  //   — cohort/period/timepoint are optional per row. A blank value in a plan row for any
  //     of these means "applies regardless" (wildcard), so a flat plan with none of them set
  //     behaves exactly like the original single-schedule check. A plan row with a cohort set
  //     only applies to subjects whose resolved cohort matches it — cohort may be a single
  //     value or a comma/semicolon-separated list ("Cohort A, Cohort B") to cover more than
  //     one cohort without a duplicate row per cohort; a plan row with period/timepoint set
  //     only matches actual records that also carry that period/timepoint. "order" is optional
  //     and purely ordinal (see below) — leave it blank to keep today's exact behavior.
  // aliases: [{ dimension, raw, canonical }] — optional per-dimension value crosswalk applied
  //     to the *actual data* (never the plan) before comparison, independent of which source
  //     a record came from. Needed because visit/timepoint/cohort naming is realistically
  //     inconsistent across vendors/EDC — see README. Comparison itself uses alphanumeric-
  //     normalized matching (case/punctuation-insensitive) on top of any alias substitution,
  //     so cosmetic differences ("PRE-DOSE" vs "Pre Dose") resolve on their own, while genuine
  //     vocabulary differences ("2H POST" vs "2hr Post-Dose") need an explicit alias to
  //     resolve — the tool deliberately does not guess at those.
  function expectedSampleCheck(sources, plan, aliases) {
    const norm = normAlnumUpper;
    function resolve(dimension, rawValue) {
      const v = rawValue === undefined || rawValue === null ? "" : String(rawValue).trim();
      if (!v || !aliases || !aliases.length) return v;
      const hit = aliases.find((al) => al.dimension === dimension && norm(al.raw) === norm(v));
      return hit ? hit.canonical : v;
    }

    const active = (sources || []).filter((s) => s && s.rows && s.rows.length && s.cols && s.cols.subjectCol);
    const cohortActive = active.some((s) => s.cols.cohortCol);
    const periodActive = active.some((s) => s.cols.periodCol);
    const timepointActive = active.some((s) => s.cols.timepointCol);

    const bySubject = new Map();
    active.forEach((src) => {
      src.rows.forEach((r) => {
        const subjRaw = r[src.cols.subjectCol];
        if (subjRaw === undefined || subjRaw === null || String(subjRaw).trim() === "") return;
        const display = String(subjRaw).trim();
        const key = norm(display);
        if (!bySubject.has(key)) bySubject.set(key, { subject: display, cohort: "", records: [] });
        const entry = bySubject.get(key);
        const cohortVal = src.cols.cohortCol ? resolve("cohort", r[src.cols.cohortCol]) : "";
        if (cohortVal && !entry.cohort) entry.cohort = cohortVal;
        entry.records.push({
          visit: resolve("visit", src.cols.visitCol ? r[src.cols.visitCol] : ""),
          period: src.cols.periodCol ? resolve("period", r[src.cols.periodCol]) : "",
          timepoint: src.cols.timepointCol ? resolve("timepoint", r[src.cols.timepointCol]) : "",
          sampleType: resolve("sampleType", src.cols.sampleTypeCol ? r[src.cols.sampleTypeCol] : ""),
          source: src.label || "",
        });
      });
    });

    function dimMatch(planVal, actualVal, dimensionActive) {
      if (!dimensionActive) return true; // not mapped by any checked source — never penalize
      if (planVal === undefined || planVal === null || String(planVal).trim() === "") return true; // wildcard
      return norm(planVal) === norm(actualVal || "");
    }
    function planCohortList(p) {
      if (!p.cohort || String(p.cohort).trim() === "") return [];
      return String(p.cohort).split(/[,;]/).map((s) => s.trim()).filter(Boolean);
    }
    function planAppliesToCohort(p, cohort) {
      const list = planCohortList(p);
      if (!list.length) return true; // applies to all cohorts
      if (!cohort) return false; // plan row is cohort-specific; subject's cohort is unknown — can't confirm, so skip rather than falsely flag
      // A comma/semicolon-separated list ("Cohort A, Cohort B") applies to any cohort it
      // names — lets one row cover several cohorts instead of needing a duplicate row per cohort.
      return list.some((c) => norm(c) === norm(cohort));
    }
    function recordSatisfies(rec, p) {
      return dimMatch(p.visit, rec.visit, true) && dimMatch(p.period, rec.period, periodActive) &&
        dimMatch(p.timepoint, rec.timepoint, timepointActive) && dimMatch(p.sampleType, rec.sampleType, true);
    }

    // Optional ordinal visit sequencing: a plan row can carry a numeric "order" (e.g.
    // Screening=1, WEEK 4=2, WEEK 8=3) so a required sample that's missing only because
    // the subject hasn't reached that visit yet can be told apart from a genuine gap.
    // This is deliberately opt-in and backward compatible — a plan with no order values
    // (the default) behaves exactly as before. It's also deliberately an ordinal proxy,
    // not real schedule-date timing: it can tell "visit order N hasn't happened for this
    // subject at all yet" from "subject has already passed visit order N", but it CANNOT
    // tell "hasn't reached it yet because the study is still ongoing" apart from "dropped
    // out / stopped before reaching it" — both look identical (no records at or past that
    // order) under this heuristic. True calendar-date-aware timing (comparing a subject's
    // own schedule against a data cut-off date) is a separate, larger, still-deferred item.
    const visitOrderMap = new Map();
    (plan || []).forEach((p) => {
      const v = p.visit !== undefined && p.visit !== null ? String(p.visit).trim() : "";
      const raw = p.order;
      if (!v || raw === undefined || raw === null || String(raw).trim() === "") return;
      const num = Number(raw);
      if (Number.isNaN(num)) return;
      const key = norm(v);
      if (!visitOrderMap.has(key)) visitOrderMap.set(key, num);
    });
    function orderOfVisit(v) {
      const key = norm(v || "");
      return visitOrderMap.has(key) ? visitOrderMap.get(key) : undefined;
    }

    const subjectKeys = [...bySubject.keys()];
    const findings = [];
    for (const key of subjectKeys) {
      const { subject, cohort, records } = bySubject.get(key);
      const applicable = plan.filter((p) => planAppliesToCohort(p, cohort));

      let maxOrderReached; // undefined = no order-mapped visit seen for this subject at all
      records.forEach((rec) => {
        const o = orderOfVisit(rec.visit);
        if (o !== undefined && (maxOrderReached === undefined || o > maxOrderReached)) maxOrderReached = o;
      });

      applicable.forEach((p) => {
        const required = (p.required || "Y").toUpperCase();
        if (required === "N") return;
        const found = records.some((rec) => recordSatisfies(rec, p));
        if (!found) {
          const planOrder = (p.order !== undefined && p.order !== null && String(p.order).trim() !== "") ? Number(p.order) : NaN;
          const notYetDue = !Number.isNaN(planOrder) && maxOrderReached !== undefined && planOrder > maxOrderReached;
          findings.push({
            subject, cohort: cohort || "", visit: p.visit || "(any)",
            period: p.period || "", timepoint: p.timepoint || "", sampleType: p.sampleType || "(any)",
            severity: notYetDue ? "INFO" : (required === "Y" ? "ERROR" : required === "W" ? "WARNING" : "INFO"),
            issue: notYetDue ? "Not yet due" : "Expected sample not found",
          });
        }
      });

      const flagged = new Set();
      records.forEach((rec) => {
        const combo = [rec.visit, rec.period, rec.timepoint, rec.sampleType].map(norm).join("|");
        if (flagged.has(combo)) return;
        const covered = applicable.some((p) => recordSatisfies(rec, p));
        if (!covered) {
          flagged.add(combo);
          findings.push({
            subject, cohort: cohort || "", visit: rec.visit || "", period: rec.period || "",
            timepoint: rec.timepoint || "", sampleType: rec.sampleType || "",
            severity: "INFO", issue: "Unexpected — not in sample plan",
          });
        }
      });
    }

    const rollup = new Map();
    for (const f of findings) {
      if (f.issue !== "Expected sample not found") continue;
      const k = [f.cohort, f.visit, f.period, f.timepoint, f.sampleType].join("|");
      rollup.set(k, (rollup.get(k) || 0) + 1);
    }

    return {
      subjectCount: subjectKeys.length,
      findings,
      rollup: [...rollup.entries()].map(([k, count]) => {
        const [cohort, visit, period, timepoint, sampleType] = k.split("|");
        return { cohort, visit, period, timepoint, sampleType, subjectsMissing: count };
      }),
    };
  }

  // ---------- P21-style multi-sheet report (Overview / Rules / Issues / Issue Details / Datasets) ----------
  // Mirrors the structure of a Pinnacle 21 Enterprise validation report, so a reconciliation
  // report reads natively to anyone who already works with P21 conformance reports:
  //   - Rules: a glossary (Rule ID, message, description) — independent of whether a rule
  //     actually fired, same as P21's own Rules sheet.
  //   - Issues: one row per (dataset, rule, message) combination that fired, with an
  //     "affected" count — the aggregated rollup layer.
  //   - Issue Details: one row per individual occurrence, with the specific record identity
  //     and values involved — the fully expanded drill-down layer.
  //   - Datasets: per-dataset issue counts by severity, with a total row.
  //   - Overview: headline counts for a dashboard-style summary sheet.
  //
  // Severity is mapped onto P21's own two-axis vocabulary — Impact (business severity:
  // Reject/Medium/Low) and Type (validation classification: Error/Warning/Notice) — via a
  // fixed, documented rule: ERROR -> Reject/Error, WARNING -> Medium/Warning, INFO ->
  // Low/Notice. This is an editorial mapping introduced specifically for this report, not a
  // pre-existing severity axis in the underlying engine (missing/mismatch/duplicate have
  // never carried a graded severity before now) — see README for the reasoning. "High" is
  // never used, since the engine only has three severity levels to map from, not four.
  const RECON_RULES = [
    { id: "RX0001", message: "Missing from a source", description: "A sample record was found in at least one checked source but not in another, with no counterpart on that side to compare against." },
    { id: "RX0002", message: "Field value mismatch", description: "A cross-checked field (e.g. sex, date of birth, collection date/time) disagrees between the two sides of a merge for an otherwise-matched sample." },
    { id: "RX0003", message: "Duplicate key", description: "The same key value (accession number, or composite key) was used for more than one record on at least one side of a merge." },
    { id: "RX0004", message: "Expected sample not found", description: "A sample required by the sample plan for this subject's cohort/visit/timepoint was not found in any checked source." },
    { id: "RX0005", message: "Sample not yet due", description: "A required sample is absent, but the subject has not yet reached that visit's position in the plan's optional visit-order sequence. An ordinal approximation, not calendar-date-aware — see README's known limitations." },
    { id: "RX0006", message: "Unexpected sample (not in plan)", description: "A sample record exists for a subject/visit/sample-type combination that is not represented in the sample plan at all." },
  ];

  function impactTypeFor(severity) {
    if (severity === "ERROR") return { impact: "Reject", type: "Error" };
    if (severity === "WARNING") return { impact: "Medium", type: "Warning" };
    return { impact: "Low", type: "Notice" };
  }

  // finalRecords: the unified per-sample records (as pushed by index.html's recomputeFinalRecords),
  //   each expected to carry { identity, status, present, fieldResults, duplicate }. A record
  //   whose overall status is "Not applicable" (confirmed not-done) is deliberately skipped —
  //   its raw present/duplicate flags may still look like problems, but it isn't one.
  // expectedFindings: the raw findings array from expectedSampleCheck (not the per-record
  //   fold-in), so a subject-level gap that has no row of its own in finalRecords is still
  //   represented exactly once, not duplicated across every other record that subject touches.
  function buildP21StyleReport(opts) {
    const { finalRecords = [], expectedFindings = [], sourceLabels = {}, generatedAt, analystName = "" } = opts || {};
    const details = [];

    finalRecords.forEach((rec) => {
      if (rec.status === "Not applicable") return;
      (rec.present || []).forEach((p) => {
        if (!p.present) {
          details.push({ dataset: p.label, record: rec.identity || "", variables: "", values: "", ruleId: "RX0001", message: "Missing from a source", severity: "ERROR" });
        }
      });
      (rec.fieldResults || []).forEach((f) => {
        if (f.status === "mismatch") {
          details.push({ dataset: "Field mapping", record: rec.identity || "", variables: f.label || "", values: "", ruleId: "RX0002", message: `${f.label} mismatch`, severity: "WARNING" });
        }
      });
      if (rec.duplicate) {
        details.push({ dataset: "Merge key", record: rec.identity || "", variables: "", values: "", ruleId: "RX0003", message: "Duplicate key", severity: "WARNING" });
      }
    });

    (expectedFindings || []).forEach((f) => {
      const ruleId = f.issue === "Expected sample not found" ? "RX0004"
        : f.issue === "Not yet due" ? "RX0005"
        : f.issue === "Unexpected — not in sample plan" ? "RX0006"
        : null;
      if (!ruleId) return;
      details.push({
        dataset: "Expected Sample Plan", record: f.subject || "",
        variables: "Cohort, Visit, Period, Timepoint, Sample Type",
        values: [f.cohort, f.visit, f.period, f.timepoint, f.sampleType].filter(Boolean).join(", "),
        ruleId, message: f.issue, severity: f.severity,
      });
    });

    details.forEach((d) => { const it = impactTypeFor(d.severity); d.impact = it.impact; d.type = it.type; });

    // ---- Issues: aggregated by (dataset, rule, message), with an Affected count ----
    const issueMap = new Map();
    details.forEach((d) => {
      const key = [d.dataset, d.ruleId, d.message].join("||");
      if (!issueMap.has(key)) issueMap.set(key, { dataset: d.dataset, ruleId: d.ruleId, message: d.message, impact: d.impact, type: d.type, affected: 0 });
      issueMap.get(key).affected += 1;
    });
    const issues = [...issueMap.values()].sort((a, b) => a.ruleId.localeCompare(b.ruleId) || a.dataset.localeCompare(b.dataset));

    // ---- Datasets: per-dataset issue counts by severity, plus a total row ----
    const datasetMap = new Map();
    details.forEach((d) => {
      if (!datasetMap.has(d.dataset)) datasetMap.set(d.dataset, { dataset: d.dataset, total: 0, reject: 0, medium: 0, low: 0 });
      const entry = datasetMap.get(d.dataset);
      entry.total += 1;
      if (d.impact === "Reject") entry.reject += 1;
      else if (d.impact === "Medium") entry.medium += 1;
      else entry.low += 1;
    });
    const datasets = [...datasetMap.values()];
    const datasetTotals = datasets.reduce((acc, d) => ({
      total: acc.total + d.total, reject: acc.reject + d.reject, medium: acc.medium + d.medium, low: acc.low + d.low,
    }), { total: 0, reject: 0, medium: 0, low: 0 });

    // ---- Overview: headline counts for a dashboard-style summary ----
    const byImpact = { Reject: 0, Medium: 0, Low: 0 };
    const byType = { Error: 0, Warning: 0, Notice: 0 };
    details.forEach((d) => { byImpact[d.impact] = (byImpact[d.impact] || 0) + 1; byType[d.type] = (byType[d.type] || 0) + 1; });
    const statusCounts = { Yes: 0, No: 0, "Not applicable": 0 };
    finalRecords.forEach((r) => { statusCounts[r.status] = (statusCounts[r.status] || 0) + 1; });

    return {
      overview: {
        generatedAt: generatedAt || new Date().toISOString(),
        analystName: analystName || "",
        sources: sourceLabels,
        totalSamples: finalRecords.length,
        statusCounts,
        totalIssues: details.length,
        byImpact, byType,
      },
      rules: RECON_RULES,
      issues,
      issueDetails: details,
      datasets,
      datasetTotals,
    };
  }

  // ============================================================================
  // Configuration workbook (tabular twin of config.schema.json / buildConfigExport())
  // ============================================================================
  // The JSON export/import (index.html's buildConfigExport/applyImportedConfig) is the
  // canonical, documented format (config.schema.json). This is a second, purely cosmetic
  // serialization of the exact same data as a multi-sheet spreadsheet, for people who'd
  // rather open and edit a table of columns than hand-edit JSON. Both directions are pure
  // data transforms — no DOM, no file I/O — so index.html only has to read/write the actual
  // .xlsx bytes (via the SheetJS library already loaded for the P21-style report) and can
  // feed the result straight into the existing applyImportedConfig(), sharing all of its
  // validation/apply logic rather than duplicating it for a second file format.
  //
  // buildConfigWorkbookSheets(cfg) -> { order: [sheetName, ...], sheets: { sheetName: rows } }
  //   rows is an array of arrays, header row first — exactly what a sheet-writing library
  //   (or a human reading the array in a test) expects.
  // parseConfigWorkbookSheets(sheets) -> cfg, where sheets is { sheetName: rows } (rows as
  //   read back from a spreadsheet: header row first, blank trailing rows already acceptable
  //   since blank rows are filtered out here). Returns the same shape buildConfigExport()
  //   produces, so it can be passed straight to applyImportedConfig().
  const CONFIG_SHEET_ORDER = ["Overview", "Merge Keys", "Field Mappings", "Expected Sample Sources", "Sample Plan", "Value Aliases"];
  const CONFIG_NORM_VARIANTS = ["trim-upper", "alnum-upper", "alnum-upper-no-leading-zeros"];

  function cfgCellStr(v) {
    if (v === undefined || v === null) return "";
    return String(v).trim();
  }
  function cfgYN(b) {
    return b ? "Y" : "N";
  }
  // Blank means "unspecified" (callers decide the default); anything else is Y/yes/true/1 => true.
  function cfgTruthy(v) {
    const s = cfgCellStr(v).toLowerCase();
    return s === "y" || s === "yes" || s === "true" || s === "1";
  }
  function cfgNormVariant(v) {
    const s = cfgCellStr(v);
    return CONFIG_NORM_VARIANTS.includes(s) ? s : "trim-upper";
  }

  function buildConfigWorkbookSheets(cfg) {
    cfg = cfg || {};
    const sl = cfg.sourceLabels || {};
    const m1 = cfg.merge1 || {};
    const m2 = cfg.merge2 || null;
    const es = cfg.expectedSample || {};
    const srcs = es.sources || {};

    const overview = [
      ["Setting", "Value"],
      ["Schema version", cfg.schemaVersion !== undefined ? cfg.schemaVersion : 1],
      ["Generated at", cfg.generatedAt || ""],
      ["Source A label", sl.A || ""],
      ["Source B label", sl.B || ""],
      ["Source C label", sl.C || ""],
      ["Has Stage 2 merge (Source C)?", cfgYN(!!m2)],
      ["Merge 2 not-done column", m2 ? (m2.notDoneCol || "") : ""],
      ["Merge 2 not-done value", m2 ? (m2.notDoneValue || "Y") : ""],
    ];

    const mergeKeys = [["Stage", "Role", "Label", "Column (Left)", "Column (Right)", "Normalization"]];
    if (m1.primaryKey) {
      mergeKeys.push(["1", "Primary", "Primary Key", m1.primaryKey.colA || "", m1.primaryKey.colB || "", m1.primaryKey.normVariant || "trim-upper"]);
    }
    ((m1.fallbackKey && m1.fallbackKey.components) || []).forEach((c, i) => {
      mergeKeys.push(["1", "Fallback", c.label || `Key ${i + 1}`, c.colA || "", c.colB || "", c.normVariant || "trim-upper"]);
    });
    if (m2) {
      ((m2.primaryKey && m2.primaryKey.components) || []).forEach((c, i) => {
        mergeKeys.push(["2", "Primary", c.label || `Key ${i + 1}`, c.colA || "", c.colB || "", c.normVariant || "trim-upper"]);
      });
      ((m2.fallbackKey && m2.fallbackKey.components) || []).forEach((c, i) => {
        mergeKeys.push(["2", "Fallback", c.label || `Key ${i + 1}`, c.colA || "", c.colB || "", c.normVariant || "trim-upper"]);
      });
    }

    const fieldMappings = [["Stage", "Include", "Label", "Column (Left)", "Column (Right)", "Type", "Tolerance (days, or minutes for Time)"]];
    (cfg.fieldMappings || []).forEach((f) => {
      fieldMappings.push(["1", cfgYN(f.include !== false), f.label || "", f.colA || "", f.colB || "", f.type || "exact", f.toleranceDays || 0]);
    });
    (cfg.fieldMappings2 || []).forEach((f) => {
      fieldMappings.push(["2", cfgYN(f.include !== false), f.label || "", f.colA || "", f.colB || "", f.type || "exact", f.toleranceDays || 0]);
    });

    const expSources = [["Source", "Enabled", "Subject Column", "Visit Column", "Sample Type Column", "Cohort Column", "Period Column", "Timepoint Column"]];
    ["A", "B", "C"].forEach((k) => {
      const s = srcs[k] || {};
      expSources.push([k, cfgYN(!!s.enabled), s.subjectCol || "", s.visitCol || "", s.sampleTypeCol || "", s.cohortCol || "", s.periodCol || "", s.timepointCol || ""]);
    });

    const samplePlan = [["Cohort", "Visit", "Period", "Timepoint", "Sample Type", "Required (Y/W/O/N)", "Order"]];
    (es.samplePlan || []).forEach((p) => {
      samplePlan.push([p.cohort || "", p.visit || "", p.period || "", p.timepoint || "", p.sampleType || "", p.required || "Y", p.order || ""]);
    });

    const valueAliases = [["Dimension", "Raw Value", "Canonical Value"]];
    (es.valueAliases || []).forEach((a) => {
      valueAliases.push([a.dimension || "", a.raw || "", a.canonical || ""]);
    });

    return {
      order: CONFIG_SHEET_ORDER.slice(),
      sheets: {
        "Overview": overview,
        "Merge Keys": mergeKeys,
        "Field Mappings": fieldMappings,
        "Expected Sample Sources": expSources,
        "Sample Plan": samplePlan,
        "Value Aliases": valueAliases,
      },
    };
  }

  function cfgSheetRows(sheets, name) {
    const rows = (sheets && sheets[name]) || [];
    if (!rows.length) return [];
    return rows.slice(1).filter((r) => r && r.some((c) => cfgCellStr(c) !== ""));
  }

  function parseConfigWorkbookSheets(sheets) {
    sheets = sheets || {};

    const overviewRows = cfgSheetRows(sheets, "Overview");
    const ov = {};
    overviewRows.forEach((r) => { ov[cfgCellStr(r[0]).toLowerCase()] = r[1]; });
    const schemaVersionRaw = ov["schema version"];
    const schemaVersion = cfgCellStr(schemaVersionRaw) === "" ? 1 : Number(schemaVersionRaw);
    const generatedAt = cfgCellStr(ov["generated at"]);
    const sourceLabels = { A: cfgCellStr(ov["source a label"]), B: cfgCellStr(ov["source b label"]), C: cfgCellStr(ov["source c label"]) };
    const hasMerge2 = cfgTruthy(ov["has stage 2 merge (source c)?"]);
    const notDoneCol = cfgCellStr(ov["merge 2 not-done column"]);
    const notDoneValue = cfgCellStr(ov["merge 2 not-done value"]) || "Y";

    const keyRows = cfgSheetRows(sheets, "Merge Keys");
    function keyComponent(r) {
      return { label: cfgCellStr(r[2]) || "Key", colA: cfgCellStr(r[3]), colB: cfgCellStr(r[4]), normVariant: cfgNormVariant(r[5]) };
    }
    const stage1Primary = keyRows.find((r) => cfgCellStr(r[0]) === "1" && /primary/i.test(cfgCellStr(r[1])));
    const stage1Fallback = keyRows.filter((r) => cfgCellStr(r[0]) === "1" && /fallback/i.test(cfgCellStr(r[1]))).map(keyComponent);
    const stage2Primary = keyRows.filter((r) => cfgCellStr(r[0]) === "2" && /primary/i.test(cfgCellStr(r[1]))).map(keyComponent);
    const stage2Fallback = keyRows.filter((r) => cfgCellStr(r[0]) === "2" && /fallback/i.test(cfgCellStr(r[1]))).map(keyComponent);

    const merge1 = {
      primaryKey: stage1Primary
        ? { colA: cfgCellStr(stage1Primary[3]), colB: cfgCellStr(stage1Primary[4]), normVariant: cfgNormVariant(stage1Primary[5]) }
        : { colA: "", colB: "" },
      fallbackKey: { components: stage1Fallback },
    };
    const merge2 = hasMerge2 ? {
      primaryKey: { components: stage2Primary },
      fallbackKey: { components: stage2Fallback },
      notDoneCol, notDoneValue,
    } : null;

    const fmRows = cfgSheetRows(sheets, "Field Mappings");
    function fieldMappingRow(r) {
      return {
        include: cfgCellStr(r[1]) === "" ? true : cfgTruthy(r[1]),
        label: cfgCellStr(r[2]), colA: cfgCellStr(r[3]), colB: cfgCellStr(r[4]),
        type: cfgCellStr(r[5]) || "exact", toleranceDays: Number(r[6]) || 0,
      };
    }
    const fieldMappings = fmRows.filter((r) => cfgCellStr(r[0]) === "1").map(fieldMappingRow);
    const fieldMappings2 = fmRows.filter((r) => cfgCellStr(r[0]) === "2").map(fieldMappingRow);

    const esRows = cfgSheetRows(sheets, "Expected Sample Sources");
    const blankExpSource = () => ({ enabled: false, subjectCol: "", visitCol: "", sampleTypeCol: "", cohortCol: "", periodCol: "", timepointCol: "" });
    const sources = { A: blankExpSource(), B: blankExpSource(), C: blankExpSource() };
    esRows.forEach((r) => {
      const k = cfgCellStr(r[0]).toUpperCase();
      if (!sources[k]) return;
      sources[k] = {
        enabled: cfgTruthy(r[1]), subjectCol: cfgCellStr(r[2]), visitCol: cfgCellStr(r[3]), sampleTypeCol: cfgCellStr(r[4]),
        cohortCol: cfgCellStr(r[5]), periodCol: cfgCellStr(r[6]), timepointCol: cfgCellStr(r[7]),
      };
    });

    const spRows = cfgSheetRows(sheets, "Sample Plan");
    const samplePlan = spRows.map((r) => ({
      cohort: cfgCellStr(r[0]), visit: cfgCellStr(r[1]), period: cfgCellStr(r[2]), timepoint: cfgCellStr(r[3]),
      sampleType: cfgCellStr(r[4]), required: cfgCellStr(r[5]) || "Y", order: cfgCellStr(r[6]),
    }));

    const vaRows = cfgSheetRows(sheets, "Value Aliases");
    const valueAliases = vaRows.map((r) => ({ dimension: cfgCellStr(r[0]), raw: cfgCellStr(r[1]), canonical: cfgCellStr(r[2]) }));

    return {
      schemaVersion, generatedAt, sourceLabels, merge1, merge2,
      fieldMappings, fieldMappings2,
      expectedSample: { sources, samplePlan, valueAliases },
    };
  }

  const P21Recon = {
    normTrimUpper, normAlnumUpper, normAlnumUpperNoLeadingZeros,
    categoryForHeader, profileColumn, profileFile, computeOverlap,
    suggestKeys, reconcile, expectedSampleCheck, compareField,
    parseCalendarDate, calendarDateToEpochDay, containsMatch,
    parseDateTime, parseTimeOfDay, dateTimeToEpochMinutes,
    keyHealthCheck, flattenStageResult, computeStatusAndQuery,
    buildP21StyleReport,
    buildConfigWorkbookSheets, parseConfigWorkbookSheets,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = P21Recon;
  else root.P21Recon = P21Recon;
})(typeof window !== "undefined" ? window : globalThis);
