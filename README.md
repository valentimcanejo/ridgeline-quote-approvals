# Ridgeline Quote Approvals

## Repository

https://github.com/valentimcanejo/ridgeline-quote-approvals

## How to Run

Requires Node.js 22.13+ (uses the built-in `node:sqlite`) and Python 3.9+ for the mock stock API.

```bash
npm install

# 1. Mock stock API (terminal 1). Default: 10% of requests fail with 503, which exercises the retries.
#    Set MOCK_FAILURE_RATE=0 for a run without failures.
python data-pack/mock_stock_api.py

# 2. Process the 10 sample drafts at the fixed time 2026-10-12T09:30:00-05:00
#    -> writes outputs/routing_results.json and stores quotes + audit log in var/app.db
npm run process-samples
#    other evaluation time:  npm run process-samples -- --now 2026-10-13T09:30:00-05:00

# 3. Review API on http://127.0.0.1:3000 (terminal 2)
npm start

# 4. Tests (no server or mock needed)
npm test
```

Settings come from environment variables or a local `.env` (names in `.env.example`; all have local defaults).
`process-samples` is idempotent: drafts already in `var/app.db` are not re-routed. Delete `var/` to start over.

Example review flow (the caller is identified by `x-user-id`, see Reliability > Roles):

```bash
curl -H "x-user-id: U01" "http://127.0.0.1:3000/quotes?mine=true"            # what is waiting for U01
curl -X POST -H "x-user-id: S02" -H "content-type: application/json" -d '{}' \
     http://127.0.0.1:3000/quotes/DQ-24102/approve                           # specialist first -> pending_approver
curl -X POST -H "x-user-id: U01" -H "content-type: application/json" -d '{"comment":"ok"}' \
     http://127.0.0.1:3000/quotes/DQ-24102/approve                           # routed manager -> approved
curl -H "x-user-id: U01" http://127.0.0.1:3000/quotes/DQ-24102               # quote + approvals + audit trail
```

| Endpoint | Purpose |
|---|---|
| `GET /quotes?state=&mine=true` | List quotes; `mine` = waiting for the caller |
| `GET /quotes/:id` | Quote, routing detail, approvals, audit trail |
| `POST /quotes/:id/approve` | Body `{comment?, acknowledge_flags?}` |
| `POST /quotes/:id/reject` | Body `{comment}` (reason required) |
| `PATCH /quotes/:id` | Edit: stub, returns 501 with how an edit would reprice and reroute |
| `GET /audit?draft_id=` | Audit log |

## Approach

**Pipeline** (`src/service/processDrafts.ts`), per draft, in arrival order:

1. **Duplicate check** (`domain/duplicates.ts`): same `rfq_id` and same lines (part, quantity, unit; order ignored) as a draft received in the last 24 h. A duplicate gets `status: duplicate`, `duplicate_of`, and no approval request.
2. **Pricing** (`domain/pricing.ts`), from the reporting export only: the customer's contract price if valid today (inclusive dates, Central time), otherwise list price; an expired contract falls back to list and is flagged. The proposed discount applies on top. Money is computed in integer cents; the net is rounded once.
3. **Stock** (`stock/stockClient.ts`): one batched call per draft to the stock API, with timeout and retries.
4. **Specialist review flags** (`domain/flags.ts`): confidence below 0.85, expired contract, part not in stock API, out of stock in all warehouses, stock reading older than 24 h, reporting export older than 36 h, stock unavailable after retries. Flags never block routing.
5. **Routing** (`domain/routing.ts`, `domain/approvers.ts`): effective discount = 1 - net / list total. The first matching tier wins: VP over 25%; regional manager for the customer's region over 15% or at $25,000+; otherwise specialist only. If the approver is out of office, follow `backup_approver_id` (chain, loop guard, depth limit); if nobody is available the quote stays waiting and is flagged, never auto-approved.
6. **Store and audit** (`store/`): quotes, approvals and an append-only audit log in SQLite.

**Review** (`service/reviewService.ts`): `pending_specialist` -> the assigned specialist approves (must acknowledge any flags) -> `approved` if specialist-only, else `pending_approver` -> only the routed approver approves -> `approved`. Either stage can reject, with a reason. Every quote is signed off by a person; `approved` means cleared to send, and sending is outside this service.

**Where the rules live:** `config/approval_rules.json`: tiers, thresholds, regional matching, confidence and staleness limits, backup behaviour, duplicate window and match fields. It is validated at startup (`config/rules.ts`, zod); an invalid file stops the service instead of misrouting. Code holds no thresholds. A test changes a threshold in config and shows routing follow.

**Sample result** (`outputs/routing_results.json`): specialist only: DQ-24101, 24105, 24108. Regional manager: DQ-24102, 24107 (West, U01), DQ-24106, 24109 (Central; U02 is out, so backup U04). VP: DQ-24103, 24104 (U05). DQ-24110 is a duplicate of DQ-24102.

**Stubbed** (and what production would do):

