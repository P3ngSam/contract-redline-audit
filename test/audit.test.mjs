import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  analyzeContract,
  buildMarkdownRedlineMemo,
  sanitizeMarkdownText,
  sanitizeTableCell,
  CLAUSE_DETECTORS_META,
  POSITIVE_CHECKS_META,
  BROWSER_UI_URL,
  DISCLAIMER,
} from '../bin/audit.mjs';

const BIN_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'audit.mjs');

const RISKY_SOW = `MASTER SERVICES AGREEMENT & STATEMENT OF WORK #2026-04
Effective Date: January 15, 2027
Client: Meridian Retail Holdings LLC ("Client")
Contractor: Harbor Studio LLC ("Contractor")

1. Scope & Exclusivity.
Contractor will build an analytics dashboard for a fixed retainer of $8,500 per month through December 31, 2027. During the term, Contractor shall work exclusively for Client and must obtain Client's prior written consent before accepting other clients or projects.

2. Payment Terms.
All undisputed invoices are payable Net 90 after receipt of invoice. Notwithstanding the foregoing, payment is contingent upon Client's receipt of funds from its end client (pay-when-paid). Past-due amounts owed by Contractor accrue a late fee of 2.5% per month.

3. Intellectual Property Assignment.
All deliverables, inventions, and work product are deemed work made for hire, and Contractor hereby irrevocably assigns all right, title, and interest to Client, including all pre-existing tools, code libraries, and background IP used or referenced in performing the Services.

4. Term & Auto-Renewal.
Following the initial 12 months, this Agreement will automatically renew for successive 12-month terms unless Contractor sends certified written cancellation notice at least 90 days prior to renewal.

5. Termination.
Client may terminate this Agreement immediately at any time with or without cause and without payment for partial or uncompleted work in progress.

6. Confidentiality.
Contractor shall keep all information confidential in perpetuity and shall not disclose any materials obtained during the engagement.

7. Liability & Indemnification.
Contractor shall have unlimited liability for any and all direct, indirect, incidental, and consequential damages. Contractor agrees to defend, indemnify, and hold harmless Client from any and all claims, regardless of fault or Client's own negligence.

8. Restrictive Covenants.
For 24 months after termination, Contractor shall not compete with Client or engage in any similar business in North America. For 24 months after termination, Contractor shall not directly or indirectly solicit any employee, client, customer, or prospective client of Client.

9. Dispute Resolution & Modification.
Any dispute shall be resolved exclusively by mandatory binding arbitration under AAA commercial rules, and Contractor agrees to a class-action waiver and waives any objection to inconvenient forum in Wilmington, Delaware. Client reserves the right to modify this Agreement and any fee schedule at any time without prior notice, and continued performance constitutes acceptance of the updated terms.`;

const BALANCED_NDA = `MUTUAL NON-DISCLOSURE AGREEMENT
Effective Date: February 1, 2027
Between Northwind Labs Inc. and Meadowbrook Design LLC (collectively, the "Parties").

1. Mutual Confidentiality.
Each party may disclose certain non-public business or technical information to the other party ("Confidential Information"). The obligations of confidentiality shall be mutual: each receiving party shall protect the disclosing party's Confidential Information using at least reasonable care for a period of three (3) years from expiration, except that actual trade secrets remain protected only so long as they qualify as trade secrets under applicable law.

2. Standard Exclusions.
Confidential Information does not include information that: (a) is or becomes publicly available without breach of this Agreement; (b) was lawfully in the receiving party's prior possession; (c) is rightfully received from a third party without restriction; (d) is independently developed without use of Confidential Information; or (e) is required by law or court order to be disclosed, with prompt prior notice where permitted.

3. Intellectual Property.
No license or ownership right in any Intellectual Property is granted or transferred under this Agreement. Each party retains all right, title, and interest in its pre-existing intellectual property and materials.

4. Limitation of Liability.
Neither party shall be liable for any indirect, incidental, or consequential damages, and each party's aggregate liability under this Agreement shall not exceed $50,000.

5. Term, Notice & Amendments.
Either party may terminate for material breach if such breach remains uncured for thirty (30) days after written notice. This Agreement may be amended or modified only in writing signed by both parties and is governed by the laws of the State of California.`;

