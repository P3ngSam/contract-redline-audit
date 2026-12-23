# contract-redline-audit

Zero-dependency local Node.js 18+ CLI that audits freelance **SOWs**, **MSAs**, **NDAs**, and **leases** (`.txt` / `.md`) against **12 deterministic red-flag clause detectors**, **6 positive protection checks**, and a **key terms extractor** — and outputs a clean terminal summary, JSON report, or HTML/formula-safe Markdown redline memo.

**Zero uploads. Zero AI hallucinations. Zero dependencies. Runs 100% offline.**

> [中文说明](./README.zh-CN.md)

## Quick Start

```bash
# Terminal summary
node bin/audit.mjs contract.md

# HTML- and formula-injection-safe Markdown redline memo
node bin/audit.mjs --md contract.md > redline-memo.md

# Structured JSON output for scripts / CI gates
node bin/audit.mjs --json contract.md
```

Or link globally:

```bash
npm link
contract-redline-audit --md my-sow.txt
```

**Exit codes:**
- `0` — Clean (no high-risk flags triggered)
- `1` — One or more **HIGH**-severity red flags detected
- `2` — Invalid usage, missing file, or binary/PDF input

## What It Checks

### 12 Deterministic Red-Flag Detectors
1. **IP Assignment / Background IP Grab** (`high`) — Work-for-hire or broad assignment missing prior/background IP carve-outs
2. **Unlimited or Missing Liability Cap** (`high`) — Uncapped exposure, one-sided liability shields, or missing caps in commercial agreements
3. **One-Sided / Uncapped Indemnification** (`high`) — Unilateral or strict indemnity covering the counterparty's own negligence
4. **Auto-Renewal / Notice Trap** (`medium` / `high` for >= 60-day lock-in) — Evergreen renewals and long opt-out windows
5. **Broad Non-Compete** (`high`) — Post-termination work lockouts
6. **Overbroad Non-Solicitation** (`medium`) — Restrictions covering prospects, vendors, or long durations
7. **Payment Terms Trap** (`medium` / `high` for pay-when-paid) — Net 60–180 delays, pay-when-paid, unilateral fee hikes, steep late fees
8. **Immediate Termination / No Cure or Kill-Fee** (`high`) — Walk-away termination without cure window or WIP compensation
9. **Perpetual Confidentiality / Missing Carve-Outs** (`medium`) — Indefinite obligations (non-trade-secret) or missing standard exclusions
10. **Mandatory Arbitration / Waivers / Distant Forum** (`medium`) — Binding arbitration, jury/class-action waivers, foreign venues
11. **Unilateral Amendment** (`high`) — "May modify terms at any time without notice"
12. **Exclusivity / Full-Time Contractor Restriction** (`medium`) — Clauses restricting independent contractors from serving other clients

### 6 Positive Protection Checks
- Prior / background IP carve-out
- Explicit liability cap
- Standard short payment cycle (Net 10–30 / due upon receipt)
- Notice-and-cure period
- Mutual confidentiality with standard carve-outs
- Signed written amendment required

### Key Terms Extraction
Extracts dollar/EUR/GBP amounts, payment terms, notice & cure windows, durations, dates, and percentages — so you can sanity-check commercial numbers in seconds.

### Injection-Safe Markdown Memos
Untrusted contract text and filenames are neutralized before Markdown export: HTML tags are entity-escaped, `javascript:` / `vbscript:` / `data:` URI schemes are defused, backticks/brackets/newlines are escaped, table pipes are escaped, and cells starting with `=`, `+`, `-`, or `@` are prefixed with `'` to prevent spreadsheet formula injection.

## Run Tests

```bash
npm test
```

## Prefer a Browser UI That Also Reads Digital PDFs?

Drop `.pdf`, `.txt`, or `.md` agreements locally in your browser (0 bytes uploaded) and export ready-to-send redline memos: [LocalStatement Contract Risk Auditor](https://localstatement.p3ngsam.com/contract-check/).

> **Disclaimer:** Deterministic clause-pattern checklist — **NOT legal advice**. Always consult a qualified attorney before signing or sending redlines.

## License

MIT — Copyright (c) 2026 P3ngSam
