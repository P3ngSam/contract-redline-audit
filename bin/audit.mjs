#!/usr/bin/env node
/**
 * contract-redline-audit — Zero-dependency local CLI contract risk checker.
 * Audits freelance SOWs, NDAs, and leases (.txt / .md) for 12 common red-flag
 * clauses, 6 positive protections, and extracted key terms, and outputs either
 * a terminal summary, JSON report, or HTML/formula-safe Markdown redline memo.
 *
 * Deterministic clause-pattern checklist — NOT legal advice.
 * Runs 100% offline with zero network calls and zero uploads.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BROWSER_UI_URL = 'https://localstatement.p3ngsam.com/contract-check/';
export const DISCLAIMER = 'Deterministic clause-pattern checklist — NOT legal advice.';

const MIN_SUBSTANTIVE_CHARS = 30;
const MAX_KEY_TERM_ITEMS = 15;

export const CLAUSE_DETECTORS_META = Object.freeze([
  { id: 'ip_assignment_no_carveout', category: 'IP & Ownership', severity: 'high' },
  { id: 'liability_uncapped_or_missing', category: 'Liability', severity: 'high' },
  { id: 'indemnification_onesided', category: 'Indemnification', severity: 'high' },
  { id: 'auto_renewal_notice_trap', category: 'Term & Renewal', severity: 'medium' },
  { id: 'non_compete', category: 'Restrictive Covenants', severity: 'high' },
  { id: 'non_solicitation', category: 'Restrictive Covenants', severity: 'medium' },
  { id: 'payment_terms_trap', category: 'Payment Terms', severity: 'medium' },
  { id: 'termination_no_cure', category: 'Termination', severity: 'high' },
  { id: 'confidentiality_perpetual_or_missing_carveouts', category: 'Confidentiality', severity: 'medium' },
  { id: 'arbitration_venue_waiver', category: 'Dispute Resolution', severity: 'medium' },
  { id: 'unilateral_amendment', category: 'Modification', severity: 'high' },
  { id: 'exclusivity_fulltime', category: 'Independence', severity: 'medium' },
]);

export const POSITIVE_CHECKS_META = Object.freeze([
  { id: 'prior_ip_carveout', category: 'IP & Ownership' },
  { id: 'explicit_liability_cap', category: 'Liability' },
  { id: 'reasonable_payment_terms', category: 'Payment Terms' },
  { id: 'cure_period', category: 'Termination' },
  { id: 'mutual_confidentiality', category: 'Confidentiality' },
  { id: 'written_amendment_required', category: 'Modification' },
]);

/**
 * Normalize raw contract input into indexed lines with optional page locators.
 */
function buildLineIndex(rawText, suppliedPages = null) {
  const entries = [];
  if (Array.isArray(suppliedPages) && suppliedPages.length) {
    let globalLine = 0;
    for (const page of suppliedPages) {
      const pNum = page.pageNum || 1;
      const lines = Array.isArray(page.lines)
        ? page.lines
        : String(page.text || '').replace(/\r\n?/g, '\n').split('\n');
      for (let i = 0; i < lines.length; i++) {
        globalLine += 1;
        entries.push({
          text: lines[i],
          globalLine,
          pageNum: pNum,
          pageLine: i + 1,
          locator: `Page ${pNum}, Line ${i + 1}`,
        });
      }
    }
    return { entries, pageCount: suppliedPages.length };
  }

  const normalized = String(rawText || '').replace(/\r\n?/g, '\n');
  const pageChunks = normalized.split('\f');
  const hasFormFeed = pageChunks.length > 1;
  let globalLine = 0;

  pageChunks.forEach((chunk, pIdx) => {
    const lines = chunk.split('\n');
    lines.forEach((line, lIdx) => {
      globalLine += 1;
      entries.push({
        text: line,
        globalLine,
        pageNum: pIdx + 1,
        pageLine: lIdx + 1,
        locator: hasFormFeed ? `Page ${pIdx + 1}, Line ${lIdx + 1}` : `Line ${globalLine}`,
      });
    });
  });

  return { entries, pageCount: pageChunks.length };
}

/**
 * Build a flat string plus offset map so regex matches map cleanly to exact line/page locators.
 */
function buildSearchableDoc(entries) {
  const offsets = [];
  const parts = [];
  let cursor = 0;
  for (const e of entries) {
    offsets.push({ start: cursor, end: cursor + e.text.length, entry: e });
    parts.push(e.text);
    cursor += e.text.length + 1;
  }
  return { text: parts.join('\n'), offsets };
}

function locateOffset(offsets, index) {
  if (!offsets.length) return 'Line 1';
  const clamped = Math.max(0, index);
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const item = offsets[mid];
    if (clamped < item.start) hi = mid - 1;
    else if (clamped > item.end) lo = mid + 1;
    else return item.entry.locator;
  }
  const fallback = offsets[Math.min(offsets.length - 1, Math.max(0, lo))];
  return fallback.entry.locator;
}

function extractExcerpt(fullText, matchIndex, matchLen, maxLen = 240) {
  const padBefore = 50;
  const padAfter = 140;
  let start = Math.max(0, matchIndex - padBefore);
  let end = Math.min(fullText.length, matchIndex + matchLen + padAfter);

  if (start > 0) {
    const nl = fullText.lastIndexOf('\n', matchIndex);
    if (nl >= start) start = nl + 1;
    else {
      const sp = fullText.indexOf(' ', start);
      if (sp > -1 && sp < matchIndex) start = sp + 1;
    }
  }
  if (end < fullText.length) {
    const nl = fullText.indexOf('\n', matchIndex + matchLen);
    if (nl > -1 && nl <= end) end = nl;
    else {
      const sp = fullText.lastIndexOf(' ', end);
      if (sp > matchIndex + matchLen) end = sp;
    }
  }

  let excerpt = fullText.slice(start, end).replace(/\s+/g, ' ').trim();
  if (excerpt.length > maxLen) {
    excerpt = `${excerpt.slice(0, maxLen - 1).trimEnd()}…`;
  }
  return excerpt;
}

function findFirstMatch(text, regex) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  return re.exec(text);
}

function findAllMatches(text, regex, maxHits = 20) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  const hits = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    hits.push(m);
    if (m[0].length === 0) re.lastIndex += 1;
    if (hits.length >= maxHits) break;
  }
  return hits;
}