const BALANCED_SOW_ALL_POSITIVES = `STATEMENT OF WORK
Effective Date: March 1, 2027
Client agrees to pay Contractor $12,000 for consulting services. Invoices are due Net 15 from invoice date.
Contractor retains all right, title, and interest in its pre-existing tools, code libraries, and background IP.
Each party's aggregate liability shall not exceed the fees paid in the prior 12 months.
Either party may terminate for material breach if it remains uncured for thirty (30) days after written notice.
The obligations of confidentiality shall be mutual for 3 years. Confidential Information excludes information that is publicly available, independently developed, lawfully known in prior possession, or required by law.
This Agreement may be amended only in writing signed by both parties.`;

function runCli(args) {
  return spawnSync(process.execPath, [BIN_PATH, ...args], { encoding: 'utf8' });
}

describe('contract-redline-audit deterministic engine', () => {
  it('exposes 12 detectors and 6 positive check definitions', () => {
    assert.equal(CLAUSE_DETECTORS_META.length, 12);
    assert.equal(POSITIVE_CHECKS_META.length, 6);
  });

  it('flags >= 10 (all 12) red flags on a risky freelance SOW', () => {
    const report = analyzeContract(RISKY_SOW, { sourceName: 'risky-sow.md', analyzedAt: '2026-12-23' });
    assert.equal(report.empty, false);
    assert.equal(report.docType, 'SOW / Services Agreement');
    assert.equal(report.summary.riskLevel, 'HIGH');
    assert.ok(report.findings.length >= 10, `Expected >= 10 findings, got ${report.findings.length}`);
    assert.equal(report.findings.length, 12);
    assert.ok(report.summary.highCount >= 2);
    assert.ok(report.keyTerms.amounts.includes('$8,500'));
    assert.ok(report.keyTerms.paymentTerms.some((t) => /net\s*90/i.test(t)));
    assert.ok(report.keyTerms.paymentTerms.some((t) => /pay-when-paid/i.test(t)));
    assert.ok(report.keyTerms.dates.includes('January 15, 2027'));
    assert.ok(report.keyTerms.percentages.some((p) => p.includes('2.5%')));
    assert.equal(report.disclaimer, DISCLAIMER);
    assert.equal(report.browserUi, BROWSER_UI_URL);
  });

  it('evaluates a balanced mutual NDA as LOW with 0 high/medium findings', () => {
    const report = analyzeContract(BALANCED_NDA, { sourceName: 'balanced-nda.txt', analyzedAt: '2026-12-23' });
    assert.equal(report.empty, false);
    assert.equal(report.docType, 'NDA');
    assert.equal(report.summary.riskLevel, 'LOW');
    assert.equal(report.summary.highCount, 0);
    assert.equal(report.summary.mediumCount, 0);
    assert.equal(report.summary.totalFindings, 0);
    assert.ok(report.summary.positiveCount >= 4, `Expected >= 4 positives, got ${report.summary.positiveCount}`);
  });

  it('detects all 6 positive protections in a balanced commercial SOW', () => {
    const report = analyzeContract(BALANCED_SOW_ALL_POSITIVES, { sourceName: 'clean-sow.txt' });
    assert.equal(report.summary.riskLevel, 'LOW');
    assert.equal(report.summary.highCount, 0);
    assert.equal(report.summary.mediumCount, 0);
    assert.equal(report.summary.positiveCount, 6);
  });

  it('neutralizes HTML, URI scheme, Markdown, newline, and spreadsheet formula injection', () => {
    const hostileName = 'evil\n# Forged <script>alert(1)</script> [click](javascript:alert(1)) | col.txt';
    const cleaned = sanitizeMarkdownText(hostileName);
    assert.ok(!cleaned.includes('<script>'));
    assert.ok(cleaned.includes('&lt;script&gt;'));
    assert.ok(!cleaned.includes('\n'));
    assert.ok(!/javascript\s*:/i.test(cleaned));
    assert.ok(cleaned.includes('javascript&#58;'));
    assert.ok(cleaned.includes('\\[click\\]'));

    assert.equal(sanitizeTableCell('=CMD|\'/C calc\'!A0'), "'=CMD\\|'/C calc'!A0");
    assert.equal(sanitizeTableCell('+1+1'), "'+1+1");
    assert.equal(sanitizeTableCell('-2+3'), "'-2+3");
    assert.equal(sanitizeTableCell('@SUM(1,2)'), "'@SUM(1,2)");

    const hostileText = `MASTER SERVICES AGREEMENT
Contractor has unlimited liability for <img src=x onerror=alert(1)> and \`\`\`fenced\`\`\` [link](vbscript:msg) and data:text/html,hi | =SUM(A1:A2).
Fees are =1+1 and Net 90.`;
    const report = analyzeContract(hostileText, { sourceName: hostileName, analyzedAt: '2026-12-23' });
    report.docType = '=HYPERLINK("https://evil.example")';
    const memo = buildMarkdownRedlineMemo(report);

    assert.ok(!memo.includes('<script>alert(1)</script>'));
    assert.ok(!memo.includes('<img src=x'));
    assert.ok(!memo.includes('```fenced```'));
    assert.ok(!/javascript\s*:/i.test(memo));
    assert.ok(!/vbscript\s*:/i.test(memo));
    assert.ok(!/data\s*:/i.test(memo));
    assert.ok(memo.includes("'=HYPERLINK("));
    assert.ok(!memo.includes('\n# Forged'));
    assert.ok(memo.includes(DISCLAIMER));
    assert.ok(memo.includes(BROWSER_UI_URL));
  });
});

