# Privacy Reviewer Agent (Secure by Design)

An AI agent that performs the **Privacy component of a Secure by Design review**. It reads a
codebase (plus optional design documents), builds a personal-data inventory, assesses 15 privacy
controls, records evidence-backed findings, and makes a privacy gate decision.

## What it checks

| ID | Control area |
|---|---|
| PRV-01 | Data inventory & classification |
| PRV-02 | Purpose limitation & data minimisation |
| PRV-03 | Lawful basis, notice & consent |
| PRV-04 | Third-party sharing & processors (incl. LLM providers, bots, analytics) |
| PRV-05 | Cross-border transfer & data residency |
| PRV-06 | Storage protection (encryption, plaintext data in repo/files) |
| PRV-07 | Access control & least privilege |
| PRV-08 | Retention & deletion |
| PRV-09 | Data subject / data principal rights |
| PRV-10 | Logging, telemetry & error handling |
| PRV-11 | De-identification (pseudonymisation, masking, test data) |
| PRV-12 | Privacy by default & user controls |
| PRV-13 | Children's & sensitive-category data |
| PRV-14 | Breach detection & response |
| PRV-15 | AI / automated decision-making |

Findings map to India's DPDP Act 2023 / DPDP Rules 2025, GDPR and ISO/IEC 27701 by default (change
with `--jurisdictions`), and to LINDDUN privacy threat categories.

## Output

- `privacy_review.md`: report for reviewers and approvers (summary, gate, DPIA recommendation,
  data inventory, control table, findings, open questions).
- `privacy_review.json`: the same data, machine-readable, for a tracker or CI.

Gate: `pass` (no critical/high), `pass_with_conditions` (high findings with remediations), `fail`
(any critical, or processing unsafe to release).

## Run it

```bash
pip install -r privacy_review_agent/requirements.txt
```

```bash
export ANTHROPIC_API_KEY=...   # or: ant auth login
```

```bash
python privacy_review_agent/privacy_reviewer.py --target . -v \
  --docs docs/architecture.md docs/data-flow.md \
  --context "Telegram bot for retail investors in India; hosted on AWS ap-south-1" \
  --out privacy_review_output
```

Options: `--jurisdictions`, `--effort low|medium|high|xhigh|max` (default `high`),
`--fail-on fail|conditions` to return exit code 2 in CI.

## How it works

- Agent loop on the Claude Messages API (`claude-opus-5-5`, adaptive thinking, prompt caching).
  Server-side refusal fallbacks (`fallbacks: "default"`) are enabled so a declined turn is retried on
  a fallback model instead of stopping the review.
- Tools are **read-only and sandboxed** to `--target`: `list_files`, `read_file`, `search_code`.
  Path traversal is refused and secret-bearing files (`.env`, `*.pem`, `*.key`, credential JSON, …)
  are listed as `[WITHHELD]` but never read, so secrets are not sent to the API.
- Findings are captured through structured tools (`record_finding`, `finish_review`), not parsed
  from prose, so the reports are consistent.
- The methodology lives in `system_prompt.md`; edit it to add your organisation's controls.

Only the file excerpts the agent chooses to read are sent to the Claude API. Review your
organisation's policy on sending source code to an external AI service before running it on
confidential repositories.

## Claude Code subagent

`.claude/agents/privacy-reviewer.md` exposes the same methodology inside Claude Code. Ask:
"Use the privacy-reviewer agent to review this repo."

## Limits

This is an assistant to a privacy reviewer, not a replacement. It sees code and documents, not
contracts, notices, DPAs or production configuration, so legal-basis and processor-agreement
controls often come back `not_evidenced` and appear as open questions.