function sentenceAround(text, index, len) {
  const back = text.lastIndexOf('.', index);
  const backNl = text.lastIndexOf('\n', index);
  const start = Math.max(0, Math.max(back, backNl) + 1);
  const fwd = text.indexOf('.', index + len);
  const fwdNl = text.indexOf('\n', index + len);
  const candidates = [fwd, fwdNl].filter((v) => v >= 0);
  const end = candidates.length ? Math.min(...candidates) + 1 : text.length;
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

function detectDocType(text) {
  const sample = text.slice(0, 1500).toLowerCase();
  if (
    /(?:non[\s-]?disclosure\s+agreement|\bnda\b|mutual\s+confidentiality)/.test(sample) &&
    !/(?:statement\s+of\s+work|\bsow\b|lease\s+agreement|landlord|tenant)/.test(sample)
  ) {
    return 'NDA';
  }
  if (/(?:lease\s+agreement|commercial\s+lease|residential\s+lease|\blandlord\b|\btenant\b|\bless(?:or|ee)\b)/.test(sample)) {
    return 'Lease';
  }
  if (/(?:statement\s+of\s+work|\bsow\b|independent\s+contractor|freelance|consulting\s+agreement|master\s+services\s+agreement|\bmsa\b)/.test(sample)) {
    return 'SOW / Services Agreement';
  }
  if (/(?:subscription\s+agreement|terms\s+of\s+service|software\s+as\s+a\s+service|\bsaas\b|order\s+form)/.test(sample)) {
    return 'SaaS / Vendor Agreement';
  }
  return 'General Contract';
}

function isSubstantiveCommercialDoc(text) {
  return /\b(?:fees?|compensation|invoice|payment|deliverables?|services?|statement\s+of\s+work|retainer|rent|lease|subscription|purchase\s+order|sow|msa)\b/i.test(text);
}

function uniqueCapped(arr, max = MAX_KEY_TERM_ITEMS) {
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const clean = String(item || '').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

export function extractKeyTerms(text) {
  const amounts = uniqueCapped(
    findAllMatches(
      text,
      /(?:(?:USD|EUR|GBP|CAD|AUD|[$£€])\s?\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\b\d{1,3}(?:,\d{3})+(?:\.\d{2})?\s?(?:USD|EUR|GBP|dollars)\b)/gi,
      30
    ).map((m) => m[0])
  );

  const paymentTerms = uniqueCapped(
    findAllMatches(
      text,
      /\b(?:Net\s+\d{1,3}|within\s+\d{1,3}\s+(?:calendar\s+|business\s+)?days?\s+(?:of|after|from)\s+(?:receipt\s+of\s+)?(?:an?\s+)?(?:undisputed\s+)?invoice|due\s+upon\s+receipt|pay[\s-]?when[\s-]?paid|pay[\s-]?if[\s-]?paid)\b/gi,
      20
    ).map((m) => m[0])
  );

  const noticeWindows = uniqueCapped(
    findAllMatches(
      text,
      /\b(?:\d{1,3}[\s-]?(?:calendar\s+|business\s+)?days?'?\s+(?:prior\s+(?:written\s+)?(?:notice|to\s+(?:renewal|expiration|termination))|advance\s+notice|written\s+notice|notice|cure(?:\s+period)?|before\s+(?:renewal|expiration|termination))|cure\s+period\s+of\s+\d{1,3}\s+days?)\b/gi,
      20
    ).map((m) => m[0])
  );

  const durations = uniqueCapped(
    findAllMatches(
      text,
      /\b(?:\d{1,2}\s+(?:months?|years?)|(?:one|two|three|five)\s*\(\d\)\s*(?:months?|years?)|perpetual(?:ly)?|in\s+perpetuity|indefinitely)\b/gi,
      20
    ).map((m) => m[0])
  );

  const dates = uniqueCapped(
    findAllMatches(
      text,
      /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4})\b/gi,
      20
    ).map((m) => m[0])
  );

  const percentages = uniqueCapped(
    findAllMatches(text, /\b\d{1,3}(?:\.\d{1,2})?%\s*(?:per\s+month|per\s+annum|APR|interest|late\s+fee|penalty|discount)?\b/gi, 20).map((m) =>
      m[0].trim()
    )
  );

  return { amounts, paymentTerms, noticeWindows, durations, dates, percentages };
}

function runClauseDetectors(text, offsets, docType) {
  const findings = [];
  const positives = [];

  const pushFinding = (def, match, override = {}) => {
    const idx = match ? match.index : 0;
    const len = match ? match[0].length : 0;
    findings.push({
      id: def.id,
      severity: override.severity || def.severity,
      category: def.category,
      title: override.title || def.title,
      whyItMatters: override.whyItMatters || def.whyItMatters,
      matchedExcerpt:
        override.matchedExcerpt != null
          ? override.matchedExcerpt
          : match
            ? extractExcerpt(text, idx, len)
            : '(Clause missing from document)',
      locator: override.locator || (match ? locateOffset(offsets, idx) : 'Document-wide'),
      suggestedRedline: override.suggestedRedline || def.suggestedRedline,
    });
  };

  const pushPositive = (id, category, title, detail, match) => {
    positives.push({
      id,
      category,
      title,
      detail,
      matchedExcerpt: match ? extractExcerpt(text, match.index, match[0].length, 180) : '',
      locator: match ? locateOffset(offsets, match.index) : 'Document-wide',
    });
  };

  // --- Shared carve-out / protection regexes ---
  const priorIpCarveoutRe =
    /(?:retains?\s+(?:all\s+)?(?:right|title|ownership|interest)[^.\n]{0,120}(?:pre[\s-]?existing|background|prior|independently\s+developed)|(?:pre[\s-]?existing|background|prior)\s+(?:ip|intellectual\s+property|materials?|tools?|code|libraries|templates?|technology|works?)[^.\n]{0,80}(?:shall\s+remain|remains?|is\s+excluded|are\s+excluded|carved?\s+out|retained\s+by|belong(?:s)?\s+to\s+(?:contractor|consultant|vendor|developer))|(?:except(?:ing)?|excluding|other\s+than)\s+(?:any\s+)?(?:contractor'?s?\s+|consultant'?s?\s+|vendor'?s?\s+)?(?:pre[\s-]?existing|background|prior)\s+(?:ip|intellectual\s+property|tools?|materials?))/i;
  const priorIpCarveoutMatch = findFirstMatch(text, priorIpCarveoutRe);

  const liabilityCapRe =
    /(?:(?:aggregate|total|cumulative|maximum)\s+(?:liability|damages)[^.\n]{0,130}(?:shall\s+not\s+exceed|limited\s+to|capped\s+at|not\s+to\s+exceed)|limitation\s+of\s+liability[^.\n]{0,200}(?:shall\s+not\s+exceed|limited\s+to|capped\s+at|fees?\s+paid)|(?:each|either)\s+party'?s?\s+(?:total|aggregate|maximum)\s+liability\s+(?:shall\s+not\s+exceed|is\s+limited\s+to|is\s+capped\s+at))/i;
  const liabilityCapMatch = findFirstMatch(text, liabilityCapRe);

  const mutualConfRe =
    /(?:mutual\s+non[\s-]?disclosure|each\s+party\s+(?:may\s+disclose|shall\s+hold|agrees?\s+to\s+hold|shall\s+protect|shall\s+keep)[^.\n]{0,120}confidential|receiving\s+party\s+and\s+disclosing\s+party|obligations?\s+(?:of\s+confidentiality\s+)?(?:are|shall\s+be)\s+mutual)/i;
  const mutualConfMatch = findFirstMatch(text, mutualConfRe);

  const curePeriodRe =
    /(?:(?:\w+\s*\(\d{1,3}\)|\d{1,3})\s*(?:calendar\s+|business\s+)?days?'?\s+(?:written\s+)?(?:notice\s+and\s+)?(?:opportunity\s+to\s+cure|cure\s+period)|fails?\s+to\s+cure[^.\n]{0,60}(?:\w+\s*\(\d{1,3}\)|\d{1,3})\s*(?:calendar\s+|business\s+)?days?|remains?\s+uncured\s+(?:for|after)\s+(?:\w+\s*\(\d{1,3}\)|\d{1,3})\s*(?:calendar\s+|business\s+)?days?|right\s+to\s+cure\s+within\s+(?:\w+\s*\(\d{1,3}\)|\d{1,3})\s*(?:calendar\s+|business\s+)?days?)/i;
  const curePeriodMatch = findFirstMatch(text, curePeriodRe);

  const writtenAmendmentRe =
    /(?:amended|modified|changed|altered|waived)[^.\n]{0,90}(?:only\s+)?(?:in|by\s+a)\s+writing\s+signed\s+by\s+(?:both|all|each)\s+part(?:y|ies)|mutual\s+written\s+(?:agreement|consent|amendment)\s+signed\s+by\s+both\s+parties/i;
  const writtenAmendmentMatch = findFirstMatch(text, writtenAmendmentRe);

  // 1. Unilateral IP assignment / background IP grab
  const explicitBgIpGrabRe =
    /(?:including|encompassing|together\s+with|and\s+all)[^.\n]{0,90}(?:pre[\s-]?existing|background|prior)\s+(?:ip|intellectual\s+property|tools?|code|libraries|frameworks?|materials?|works?|know[\s-]?how)|(?:pre[\s-]?existing|background|prior)\s+(?:ip|intellectual\s+property|tools?|code|materials?|works?|inventions?)[^.\n]{0,120}(?:assign(?:s|ed)?|transfer(?:s|red)?|belong(?:s)?\s+(?:solely|exclusively)\s+to|vest(?:s)?\s+(?:solely|exclusively)\s+in|owned\s+(?:solely|exclusively)\s+by|shall\s+be\s+the\s+(?:sole\s+)?property\s+of)/i;
  const ipAssignRe =
    /(?:work\s+made\s+for\s+hire|works?\s+for\s+hire|hereby\s+(?:irrevocably\s+)?assigns?(?:\s+and\s+transfers?)?|all\s+right,?\s+title,?\s+(?:and\s+)?interest\s+(?:in\s+and\s+to\s+)?(?:all\s+)?(?:deliverables|work\s+product|inventions|intellectual\s+property)|sole\s+and\s+exclusive\s+(?:owner|property)\s+of\s+(?:the\s+)?(?:client|company)|assigns?\s+all\s+(?:intellectual\s+property|inventions|deliverables|developments|discoveries))/i;

  const bgGrabMatch = findFirstMatch(text, explicitBgIpGrabRe);
  const ipAssignMatch = findFirstMatch(text, ipAssignRe);
  if (bgGrabMatch) {
    pushFinding(
      {
        id: 'ip_assignment_no_carveout',
        severity: 'high',
        category: 'IP & Ownership',
        title: 'Background / Pre-Existing IP Grab',
        whyItMatters:
          'This clause transfers your pre-existing tools, code libraries, templates, or prior inventions to the client — potentially blocking you from reusing your own toolkit for other clients.',
        suggestedRedline:
          '"Contractor retains all right, title, and interest in and to any pre-existing tools, code, libraries, templates, methodologies, and know-how developed prior to or independently of this Agreement (Background IP), and grants Client a non-exclusive, perpetual, royalty-free license solely to use any Background IP embedded in the paid Deliverables."',
      },
      bgGrabMatch
    );
  } else if (ipAssignMatch && !priorIpCarveoutMatch) {
    pushFinding(
      {
        id: 'ip_assignment_no_carveout',
        severity: 'high',
        category: 'IP & Ownership',
        title: 'Broad IP Assignment Without Prior-IP Carve-Out',
        whyItMatters:
          'Assigns work product / inventions broadly without carving out your reusable pre-existing IP, frameworks, or open-source utilities — and often assigns rights before payment clears.',
        suggestedRedline:
          '"Upon full payment of applicable fees, Contractor assigns to Client the custom Deliverables created solely for Client under this SOW. Contractor expressly retains ownership of all Background IP, general know-how, and reusable tools, granting Client a non-exclusive license to use any Background IP incorporated into the Deliverables."',
      },
      ipAssignMatch
    );
  } else if (priorIpCarveoutMatch) {
    pushPositive(
      'prior_ip_carveout',
      'IP & Ownership',
      'Prior / Background IP Carve-Out Present',
      'Agreement explicitly protects pre-existing tools, code, or intellectual property from unintentional transfer.',
      priorIpCarveoutMatch
    );
  }

  // 2. Unlimited liability / missing liability cap
  const explicitUnlimitedRe =
    /(?:unlimited\s+liability|liability\s+(?:shall\s+be|is)\s+unlimited|without\s+(?:any\s+)?(?:cap|limit(?:ation)?)\s+(?:on|as\s+to)\s+liability|no\s+(?:monetary\s+)?cap\s+on\s+liability|liable\s+for\s+(?:all|any\s+and\s+all)\s+(?:direct,?\s+)?(?:indirect,?\s+)?(?:incidental,?\s+)?(?:special,?\s+)?(?:punitive,?\s+)?(?:and\s+)?(?:consequential\s+)?damages|waives?\s+any\s+limit(?:ation)?\s+of\s+liability)/i;
  const oneSidedNoLiabilityRe =
    /(?:in\s+no\s+event\s+shall\s+(?:the\s+)?(?:client|company|customer|buyer|landlord)\s+(?:or\s+its\s+affiliates\s+)?be\s+liable)/i;
  const mutualNoConseqRe = /(?:neither\s+party\s+shall\s+be\s+liable\s+for\s+(?:any\s+)?(?:indirect|consequential|incidental|special|punitive))/i;

  const unlimitedMatch = findFirstMatch(text, explicitUnlimitedRe);
  const oneSidedLiabilityMatch = findFirstMatch(text, oneSidedNoLiabilityRe);
  const mutualNoConseqMatch = findFirstMatch(text, mutualNoConseqRe);

  if (unlimitedMatch) {
    pushFinding(
      {
        id: 'liability_uncapped_or_missing',
        severity: 'high',
        category: 'Liability',
        title: 'Unlimited / Uncapped Liability Exposure',
        whyItMatters:
          'Exposes your personal or business assets to uncapped claims — including consequential damages or lost profits far exceeding the contract value.',
        suggestedRedline:
          '"EXCEPT FOR WILLFUL MISCONDUCT OR BREACH OF CONFIDENTIALITY, NEITHER PARTY SHALL BE LIABLE FOR INDIRECT, INCIDENTAL, CONSEQUENTIAL, OR LOST-PROFIT DAMAGES, AND EACH PARTY\'S TOTAL AGGREGATE LIABILITY UNDER THIS AGREEMENT SHALL NOT EXCEED THE FEES PAID OR PAYABLE IN THE TWELVE (12) MONTHS PRECEDING THE CLAIM."',
      },
      unlimitedMatch
    );
  } else if (oneSidedLiabilityMatch && !mutualNoConseqMatch && !liabilityCapMatch) {
    pushFinding(
      {
        id: 'liability_uncapped_or_missing',
        severity: 'high',
        category: 'Liability',
        title: 'One-Sided Liability Shield (No Mutual Cap)',
        whyItMatters: 'Only one party is shielded from liability while your own exposure remains uncapped.',
        suggestedRedline:
          '"Make the limitation of liability mutual: neither party shall be liable for indirect or consequential damages, and each party\'s total liability shall be capped at the fees actually paid under the applicable SOW in the prior 12 months."',
      },
      oneSidedLiabilityMatch
    );
  } else if (!liabilityCapMatch && text.replace(/\s+/g, '').length >= 350 && isSubstantiveCommercialDoc(text) && docType !== 'NDA') {
    pushFinding(
      {
        id: 'liability_uncapped_or_missing',
        severity: 'high',
        category: 'Liability',
        title: 'Missing Overall Liability Cap',
        whyItMatters:
          'Without an explicit aggregate liability cap in a commercial agreement, default statutory damages can far exceed the fees you earned on the engagement.',
        suggestedRedline:
          '"Add a mutual Limitation of Liability section capping each party\'s aggregate liability at 1x the fees paid under this Agreement in the preceding twelve (12) months (excluding willful misconduct or fraud) and waiving consequential/lost-profit damages."',
      },
      null,
      { matchedExcerpt: '(No limitation-of-liability cap detected in this commercial agreement.)', locator: 'Document-wide' }
    );
  } else if (liabilityCapMatch) {
    pushPositive(
      'explicit_liability_cap',
      'Liability',
      'Explicit Liability Cap Detected',
      'Agreement sets an upper boundary on total/aggregate damages.',
      liabilityCapMatch
    );
  }

  // 3. One-sided / uncapped indemnification
  const indemnityRe = /(?:defend,?\s+indemnify,?\s+and\s+hold\s+harmless|indemnify\s+and\s+hold\s+harmless|\bindemnify\b|\bindemnification\b)/i;
  const mutualIndemnityRe =
    /(?:each\s+party\s+(?:agrees?\s+to|shall)\s+(?:defend,?\s+)?indemnify|mutual\s+indemnif|parties?\s+shall\s+indemnify\s+each\s+other|both\s+parties\s+shall\s+indemnify)/i;
  const uncappedIndemnityRe =
    /(?:indemnif(?:y|ication)[^.\n]{0,180}(?:regardless\s+of\s+(?:fault|negligence)|including\s+(?:client|company|landlord)'?s?\s+(?:own\s+)?negligence|without\s+limit|not\s+subject\s+to\s+(?:any\s+)?(?:cap|limitation)))/i;

  const indemnityMatch = findFirstMatch(text, indemnityRe);
  const mutualIndemnityMatch = findFirstMatch(text, mutualIndemnityRe);
  const uncappedIndemnityMatch = findFirstMatch(text, uncappedIndemnityRe);

  if (uncappedIndemnityMatch) {
    pushFinding(
      {
        id: 'indemnification_onesided',
        severity: 'high',
        category: 'Indemnification',
        title: 'Uncapped / Strict Indemnification Obligation',
        whyItMatters:
          "Forces you to pay third-party claims and legal defense fees without limit — potentially even for the counterparty's own negligence or fault.",
        suggestedRedline:
          '"Each party\'s indemnification obligation applies only to third-party claims caused directly by the indemnifying party\'s gross negligence, willful misconduct, or proven IP infringement in original deliverables (excluding Client-supplied materials), requires prompt notice and defense control, and is subject to the overall liability cap."',
      },
      uncappedIndemnityMatch
    );
  } else if (indemnityMatch && !mutualIndemnityMatch) {
    pushFinding(
      {
        id: 'indemnification_onesided',
        severity: 'high',
        category: 'Indemnification',
        title: 'One-Sided Indemnification Clause',
        whyItMatters:
          'Requires only you to indemnify and fund legal defense costs while giving the counterparty no matching obligation for claims caused by their materials, instructions, or platform.',
        suggestedRedline:
          '"Convert indemnification to be mutual, limited to third-party claims caused by the indemnifying party\'s breach, gross negligence, or infringing materials, contingent upon prompt written notice, sole control of defense, and capped under the Limitation of Liability section."',
      },
      indemnityMatch
    );
  }

  // 4. Auto-renewal / short cancellation notice trap
  const autoRenewBodyRe =
    /(?:automatically\s+renew(?:s|ed|al)?|renew(?:s)?\s+automatically|extends?\s+automatically\s+for\s+(?:an?\s+)?(?:additional|successive)|\bevergreen\b)/i;
  const autoRenewHeadingRe = /\bauto[\s-]?renew(?:s|ed|al)?\b/i;
  const autoRenewMatch = findFirstMatch(text, autoRenewBodyRe) || findFirstMatch(text, autoRenewHeadingRe);
  if (autoRenewMatch) {
    const windowText = text.slice(autoRenewMatch.index, Math.min(text.length, autoRenewMatch.index + 260));
    const noticeMatch = windowText.match(/\b(\d{1,3})\s*(?:calendar\s+|business\s+)?days?\b/i);
    const noticeDays = noticeMatch ? Number(noticeMatch[1]) : null;
    const isLongLockin = noticeDays != null && noticeDays >= 60;
    pushFinding(
      {
        id: 'auto_renewal_notice_trap',
        severity: isLongLockin ? 'high' : 'medium',
        category: 'Term & Renewal',
        title: isLongLockin ? `Auto-Renewal With ${noticeDays}-Day Cancellation Trap` : 'Automatic Renewal / Evergreen Lock-In',
        whyItMatters: isLongLockin
          ? `Locks you into another full billing cycle unless you remember to cancel at least ${noticeDays} days in advance, often with no courtesy reminder.`
          : 'The contract renews itself automatically unless you send formal written cancellation inside the opt-out window.',
        suggestedRedline:
          '"This Agreement shall not automatically renew. Any renewal or extension requires written confirmation signed by both parties at least fifteen (15) days prior to expiration (or, if auto-renewal is kept, require 30 days\' advance reminder email and allow cancellation anytime with 15 days\' notice)."',
      },
      autoRenewMatch
    );
  }

  // 5. Broad non-compete / post-termination work lockout
  const nonCompeteRe =
    /(?:non[\s-]?compet(?:e|ition)|covenant\s+not\s+to\s+compete|shall\s+not\s+(?:directly\s+or\s+indirectly\s+)?(?:compet(?:e|ing)|engage\s+in\s+(?:any\s+)?(?:competing|similar)\s+(?:business|work|services?|activity)|provide\s+(?:similar\s+)?services?\s+to\s+(?:any\s+)?competitor)|refrain\s+from\s+(?:competing|engaging\s+in\s+any\s+similar))/i;
  const nonCompeteMatch = findFirstMatch(text, nonCompeteRe);
  if (nonCompeteMatch) {
    pushFinding(
      {
        id: 'non_compete',
        severity: 'high',
        category: 'Restrictive Covenants',
        title: 'Broad Non-Compete / Work Lockout',
        whyItMatters:
          "Restricts your ability to take projects with other clients in the same industry after the engagement ends — severely threatening a freelancer's or agency's livelihood.",
        suggestedRedline:
          '"Delete the non-compete restriction in full. Rely instead on mutual confidentiality protections prohibiting disclosure or misuse of Client\'s Confidential Information."',
      },
      nonCompeteMatch
    );
  }

  // 6. Overbroad non-solicitation
  const nonSolicitRe =
    /(?:non[\s-]?solicit(?:ation)?|shall\s+not\s+(?:directly\s+or\s+indirectly\s+)?(?:solicit|recruit|induce|hire|entice|poach|attempt\s+to\s+(?:solicit|hire))[^.\n]{0,160}(?:employee|contractor|staff|personnel|client|customer|prospect|vendor|supplier))/i;
  const nonSolicitMatch = findFirstMatch(text, nonSolicitRe);
  if (nonSolicitMatch) {
    const sent = sentenceAround(text, nonSolicitMatch.index, nonSolicitMatch[0].length);
    const hasProspects = /prospect|potential\s+(?:client|customer)|indirectly|vendor/i.test(sent);
    const hasLongTerm = /(?:18|24|36)\s*months?|(?:two|three)\s*\(?\d?\)?\s*years?/i.test(sent);
    pushFinding(
      {
        id: 'non_solicitation',
        severity: 'medium',
        category: 'Restrictive Covenants',
        title: hasLongTerm || hasProspects ? 'Overbroad Non-Solicitation Covenant' : 'Non-Solicitation Restriction',
        whyItMatters:
          'Broad restrictions covering prospective clients, vendors, passive hiring from public job boards, or durations over 12 months can accidentally block ordinary business development.',
        suggestedRedline:
          '"Narrow non-solicitation to 12 months post-termination, covering only specific employees with whom the party had direct material contact, and expressly exclude general public job postings and pre-existing or inbound client relationships."',
      },
      nonSolicitMatch
    );
  }

  // 7. Payment terms trap (Net 60/90/120, pay-when-paid, unilateral late fee / fee hike)
  const netTrapRe =
    /(?:\bnet\s*(?:60|75|90|120|150|180)\b|within\s+(?:60|75|90|120|150|180)\s+(?:calendar\s+|business\s+)?days?\s+(?:of|after|from)\s+(?:receipt\s+of\s+)?(?:an?\s+)?(?:undisputed\s+)?invoice)/i;
  const payWhenPaidRe =
    /(?:pay[\s-]?when[\s-]?paid|pay[\s-]?if[\s-]?paid|contingent\s+upon\s+(?:client|company|prime|agency)'?s?\s+receipt\s+of\s+(?:funds|payment)|only\s+(?:after|upon)\s+(?:client|company|agency)\s+receiv(?:es|ing)\s+payment\s+from\s+(?:its|the)\s+(?:end[\s-]?)?client)/i;
  const feeHikeRe =
    /(?:(?:increase|adjust|modify|change)\s+(?:its\s+|the\s+)?(?:fees?|rates?|prices?|charges?|rent)\s+(?:at\s+any\s+time|without\s+(?:prior\s+)?notice|in\s+its\s+sole\s+discretion)|late\s+fee\s+of\s+(?:[2-9]|\d{2,})(?:\.\d+)?%\s*(?:per\s+month|monthly))/i;

  const netTrapMatch = findFirstMatch(text, netTrapRe);
  const payWhenPaidMatch = findFirstMatch(text, payWhenPaidRe);
  const feeHikeMatch = findFirstMatch(text, feeHikeRe);
  const payTrapMatch = payWhenPaidMatch || netTrapMatch || feeHikeMatch;

  if (payTrapMatch) {
    const label = payWhenPaidMatch
      ? '"Pay-When-Paid" Contingent Payment Trap'
      : netTrapMatch
        ? `Extended Payment Delay (${netTrapMatch[0].trim()})`
        : 'Unilateral Fee Hike / Aggressive Late Fee Clause';
    const why = payWhenPaidMatch
      ? 'Makes your payment depend on whether a third party pays your client — shifting their collection risk and bad debt directly onto you.'
      : netTrapMatch
        ? "Stretches cash flow 60–120+ days after delivery, effectively forcing you to finance the client's operations interest-free."
        : 'Allows unilateral rate increases or steep monthly late penalties without mutual sign-off or reasonable notice.';
    pushFinding(
      {
        id: 'payment_terms_trap',
        severity: payWhenPaidMatch ? 'high' : 'medium',
        category: 'Payment Terms',
        title: label,
        whyItMatters: why,
        suggestedRedline:
          '"Payment is independent of Client\'s collection from any third party. Undisputed invoices are due Net 15 or Net 30 from invoice date. Fees are locked for the current term; any rate adjustments require at least 30 days\' written notice prior to renewal. Late balances accrue 1.0% per month (or maximum legal rate, if lower)."',
      },
      payTrapMatch
    );
  } else {
    const goodPayMatch = findFirstMatch(
      text,
      /\b(?:Net\s*(?:10|15|30)|due\s+upon\s+receipt|within\s+(?:10|15|30)\s+(?:calendar\s+|business\s+)?days?\s+of\s+(?:invoice|receipt))\b/i
    );
    if (goodPayMatch) {
      pushPositive(
        'reasonable_payment_terms',
        'Payment Terms',
        'Standard Short Payment Cycle',
        'No Net 60+/pay-when-paid delay detected; invoices follow standard Net 15–30 or receipt terms.',
        goodPayMatch
      );
    }
  }

  // 8. Termination without cure period / no refund or kill-fee
  const immediateTermHits = findAllMatches(
    text,
    /(?:terminate\s+(?:this\s+agreement|any\s+sow)?\s*immediately(?:\s+(?:for\s+any\s+reason|at\s+any\s+time|with\s+or\s+without\s+cause|upon\s+(?:written\s+)?notice))?|termination\s+for\s+convenience[^.\n]{0,90}(?:immediate|effective\s+immediately|without\s+notice)|without\s+(?:a\s+)?(?:cure\s+period|opportunity\s+to\s+cure))/i,
    10
  );
  const badImmediateTerm = immediateTermHits.find((m) => {
    const ctx = text.slice(Math.max(0, m.index - 20), Math.min(text.length, m.index + m[0].length + 110));
    const hasCureInSameClause = /(?:uncured\s+for|fails?\s+to\s+cure|opportunity\s+to\s+cure|after\s+\d{1,3}\s+days?['’]?\s+notice)/i.test(ctx);
    return !hasCureInSameClause;
  });
  const noRefundKillRe =
    /(?:forfeit(?:s|ed|ure)?\s+(?:all\s+)?(?:prepaid|unpaid|deposits?|fees?)|no\s+kill[\s-]?fee|without\s+(?:any\s+)?(?:further\s+)?(?:payment|compensation|refund|obligation)\s+for\s+(?:partial|uncompleted|work\s+in\s+progress)|all\s+fees\s+(?:paid\s+)?are\s+non[\s-]?refundable\s+even\s+if\s+(?:provider|client|company)\s+terminates)/i;
  const noRefundKillMatch = findFirstMatch(text, noRefundKillRe);

  if (badImmediateTerm || noRefundKillMatch) {
    const match = badImmediateTerm || noRefundKillMatch;
    pushFinding(
      {
        id: 'termination_no_cure',
        severity: 'high',
        category: 'Termination',
        title: badImmediateTerm ? 'Immediate Termination Without Cure Period' : 'Termination Without Refund / Work-in-Progress Payment',
        whyItMatters:
          'Allows sudden walk-away termination without a fair notice-and-cure window, or strips compensation for work already performed and non-cancellable commitments.',
        suggestedRedline:
          '"Either party may terminate for material breach only if the breach remains uncured thirty (30) days after written notice describing the breach. Termination for convenience requires thirty (30) days\' prior written notice, and Client shall pay pro-rata for all services performed, approved expenses, and non-cancellable commitments through the effective date (plus pro-rata refund of unearned prepaid fees if Provider terminates early)."',
      },
      match
    );
  } else if (curePeriodMatch) {
    pushPositive(
      'cure_period',
      'Termination',
      'Notice-and-Cure Period Included',
      'Agreement provides an opportunity to cure alleged breaches before termination takes effect.',
      curePeriodMatch
    );
  }

  // 9. Perpetual confidentiality or missing standard carve-outs
  const confPresenceMatch = findFirstMatch(
    text,
    /(?:confidential\s+information|non[\s-]?disclosure|confidentiality\s+obligations?|keep\s+(?:all\s+)?information\s+confidential)/i
  );
  if (confPresenceMatch) {
    const perpHits = findAllMatches(
      text,
      /(?:in\s+perpetuity|perpetual(?:ly)?|indefinitely|forever|never\s+expire|no\s+expiration\s+date)/i,
      10
    );
    const badPerp = perpHits.find((m) => {
      const sent = sentenceAround(text, m.index, m[0].length);
      const isConfContext = /confidential|non[\s-]?disclosure|nda|survive|obligation/i.test(sent);
      const isTradeSecretOnly =
        /trade\s+secrets?[^.\n]{0,90}(?:in\s+perpetuity|indefinitely|so\s+long\s+as\s+it\s+remains)/i.test(sent) ||
        /(?:only|solely)\s+(?:with\s+respect\s+)?to\s+trade\s+secrets?/i.test(sent);
      return isConfContext && !isTradeSecretOnly;
    });

    const carveouts = [
      /(?:publicly\s+(?:available|known)|public\s+domain|generally\s+known)/i.test(text),
      /independently\s+developed/i.test(text),
      /(?:third[\s-]?party|prior\s+possession|already\s+(?:in\s+(?:its\s+)?possession|known))/i.test(text),
      /(?:required\s+by\s+law|court\s+order|subpoena|legally\s+compelled|governmental\s+authority)/i.test(text),
    ];
    const carveoutCount = carveouts.filter(Boolean).length;

    if (badPerp) {
      pushFinding(
        {
          id: 'confidentiality_perpetual_or_missing_carveouts',
          severity: 'medium',
          category: 'Confidentiality',
          title: 'Perpetual / Indefinite Confidentiality Obligation',
          whyItMatters:
            'Keeps general business information restricted forever with no practical end date — increasing compliance tracking burden long after the relationship ends.',
          suggestedRedline:
            '"Confidentiality obligations shall survive for three (3) years following termination (and for actual trade secrets only so long as they remain protected trade secrets under applicable law). Standard exclusions apply for public, prior, third-party, independently developed, and legally compelled disclosures."',
        },
        badPerp
      );
    } else if (carveoutCount < 2 && text.replace(/\s+/g, '').length >= 250) {
      pushFinding(
        {
          id: 'confidentiality_perpetual_or_missing_carveouts',
          severity: 'medium',
          category: 'Confidentiality',
          title: 'Confidentiality Missing Standard Exclusions',
          whyItMatters:
            'Without standard carve-outs (public domain, prior knowledge, independent development, third-party receipt, legally compelled disclosure), you could technically breach the contract by complying with a subpoena or using public facts.',
          suggestedRedline:
            '"Exclude from Confidential Information anything that: (a) is or becomes publicly available without breach, (b) was lawfully known prior to disclosure, (c) is rightfully received from a third party, (d) is independently developed without reference to Confidential Information, or (e) must be disclosed by law or court order with prompt prior notice where permitted."',
        },
        confPresenceMatch
      );
    } else if (mutualConfMatch && carveoutCount >= 2) {
      pushPositive(
        'mutual_confidentiality',
        'Confidentiality',
        'Mutual Confidentiality With Standard Carve-Outs',
        'Protections apply reciprocally and preserve standard legal/public-domain exclusions.',
        mutualConfMatch
      );
    }
  }

  // 10. Mandatory binding arbitration / class-action waiver / distant venue or foreign law
  const arbitrationRe =
    /(?:mandatory\s+binding\s+arbitration|final\s+and\s+binding\s+arbitration|settled\s+(?:solely|exclusively)?\s*by\s+(?:binding\s+)?arbitration|resolved\s+(?:solely|exclusively)?\s*by\s+(?:binding\s+)?arbitration|binding\s+arbitration|AAA\s+(?:commercial\s+)?arbitration|JAMS\s+arbitration|class[\s-]?action\s+waiver|waives?\s+(?:any\s+)?(?:right\s+to\s+(?:a\s+)?)?(?:jury\s+trial|class\s+action|participate\s+in\s+(?:a\s+)?class)|waives?\s+(?:any\s+)?objection\s+to\s+(?:inconvenient\s+forum|forum\s+non\s+conveniens)|exclusive\s+venue\s+in\s+(?:London|Singapore|Cayman|Switzerland|Zurich|Geneva|Hong\s+Kong|England\s+and\s+Wales))/i;
  const arbMatch = findFirstMatch(text, arbitrationRe);
  if (arbMatch) {
    pushFinding(
      {
        id: 'arbitration_venue_waiver',
        severity: 'medium',
        category: 'Dispute Resolution',
        title: 'Mandatory Arbitration / Waiver / Distant Forum Clause',
        whyItMatters:
          'Forces disputes into private arbitration, waives jury/class-action rights, or mandates a distant/foreign venue — making it expensive and impractical to recover smaller unpaid invoices.',
        suggestedRedline:
          '"Replace mandatory arbitration and waivers with standard state or federal courts in a mutually agreed neutral venue (or permit small-claims court filings and allow either party to seek payment of undisputed invoices in its home jurisdiction)."',
      },
      arbMatch
    );
  }

  // 11. Unilateral amendment ("may modify terms at any time without notice")
  const unilateralAmendRe =
    /(?:may\s+(?:modify|amend|update|revise|change)\s+(?:this\s+agreement|these\s+terms?|any\s+(?:provision|policy|term|schedule))[^.\n]{0,90}(?:at\s+any\s+time|without\s+(?:prior\s+)?notice|in\s+its\s+sole\s+discretion)|reserves?\s+the\s+right\s+to\s+(?:modify|amend|update|change|revise)[^.\n]{0,100}(?:at\s+any\s+time|without\s+(?:prior\s+)?notice|in\s+its\s+sole\s+discretion)|continued\s+(?:use|performance|work|services?)\s+(?:shall\s+)?constitutes?\s+(?:your\s+)?acceptance\s+of\s+(?:any|such|the)\s+(?:modified|revised|updated|new)\s+terms?)/i;
  const unilateralAmendMatch = findFirstMatch(text, unilateralAmendRe);
  if (unilateralAmendMatch) {
    pushFinding(
      {
        id: 'unilateral_amendment',
        severity: 'high',
        category: 'Modification',
        title: 'Unilateral Amendment Clause',
        whyItMatters:
          'Lets the other party rewrite pricing, scope, IP, or liability terms mid-contract without your signature — turning a negotiated deal into a moving target.',
        suggestedRedline:
          '"No amendment, modification, or waiver of this Agreement shall be effective unless executed in writing and signed by authorized representatives of both parties."',
      },
      unilateralAmendMatch
    );
  } else if (writtenAmendmentMatch) {
    pushPositive(
      'written_amendment_required',
      'Modification',
      'Signed Written Amendment Required',
      'Prevents unilateral mid-term edits by requiring mutual signed written consent.',
      writtenAmendmentMatch
    );
  }

  // 12. Exclusivity / full-time restriction on independent contractor
  const exclusivityRe =
    /(?:work\s+exclusively\s+for|exclusively\s+for\s+(?:the\s+)?(?:client|company)|on\s+an\s+exclusive\s+basis|devote\s+(?:all|substantially\s+all|full[\s-]?time)\s+(?:of\s+(?:his|her|its|their)\s+)?(?:business|working|professional)?\s*(?:time|hours|efforts)|shall\s+not\s+(?:accept|perform|undertake|provide)\s+(?:any\s+)?(?:other\s+)?(?:employment|work|consulting|services|engagements?)\s+(?:for|to)\s+(?:any\s+)?(?:other|third\s+part(?:y|ies))|prior\s+written\s+(?:consent|approval)\s+(?:before|prior\s+to)\s+(?:accepting|working\s+for|taking\s+on)\s+(?:other|additional)\s+(?:clients?|work|projects?))/i;
  const exclMatch = findFirstMatch(text, exclusivityRe);
  if (exclMatch) {
    pushFinding(
      {
        id: 'exclusivity_fulltime',
        severity: 'medium',
        category: 'Independence',
        title: 'Exclusivity / Full-Time Contractor Restriction',
        whyItMatters:
          'Restricts an independent contractor from serving other clients — cutting off other income and raising employee-misclassification risk without employee benefits.',
        suggestedRedline:
          '"Contractor is an independent contractor and retains the freedom to perform services for other clients during the term, provided such engagements do not use Client\'s Confidential Information or materially interfere with agreed Deliverables."',
      },
      exclMatch
    );
  }

  return { findings, positives };
}

/**
 * Main deterministic analysis entry point.
 * Accepts either raw string or { text, pages, sourceName, docType }.
 */
export function analyzeContract(input, options = {}) {
  const isObj = input && typeof input === 'object' && !Array.isArray(input);
  const rawText = isObj ? String(input.text || '') : String(input || '');
  const suppliedPages = isObj && Array.isArray(input.pages) ? input.pages : null;
  const sourceName = (isObj && input.sourceName) || options.sourceName || 'contract.txt';
  const analyzedAt = options.analyzedAt || new Date().toISOString().slice(0, 10);

  const trimmedNoSpace = rawText.replace(/\s+/g, '');
  const charCount = trimmedNoSpace.length;
  const wordCount = rawText.trim() ? rawText.trim().split(/\s+/).length : 0;

  if (charCount < MIN_SUBSTANTIVE_CHARS) {
    return {
      empty: true,
      sourceName,
      docType: 'General Contract',
      analyzedAt,
      disclaimer: DISCLAIMER,
      browserUi: BROWSER_UI_URL,
      summary: {
        riskLevel: 'EMPTY',
        highCount: 0,
        mediumCount: 0,
        infoCount: 0,
        positiveCount: 0,
        totalFindings: 0,
        wordCount,
        charCount,
        lineCount: 0,
        pageCount: 0,
      },
      findings: [],
      positives: [],
      keyTerms: { amounts: [], paymentTerms: [], noticeWindows: [], durations: [], dates: [], percentages: [] },
      warnings: [
        charCount === 0
          ? 'No contract text provided. Supply a .txt or .md agreement file.'
          : `Text is too short (${charCount} non-space characters). Supply at least ${MIN_SUBSTANTIVE_CHARS} characters of an agreement for clause review.`,
      ],
    };
  }

  const { entries, pageCount } = buildLineIndex(rawText, suppliedPages);
  const { text, offsets } = buildSearchableDoc(entries);
  const docType = (isObj && input.docType) || options.docType || detectDocType(text);
  const { findings, positives } = runClauseDetectors(text, offsets, docType);
  const keyTerms = extractKeyTerms(text);

  const highCount = findings.filter((f) => f.severity === 'high').length;
  const mediumCount = findings.filter((f) => f.severity === 'medium').length;
  const infoCount = findings.filter((f) => f.severity === 'info').length;
  const riskLevel = highCount >= 2 ? 'HIGH' : highCount === 1 || mediumCount >= 2 ? 'MODERATE' : 'LOW';

  return {
    empty: false,
    sourceName,
    docType,
    analyzedAt,
    disclaimer: DISCLAIMER,
    browserUi: BROWSER_UI_URL,
    summary: {
      riskLevel,
      highCount,
      mediumCount,
      infoCount,
      positiveCount: positives.length,
      totalFindings: findings.length,
      wordCount,
      charCount,
      lineCount: entries.length,
      pageCount,
    },
    findings,
    positives,
    keyTerms,
    warnings: isObj && Array.isArray(input.warnings) ? input.warnings.slice() : [],
  };
}

/**
 * Neutralize HTML tags, unsafe URI schemes, newlines, and Markdown control syntax in untrusted text.
 */
export function sanitizeMarkdownText(raw) {
  let s = String(raw ?? '').replace(/\r?\n/g, ' ').replace(/\u0000/g, '').trim();
  // Escape HTML entities first so later entity replacements are not double-escaped
  s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // Neutralize dangerous URI schemes
  s = s.replace(/\b(javascript|vbscript|data)\s*:/gi, '$1&#58;');
  // Escape backticks & markdown link brackets to prevent breaking fences or injecting links
  s = s.replace(/`/g, '\\`').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
  return s;
}

/**
 * Escape Markdown table cells and guard spreadsheet/CSV formula injection (=, +, -, @, tab, CR).
 */
export function sanitizeTableCell(raw) {
  let s = sanitizeMarkdownText(raw).replace(/\|/g, '\\|');
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return s;
}

/**
 * Build a clean, HTML- and formula-injection-safe Markdown redline memo.
 */
export function buildMarkdownRedlineMemo(report, options = {}) {
  const includeFullRedlines = options.includeFullRedlines !== false;
  const s = report?.summary || {};
  const lines = [];

  lines.push(`# Contract Risk Checklist Memo — ${sanitizeMarkdownText(report?.sourceName || 'Contract')}`);
  lines.push('');
  lines.push(`> **DISCLAIMER:** ${DISCLAIMER} Always consult a qualified attorney before signing or sending redlines.`);
  lines.push('');
  lines.push('| Field | Value |');
  lines.push('| --- | --- |');
  lines.push(`| Document Type (Hint) | ${sanitizeTableCell(report?.docType || 'General Contract')} |`);
  lines.push(`| Review Date | ${sanitizeTableCell(report?.analyzedAt || '')} |`);
  lines.push(`| Risk Level (Rule-Based) | **${sanitizeTableCell(s.riskLevel || 'EMPTY')}** |`);
  lines.push(`| Findings Summary | ${Number(s.highCount || 0)} High · ${Number(s.mediumCount || 0)} Medium · ${Number(s.infoCount || 0)} Info |`);
  lines.push(`| Positive Protections | ${Number(s.positiveCount || 0)} detected |`);
  lines.push(`| Document Scope | ${Number(s.wordCount || 0)} words · ${Number(s.lineCount || 0)} lines · ${Number(s.pageCount || 1)} page(s) |`);
  lines.push('');

  if (report?.findings?.length) {
    lines.push('## Flagged Clauses Overview');
    lines.push('');
    lines.push('| # | Severity | Category | Clause | Locator |');
    lines.push('| --- | --- | --- | --- | --- |');
    report.findings.forEach((f, idx) => {
      lines.push(
        `| ${idx + 1} | ${sanitizeTableCell(f.severity.toUpperCase())} | ${sanitizeTableCell(f.category)} | ${sanitizeTableCell(f.title)} | ${sanitizeTableCell(f.locator)} |`
      );
    });
    lines.push('');

    if (includeFullRedlines) {
      lines.push('## Detailed Findings & Plain-English Redline Proposals');
      lines.push('');
      report.findings.forEach((f, idx) => {
        lines.push(`### ${idx + 1}. [${sanitizeMarkdownText(f.severity.toUpperCase())}] ${sanitizeMarkdownText(f.title)}`);
        lines.push(`- **Category:** ${sanitizeMarkdownText(f.category)}`);
        lines.push(`- **Locator:** ${sanitizeMarkdownText(f.locator)}`);
        lines.push(`- **Why It Matters:** ${sanitizeMarkdownText(f.whyItMatters)}`);
        lines.push(`- **Matched Excerpt:** ${sanitizeMarkdownText(f.matchedExcerpt)}`);
        lines.push(`- **Suggested Counter-Proposal:** ${sanitizeMarkdownText(f.suggestedRedline)}`);
        lines.push('');
      });
    }
  } else {
    lines.push('## Flagged Clauses');
    lines.push('');
    lines.push('No high- or medium-risk patterns from the 12-rule checklist matched this text. Always review business terms, schedules, and governing law with qualified counsel.');
    lines.push('');
  }

  if (report?.positives?.length) {
    lines.push('## Positive Protections Detected');
    lines.push('');
    for (const p of report.positives) {
      lines.push(`- **${sanitizeMarkdownText(p.title)}** (${sanitizeMarkdownText(p.locator)}): ${sanitizeMarkdownText(p.detail)}`);
    }
    lines.push('');
  }

  const kt = report?.keyTerms || {};
  const termEntries = [
    ['Amounts / Fees', kt.amounts],
    ['Payment Terms', kt.paymentTerms],
    ['Notice & Cure Windows', kt.noticeWindows],
    ['Durations', kt.durations],
    ['Dates', kt.dates],
    ['Percentages', kt.percentages],
  ].filter(([, list]) => Array.isArray(list) && list.length);

  if (termEntries.length) {
    lines.push('## Extracted Key Terms & Numbers');
    lines.push('');
    for (const [label, list] of termEntries) {
      lines.push(`- **${label}:** ${list.map((v) => sanitizeMarkdownText(v)).join('; ')}`);
    }
    lines.push('');
  }

  lines.push('---');
  lines.push(`*Generated 100% locally by \`contract-redline-audit\` (0 bytes uploaded). Prefer a browser UI that also accepts digital PDFs? Visit ${BROWSER_UI_URL}*`);
  return lines.join('\n');
}

function formatTerminalReport(report) {
  const s = report.summary;
  const out = [];
  out.push(`\n=== ${report.sourceName} [${report.docType}, ${s.wordCount} words, ${s.lineCount} lines] ===`);
  out.push(`Risk Level: ${s.riskLevel} (${s.highCount} High, ${s.mediumCount} Medium, ${s.positiveCount} Positive)`);

  if (report.warnings?.length) {
    out.push('\nWarnings:');
    for (const w of report.warnings) out.push(`  ! ${w}`);
  }

  if (!report.findings.length) {
    out.push('\nFlagged Clauses: None matched the 12-rule checklist.');
  } else {
    out.push('\nFlagged Clauses:');
    report.findings.forEach((f, idx) => {
      out.push(`  ${idx + 1}. [${f.severity.toUpperCase()}] ${f.title} (${f.category} · ${f.locator})`);
      out.push(`     Why: ${f.whyItMatters}`);
      out.push(`     Redline: ${f.suggestedRedline}`);
    });
  }

  if (report.positives.length) {
    out.push('\nPositive Protections:');
    for (const p of report.positives) {
      out.push(`  + ${p.title} (${p.locator}): ${p.detail}`);
    }
  }

  const kt = report.keyTerms;
  const termSummary = [
    ['Amounts', kt.amounts],
    ['Payment Terms', kt.paymentTerms],
    ['Notice Windows', kt.noticeWindows],
    ['Durations', kt.durations],
    ['Dates', kt.dates],
    ['Percentages', kt.percentages],
  ].filter(([, list]) => list.length);

  if (termSummary.length) {
    out.push('\nKey Terms:');
    for (const [label, list] of termSummary) {
      out.push(`  - ${label}: ${list.join('; ')}`);
    }
  }

  out.push(`\nBrowser UI (supports digital PDFs, 0 uploads): ${BROWSER_UI_URL}`);
  out.push(`Disclaimer: ${DISCLAIMER}`);
  return out.join('\n');
}

function printUsage() {
  console.log('Usage: contract-redline-audit [--json | --md] <contract.txt|contract.md> [more...]');
  console.log('Audits contracts locally (0 uploads) against 12 deterministic red-flag clauses + 6 positive checks.');
  console.log('Exit codes: 0 = no high-risk flags, 1 = high-risk flag(s) found, 2 = invalid usage or unreadable input.');
  console.log(`Browser UI (supports digital PDFs): ${BROWSER_UI_URL}`);
  console.log(`Disclaimer: ${DISCLAIMER}`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printUsage();
    process.exit(0);
  }

  let asJson = false;
  let asMd = false;
  const files = [];

  for (const arg of args) {
    if (arg === '--json') asJson = true;
    else if (arg === '--md') asMd = true;
    else if (arg.startsWith('-')) {
      console.error(`Unknown flag: ${arg}`);
      printUsage();
      process.exit(2);
    } else {
      files.push(arg);
    }
  }

  if (!files.length) {
    printUsage();
    process.exit(2);
  }
  if (asJson && asMd) {
    console.error('Choose either --json or --md, not both.');
    process.exit(2);
  }

  let exitCode = 0;
  const reports = [];

  for (const f of files) {
    const abs = path.resolve(f);
    let buf;
    try {
      buf = fs.readFileSync(abs);
    } catch (err) {
      console.error(`Cannot read file "${f}": ${err.message}`);
      process.exit(2);
    }

    if (buf.includes(0) || buf.subarray(0, 5).toString('latin1') === '%PDF-') {
      console.error(
        `"${path.basename(f)}" appears to be a binary/PDF file. This CLI reads plain .txt/.md agreements. ` +
          `For digital PDFs (100% browser-local, 0 uploads), use ${BROWSER_UI_URL}`
      );
      process.exit(2);
    }

    const text = buf.toString('utf8');
    const report = analyzeContract(text, { sourceName: path.basename(f) });
    reports.push(report);
    if (report.summary.highCount > 0) exitCode = 1;
  }

  if (asJson) {
    console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
  } else if (asMd) {
    console.log(reports.map((r) => buildMarkdownRedlineMemo(r)).join('\n\n---\n\n'));
  } else {
    console.log(reports.map((r) => formatTerminalReport(r)).join('\n'));
  }
  process.exit(exitCode);
}

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
})();

if (isDirectRun) main();
