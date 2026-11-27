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

## Run it with Qwen (or any open-weight model)

The agent talks to any **OpenAI-compatible** chat-completions server, so it runs on Qwen, Llama,
Mistral, DeepSeek, gpt-oss and similar models. With a local server, **no source code leaves your
machine**, which is often what a privacy review needs.

```bash
pip install -r privacy_review_agent/requirements.txt
```

### Option A: Ollama (simplest)

Run the agent once and it tells you which model to pull for your machine, for example:

```bash
ollama pull qwen3:30b
```

Ollama's default context window is too small for a code review. Start the server with a larger one:

```bash
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
```

```bash
python privacy_review_agent/privacy_reviewer.py --target . -v \
  --model qwen3:32b \
  --context "Telegram bot for retail investors in India; hosted on AWS ap-south-1" \
  --out privacy_review_output
```

### Option B: vLLM (GPU server, best throughput)

```bash
vllm serve Qwen/Qwen3-32B --max-model-len 32768 --enable-auto-tool-choice --tool-call-parser hermes
```

```bash
python privacy_review_agent/privacy_reviewer.py --target . -v \
  --base-url http://localhost:8000/v1 --model Qwen/Qwen3-32B
```

### Other servers

| Server | `--base-url` |
|---|---|
| Ollama (default) | `http://localhost:11434/v1` |
| vLLM / SGLang | `http://localhost:8000/v1` (SGLang: `:30000/v1`) |
| LM Studio | `http://localhost:1234/v1` |
| llama.cpp `llama-server --jinja` | `http://localhost:8080/v1` |
| Hosted endpoint (Together, OpenRouter, DashScope, Azure, …) | provider URL, plus `--api-key` |

Settings can also come from `PRIVACY_REVIEWER_BASE_URL`, `PRIVACY_REVIEWER_MODEL` and
`PRIVACY_REVIEWER_API_KEY`.

### Choosing a model

By default (`--model auto`) the agent reads this machine's memory, picks the best Qwen that fits,
and uses it if Ollama has it installed. If not, it tells you which `ollama pull` to run.

| Memory (Mac unified / PC RAM) | Model chosen | Notes |
|---|---|---|
| 48 GB or more | `qwen3:32b` | Dense 32B; the most careful reviewer on one machine |
| 32 GB | `qwen3:30b` | Mixture-of-experts, 3B active; near-32B quality and fast on Apple Silicon |
| 24 GB | `qwen3:14b` | Workable; expect some missed findings |
| 8–16 GB | `qwen3:8b` | First pass only; have a person check the result |

To use a specific model, pass `--model qwen3:32b` (or whatever your server calls it). For the best
results, run `Qwen3-235B-A22B` on a GPU server with vLLM. If the model supports a 128K context, raise
`--max-context-chars` (for example to `300000`) so the agent keeps more of what it has read.

### Options

`--temperature` (default 0.2), `--max-tokens` per reply, `--max-context-chars`, `--timeout`,
`--jurisdictions`, `--docs`, and `--fail-on fail|conditions` to return exit code 2 in CI.

## How it works

- A tool-calling agent loop over the OpenAI-compatible `/v1/chat/completions` API.
- Tools are **read-only and sandboxed** to `--target`: `list_files`, `read_file`, `search_code`.
  Path traversal is refused and secret-bearing files (`.env`, `*.pem`, `*.key`, credential JSON, …)
  are listed as `[WITHHELD]` but never read.
- Findings are captured through structured tools (`record_finding`, `finish_review`), not parsed
  from prose, so the reports are consistent. Arguments are validated with pydantic and errors are
  returned to the model so it can correct itself.
- Built for open-weight model quirks: strips Qwen `<think>` blocks from the history, parses
  Hermes-style `<tool_call>` text when the server doesn't, accepts lists sent as strings, nudges the
  model if it stops before submitting, and trims old file reads to stay inside a 32K context.
- The methodology lives in `system_prompt.md`; edit it to add your organisation's controls.

## Claude Code subagent (optional)

`.claude/agents/privacy-reviewer.md` exposes the same methodology inside Claude Code for teams that
use it. The standalone agent above does not need it.

## Limits

This is an assistant to a privacy reviewer, not a replacement. It sees code and documents, not
contracts, notices, DPAs or production configuration, so legal-basis and processor-agreement
controls often come back `not_evidenced` and appear as open questions. Smaller local models also
miss more than large ones; use the largest Qwen you can host for a sign-off review.