| Stub | Production |
|---|---|
| `x-user-id` header auth | SSO (OIDC/SAML via Ridgeline's IdP); user and role from a verified token |
| CSV snapshot of the reporting DB | Read-only DB user on the reporting replica, same `ReportingRepository` interface |
| Python mock stock API | Ridgeline IT's stock API through the internal gateway |
| SQLite | Postgres (same schema), audit also streamed to immutable storage |
| Quote editing (`PATCH` -> 501) | Save a revision with before/after values, rerun pricing, stock and routing, void earlier approvals, back to `pending_specialist` |
| No notifications or UI | Teams/email notification with a link to a review screen |
| Unassigned quote waits with a flag | Reassign endpoint and SLA-based escalation |
| Drafts from a JSON file | Queue or HTTPS endpoint from the extraction service, keyed by `draft_id` |

**The decision that matters most:** route on the *effective* discount against list price, not on the discount the extraction team proposed. Contract prices are already a discount, so DQ-24103 proposes 22% (regional manager) but actually gives away 26.22%, which needs the VP. DQ-24107 proposes 12% but gives 15.38%, which needs a manager. Routing on the proposed number would let those quotes skip the approval the policy requires. The calculation is exact (integer cents) so an exact 15% stays at 15% and is not pushed over the threshold by float rounding.

## Reliability

- **Stock API retries:** every call has a timeout (default 2 s). Network errors, timeouts, 429 and 5xx are retried up to 3 times with exponential backoff and jitter, waiting at least the API's `retry_after_seconds`. Each retry is logged. Other 4xx and malformed responses are not retried.
- **Stock unavailable:** when retries run out, the quote gets a quote-level flag (`line: null`, "stock unavailable after 4 attempts ...") and is still priced and routed. It is not blocked and stock is not guessed. Tested with a fake server and end to end with the mock stopped.
- **Stale data:** a stock reading older than 24 h flags the line (DQ-24104, DQ-24109). A reporting export older than 36 h flags the quote ("confirm prices"); the sample export is 31.5 h old, within the limit. Freshness is measured against the `NOW` parameter, not the system clock.
- **Bad data:** reporting rows, drafts, stock responses and the rules file are validated with zod. A broken export fails loudly with file and row. A part missing from the reporting DB is flagged and left out of the totals.
- **Duplicates:** detected by `rfq_id` + line set within 24 h, also against drafts stored by earlier runs. A duplicate creates no approval request.
- **Double approvals and lost quotes:** ingestion is idempotent by `draft_id`, so re-running never creates a second request. A decision only applies if the quote's state and version are unchanged since it was read, and `approvals` allows one decision per stage. The state change, approval and audit row are committed in one transaction, so a double approval is a 409 and nothing is half-written. Production: the extraction service delivers drafts through a queue (at least once) with `draft_id` as the idempotency key, plus a reconciliation job that every RFQ has a quote.
- **Roles:** only the assigned specialist can act on a quote in `pending_specialist`, and only the routed approver (backup already applied) in `pending_approver`. Managers cannot skip the specialist, other regions' managers are refused, and an out-of-office approver cannot approve what went to their backup. Unknown users get 401, wrong users 403. Refused attempts are written to the audit log.
- **Audit:** every action records who, what, when, state before and after, and details (approver chain, acknowledged flags, comments). The table is append-only, enforced by database triggers.
- **Read-only:** no SAP client exists. The reporting module only reads, and a test fingerprints the data pack before and after a full run.

Tests: `npm test`. 103 tests, including every tier and its boundaries, backup approver and chain, duplicates, stock retries and outage, roles, audit, and a golden test of the full sample output.

## Production

```mermaid
flowchart LR
  subgraph RL["Ridgeline network"]
    SAP[("SAP on-prem<br/>system of record")]
    RDB[("Reporting DB<br/>nightly export")]
    STOCK["Stock API<br/>hourly snapshot"]
    IDP["Identity provider<br/>SSO"]
    SAP -- "nightly export" --> RDB
  end

  EXT["RFQ extraction service<br/>(other team)"] -- "draft quotes<br/>key = draft_id" --> Q[["Queue"]]
  Q --> SVC["Quote approval service<br/>containers, 2+ replicas"]
  SVC -- "read-only DB user" --> RDB
  SVC -- "GET + retries" --> STOCK
  SVC <--> PG[("Postgres<br/>quotes, approvals, audit")]
  PG -- "audit stream" --> ARC[("Immutable audit archive")]
  RULES[("Approval rules<br/>versioned config")] -- "validated, hot reload" --> SVC
  UI["Review UI + Teams/email<br/>specialists, managers, VP"] -- "SSO token" --> SVC
  IDP --> UI
  SVC -- "metrics, logs, traces" --> MON["Monitoring + alerts"]
  SVC -. "no credentials, no network route" .-x SAP
```

**Deployment and connections**
- Containers in Ridgeline's cloud tenant or on-prem Kubernetes, at least 2 replicas, behind the internal gateway; Postgres as the store.
- The reporting DB is reached through a private link with a read-only database user. The stock API goes through the internal API gateway.
- No SAP writes: the service holds no SAP credentials and network policy blocks SAP hosts. Approved quotes go out through the sales team's existing channel; entering the order in SAP stays a manual step.

**Monitoring**
- **Time from draft to approval** (p50 and p90, by tier and region) against the 4–6 h baseline, plus time spent in each stage.
- Queue size and oldest waiting quote per approver; quotes with no available approver; SLA breaches.
- Stock API error, retry and "unavailable" rates; age of stock readings and of the reporting export (alert when over 36 h).
- Flag rates (low confidence, stale data), duplicate rate, rejection rate by tier, refused approval attempts, API errors.

**Changing approval rules without a release**
- Rules live in versioned config (a table or config service), not code. Sales ops edits them in an admin screen; a second person approves the change.
- Each change is validated against the schema and dry-run against last week's quotes to show which would route differently, before it goes live. The service reloads it without a deploy.
- Every routed quote records the rules version it used, so the audit shows which policy applied. Out-of-office dates come from the HR or calendar feed rather than the nightly export.

**With two more weeks**
- Review UI and Teams/email notifications with one-click approve; SSO in place of the header.
- The edit flow (revision, reprice, reroute, void approvals) and reassignment with SLA-based escalation to backups.
- Postgres, queue intake with an outbox, rules versions stored on quotes, admin screen with dry-run.
- A circuit breaker and short-lived cache for the stock API; flag quantities above available stock and suggest replacements for discontinued parts.
- Pilot with one region, then compare draft-to-approval time against the baseline.