describe('contract-redline-audit CLI exit codes & output modes', () => {
  it('returns exit 1 on risky SOW (text, --json, --md) and exit 0 on balanced NDA', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-redline-audit-'));
    try {
      const riskyFile = path.join(tmpDir, 'risky-sow.md');
      const ndaFile = path.join(tmpDir, 'balanced-nda.txt');
      const fakePdf = path.join(tmpDir, 'sample.pdf');
      fs.writeFileSync(riskyFile, RISKY_SOW, 'utf8');
      fs.writeFileSync(ndaFile, BALANCED_NDA, 'utf8');
      fs.writeFileSync(fakePdf, '%PDF-1.4\n%fake binary\n', 'latin1');

      // Default text mode on risky SOW -> exit 1
      const rText = runCli([riskyFile]);
      assert.equal(rText.status, 1, rText.stderr);
      assert.match(rText.stdout, /Risk Level: HIGH/);
      assert.ok(rText.stdout.includes(BROWSER_UI_URL));
      assert.ok(rText.stdout.includes(DISCLAIMER));

      // --json mode on risky SOW -> exit 1 & valid JSON
      const rJson = runCli(['--json', riskyFile]);
      assert.equal(rJson.status, 1, rJson.stderr);
      const parsed = JSON.parse(rJson.stdout);
      assert.equal(parsed.summary.riskLevel, 'HIGH');
      assert.ok(parsed.findings.length >= 10);
      assert.equal(parsed.browserUi, BROWSER_UI_URL);
      assert.equal(parsed.disclaimer, DISCLAIMER);

      // --md mode on risky SOW -> exit 1 & Markdown memo
      const rMd = runCli(['--md', riskyFile]);
      assert.equal(rMd.status, 1, rMd.stderr);
      assert.match(rMd.stdout, /^# Contract Risk Checklist Memo/m);
      assert.match(rMd.stdout, /## Detailed Findings & Plain-English Redline Proposals/);
      assert.ok(rMd.stdout.includes(BROWSER_UI_URL));
      assert.ok(rMd.stdout.includes(DISCLAIMER));

      // Balanced NDA -> exit 0 & LOW
      const nText = runCli([ndaFile]);
      assert.equal(nText.status, 0, nText.stderr);
      assert.match(nText.stdout, /Risk Level: LOW/);
      assert.ok(nText.stdout.includes('0 High, 0 Medium'));
      assert.ok(nText.stdout.includes(BROWSER_UI_URL));
      assert.ok(nText.stdout.includes(DISCLAIMER));

      // Balanced NDA --json -> exit 0
      const nJson = runCli(['--json', ndaFile]);
      assert.equal(nJson.status, 0, nJson.stderr);
      const nParsed = JSON.parse(nJson.stdout);
      assert.equal(nParsed.summary.riskLevel, 'LOW');
      assert.equal(nParsed.summary.highCount, 0);
      assert.equal(nParsed.summary.mediumCount, 0);

      // No args -> exit 2
      const noArgs = runCli([]);
      assert.equal(noArgs.status, 2);

      // Missing file -> exit 2
      const missing = runCli([path.join(tmpDir, 'nope.txt')]);
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /Cannot read file/);

      // PDF binary guard -> exit 2 with browser UI guidance
      const pdfRun = runCli([fakePdf]);
      assert.equal(pdfRun.status, 2);
      assert.ok(pdfRun.stderr.includes(BROWSER_UI_URL));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
