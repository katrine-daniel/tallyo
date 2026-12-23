# Tallyo

Small-business accounting for UK companies and their advisers, running entirely in the browser.

**Live demo: https://katrine-daniel.github.io/tallyo/**

Tallyo is a demonstration app. Everything is fictional and stays in your browser (IndexedDB). There are no live bank, payment, payroll or HMRC connections: those integrations sit behind interfaces with "Demo" implementations and are labelled as such in the UI.

## Trying it

Open the live link. On first visit Tallyo builds a fictional company, Harbourlight Studio Ltd, with 12 months of trading. Then pick a role:

| Role | Can do |
| --- | --- |
| Owner | Everything, including users, billing and period locks |
| Accountant | All accounting, VAT, payroll, locks and year end |
| Bookkeeper | Sales, purchases, bank, journals and VAT preparation |
| Sales | Quotes, invoices, contacts and projects |
| Read-only | View everything and run reports |

No password is ever asked for. **Reset demo data** on the sign-in screen or under Settings → Backup & data rebuilds the demo company. **Start a new company** runs the full setup wizard on an empty set of books.

## Features

**Setup wizard**: company details and industry; financial year and conversion date; VAT registration, scheme and return frequency; UK default chart of accounts or CSV import; bank accounts; opening balances (trial balance entry); invoice branding, logo, payment terms and numbering; contacts and products CSV import; users and roles; then a progress checklist.

**Beginner**
- Dashboard: bank balances, six-month cash flow, overdue invoices, bills due, profit this year, to-do list
- Contacts (customers and suppliers) with history and balances
- Products and services, including stock-tracked goods
- Sales invoices with PDF download, preview and a demo email send
- Bills, expenses with receipt upload (stored in the browser), expense claims and reimbursement

**Intermediate**
- Quotes (accept, decline, convert to invoice), credit notes, supplier credits, purchase orders (convert to bill)
- Recurring invoices and bills
- Bank statement CSV import with column mapping and duplicate detection, plus a demo bank feed
- Reconciliation: match one or more existing entries, pay outstanding invoices or bills, create and split transactions, transfers between accounts, undo
- Bank rules that suggest coding for matching statement lines
- Manual journals with optional VAT per line and auto-reversal
- Reports: Profit and loss, Balance sheet, Trial balance, General ledger, Cash flow statement, Aged receivables, Aged payables, Budget vs actual. Period comparison, drill-down from any figure to the ledger and the source journal, CSV and PDF export.

**Professional**
- VAT return boxes 1 to 9 with the transactions behind each figure and simulated filing to a demo gateway; filing locks VAT-coded transactions in the period
- Multi-currency invoices and bills with realised exchange gains and losses
- Fixed asset register with straight-line or reducing-balance depreciation and disposals
- Inventory with weighted average cost and automatic cost of goods sold
- Projects with time tracking, profitability and invoicing of unbilled time
- Budgets with monthly figures, optionally filled from last year
- Demo payroll (simplified PAYE, NI and pension) posting to the ledger, with liability payments
- Audit log, period lock date, year-end close
- Multi-company switcher, accountant practice view across all companies, mock subscription plans

**Interface**: Beginner and Professional modes (hide or show advanced menus; data is unchanged), responsive from 360px, light and dark themes, global search (`/` or `Ctrl+K`), quick-create (`n` then `i`, `q`, `b`, `e`, `c` or `j`), go-to shortcuts (`g` then `d`, `i`, `b`, `k`, `r`, ...), `?` for help. JSON backup and restore.

## Accounting rules

- True double entry: every journal is validated before it is written. A journal with debits not equal to credits, fewer than two lines, a non-integer amount, a line with both a debit and a credit, or an archived account is rejected.
- Money is stored as integer pence. VAT is calculated per line and rounded half away from zero.
- Posted journals and their lines are immutable, enforced at the database layer. Corrections are made with reversing journals (void, amend and undo all post reversals).
- Every report is calculated from journal lines only. Outstanding balances on invoices and bills are derived from control-account lines, never stored.
- Posting on or before the lock date is blocked, as is posting VAT-coded lines into a filed VAT period.
- VAT rates live in a table with effective dates, so a rate change applies from its start date.
- The demo company is built through the same posting services as entries made in the UI.

These are checked by tests: trial balance debits equal credits; assets equal liabilities plus equity on every month end; aged receivables and payables equal their control accounts; the reconciled bank balance equals the statement; the VAT return equals its transactions; part payments, credit notes, voids, rounding, foreign exchange and stock costing behave correctly.

## Running locally

Requires Node 20 or later.

```bash
npm install
npm run dev        # http://localhost:5173/tallyo/
npm test           # unit tests (Vitest)
npm run build      # type check and production build into dist/
npm run preview    # serve dist on http://localhost:4173/tallyo/
npx playwright install chromium
npm run e2e        # end-to-end tests against the preview server
```

To run the end-to-end tests with a browser already on your machine, set `PW_CHANNEL=chrome` or `PW_CHANNEL=msedge`.

## Architecture

- **Stack**: Vite, React 18, TypeScript (strict), Tailwind CSS, Dexie (IndexedDB) with live queries, React Router `HashRouter` so deep links work on static hosting, jsPDF for documents and report export.
- **Storage**: one IndexedDB database per company (`tallyo_co_<id>`) plus a small meta database listing companies. Everything is client-side; there is no server.
- **Ledger engine** (`src/ledger`): `postJournal` is the only way to write to the ledger. It validates, numbers, writes and audits each journal. Pure report functions (`reports.ts`) turn journal lines into statements. VAT rates and line calculations live in `vat.ts`; the UK default chart in `coa.ts`.
- **Services** (`src/services`): documents, payments and allocations, banking and reconciliation, accounting (expenses, manual journals, VAT, lock dates, year end), fixed assets, inventory, payroll, recurring and projects. Each runs inside a database transaction and posts through the engine.
- **Providers** (`src/services/providers.ts`): interfaces for bank feeds, exchange rates, VAT filing, email and billing, each with a Demo implementation only.
- **Seed** (`src/seed/demo.ts`): a deterministic generator that replays a year of trading month by month through the services.
- **UI** (`src/pages`, `src/ui`): pages per area, a small component kit, and a permissions matrix per role (`src/state/session.ts`).
- **Tests**: `tests/unit` (Vitest with fake-indexeddb) covers the engine, every workflow and the seed invariants; `tests/e2e` (Playwright) drives the built app on desktop and mobile.
- **Deployment**: `.github/workflows/deploy.yml` type checks, runs unit and end-to-end tests, builds and publishes `dist` to GitHub Pages using the GitHub Actions Pages source.

## Limitations

- Cash accounting and flat-rate VAT schemes can be selected and are recorded, but returns are calculated on the standard (accrual) basis.
- Bank accounts are in GBP only; foreign-currency documents are settled in GBP.
- Payroll uses simplified, illustrative thresholds on a non-cumulative monthly basis. It is not suitable for paying anyone.
- Overpayments and prepayments on account are not supported; payments are limited to the amount outstanding.
- Data lives only in the browser where it was created. Use backups to move it.

All names, companies, addresses and numbers in the demo are fictional.
