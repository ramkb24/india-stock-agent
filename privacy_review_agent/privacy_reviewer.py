"""Privacy Reviewer agent: the Privacy component of a Secure by Design review.

The agent explores a codebase (and optional design documents) with read-only
tools, records evidence-backed privacy findings, and produces a Markdown report
and a JSON report you can feed into a review tracker or CI gate.

Usage:
    python privacy_reviewer.py --target ../app --docs design.md dfd.txt \
        --jurisdictions "India DPDP Act 2023, GDPR" --out reports/

The source code never leaves your machine except as the excerpts the agent
chooses to read, which are sent to the Claude API.
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import os
import re
import sys
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Literal

import anthropic
from anthropic import beta_tool

MODEL = "claude-opus-5-5"
MAX_TURNS = 120
MAX_READ_LINES = 400
MAX_SEARCH_HITS = 80
MAX_FILE_BYTES = 2_000_000

SKIP_DIRS = {
    ".git", "node_modules", "__pycache__", ".venv", "venv", "env", ".mypy_cache",
    ".pytest_cache", "dist", "build", ".idea", ".vscode", ".tox", "site-packages",
    "privacy_review_output",
}
# Files the agent may see listed but never read: they usually hold secrets.
SECRET_GLOBS = [
    ".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "id_rsa*",
    "id_ed25519*", "*.keystore", "credentials*.json", "service-account*.json",
    ".npmrc", ".pypirc", ".netrc",
]
SECRET_ALLOW = {".env.example", ".env.sample", ".env.template"}

SYSTEM_PROMPT = (Path(__file__).parent / "system_prompt.md").read_text(encoding="utf-8")

Severity = Literal["critical", "high", "medium", "low", "info"]
ControlId = Literal[
    "PRV-01", "PRV-02", "PRV-03", "PRV-04", "PRV-05", "PRV-06", "PRV-07", "PRV-08",
    "PRV-09", "PRV-10", "PRV-11", "PRV-12", "PRV-13", "PRV-14", "PRV-15",
]
CONTROL_NAMES = {
    "PRV-01": "Data inventory & classification",
    "PRV-02": "Purpose limitation & data minimisation",
    "PRV-03": "Lawful basis, notice & consent",
    "PRV-04": "Third-party sharing & processors",
    "PRV-05": "Cross-border transfer & data residency",
    "PRV-06": "Storage protection",
    "PRV-07": "Access control & least privilege",
    "PRV-08": "Retention & deletion",
    "PRV-09": "Data subject / data principal rights",
    "PRV-10": "Logging, telemetry & error handling",
    "PRV-11": "De-identification",
    "PRV-12": "Privacy by default & user controls",
    "PRV-13": "Children's & sensitive-category data",
    "PRV-14": "Breach detection & response",
    "PRV-15": "AI / automated decision-making",
}
SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"]


@dataclass
class ReviewState:
    root: Path
    docs: dict[str, Path] = field(default_factory=dict)
    findings: list[dict] = field(default_factory=list)
    result: dict | None = None
    files_read: set[str] = field(default_factory=set)


# --------------------------------------------------------------------------- #
# Sandboxed, read-only file access
# --------------------------------------------------------------------------- #

def _is_secret(name: str) -> bool:
    if name in SECRET_ALLOW:
        return False
    return any(fnmatch.fnmatch(name, g) for g in SECRET_GLOBS)


def _resolve(state: ReviewState, rel: str) -> Path:
    """Resolve a path inside the review root (or a supplied doc); refuse escapes."""
    if rel in state.docs:
        return state.docs[rel]
    candidate = (state.root / rel).resolve()
    if candidate != state.root and state.root not in candidate.parents:
        raise ValueError(f"Path '{rel}' is outside the review root.")
    if any(part in SKIP_DIRS for part in candidate.relative_to(state.root).parts):
        raise ValueError(f"Path '{rel}' is in an excluded directory.")
    return candidate


def _walk(root: Path):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for name in sorted(filenames):
            yield Path(dirpath) / name


def _looks_binary(path: Path) -> bool:
    try:
        with path.open("rb") as fh:
            return b"\0" in fh.read(4096)
    except OSError:
        return True


def build_tools(state: ReviewState):
    @beta_tool
    def list_files(subdir: str = ".", pattern: str = "*") -> str:
        """List files under the review root, recursively, with sizes. Hidden secret files are marked [WITHHELD].

        Args:
            subdir: Directory relative to the review root to list. Use "." for the whole repository.
            pattern: Glob matched against the file name, for example "*.py" or "*model*".
        """
        base = _resolve(state, subdir)
        if not base.is_dir():
            return f"'{subdir}' is not a directory."
        lines = []
        for p in _walk(base):
            if not fnmatch.fnmatch(p.name, pattern):
                continue
            rel = p.relative_to(state.root).as_posix()
            tag = " [WITHHELD: may contain secrets]" if _is_secret(p.name) else ""
            try:
                size = p.stat().st_size
            except OSError:
                size = -1
            lines.append(f"{rel}  ({size} bytes){tag}")
            if len(lines) >= 1000:
                lines.append("... truncated at 1000 entries; narrow subdir or pattern.")
                break
        if state.docs and subdir == ".":
            lines.append("\nSupplied design documents (readable by name):")
            lines.extend(f"{name}" for name in state.docs)
        return "\n".join(lines) or "No files matched."

    @beta_tool
    def read_file(path: str, start_line: int = 1, end_line: int = MAX_READ_LINES) -> str:
        """Read a text file (or a supplied design document) with line numbers. At most 400 lines per call.

        Args:
            path: Path relative to the review root, or the name of a supplied design document.
            start_line: First line to return, 1-based.
            end_line: Last line to return, inclusive.
        """
        p = _resolve(state, path)
        if _is_secret(p.name):
            return (f"[WITHHELD] '{path}' matches a secret-file pattern and is not shown. "
                    "Its presence is itself evidence: check whether it is committed or ignored.")
        if not p.is_file():
            return f"'{path}' is not a file."
        if p.stat().st_size > MAX_FILE_BYTES or _looks_binary(p):
            return f"'{path}' is binary or too large to read ({p.stat().st_size} bytes)."
        text = p.read_text(encoding="utf-8", errors="replace").splitlines()
        start = max(1, start_line)
        end = min(len(text), end_line, start + MAX_READ_LINES - 1)
        state.files_read.add(path)
        body = "\n".join(f"{i:>5}  {text[i - 1]}" for i in range(start, end + 1))
        more = f"\n... file has {len(text)} lines; continue from line {end + 1}." if end < len(text) else ""
        return f"{path} (lines {start}-{end} of {len(text)})\n{body}{more}"

    @beta_tool
    def search_code(regex: str, glob: str = "*", case_insensitive: bool = True) -> str:
        """Search all readable text files for a regular expression. Returns file:line: text, up to 80 hits.

        Args:
            regex: Python regular expression, for example "email|phone|aadhaar" or "logger\\.(info|debug)".
            glob: Glob matched against file names, for example "*.py".
            case_insensitive: Match without regard to case.
        """
        try:
            rx = re.compile(regex, re.IGNORECASE if case_insensitive else 0)
        except re.error as exc:
            return f"Invalid regex: {exc}"
        hits = []
        targets = list(_walk(state.root)) + list(state.docs.values())
        for p in targets:
            if not fnmatch.fnmatch(p.name, glob) or _is_secret(p.name):
                continue
            try:
                if p.stat().st_size > MAX_FILE_BYTES or _looks_binary(p):
                    continue
                lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
            except OSError:
                continue
            rel = next((k for k, v in state.docs.items() if v == p), None) or p.relative_to(state.root).as_posix()
            for n, line in enumerate(lines, 1):
                if rx.search(line):
                    hits.append(f"{rel}:{n}: {line.strip()[:200]}")
                    if len(hits) >= MAX_SEARCH_HITS:
                        return "\n".join(hits) + "\n... more hits; narrow the regex or glob."
        return "\n".join(hits) or "No matches."

    @beta_tool
    def record_finding(
        title: str,
        control_id: ControlId,
        severity: Severity,
        confidence: Literal["high", "medium", "low"],
        description: str,
        evidence: list[str],
        personal_data: list[str],
        impact: str,
        recommendation: str,
        framework_refs: list[str],
        linddun_category: Literal[
            "Linking", "Identifying", "Non-repudiation", "Detecting",
            "Data disclosure", "Unawareness", "Non-compliance", "None",
        ],
    ) -> str:
        """Record one privacy finding. Call once per distinct issue, as soon as you have the evidence.

        Args:
            title: Short statement of the issue, under 100 characters.
            control_id: The control area the finding belongs to (PRV-01 ... PRV-15).
            severity: critical, high, medium, low or info, per the severity guide.
            confidence: How sure you are, given the evidence you saw.
            description: What is wrong and why it matters for privacy. State assumptions.
            evidence: Locations as "path:line" with a short quote or note, one per entry.
            personal_data: Categories of personal data involved, e.g. "email", "portfolio holdings", "Telegram chat ID".
            impact: Who is affected and what could happen to them.
            recommendation: Concrete fix, specific to this codebase.
            framework_refs: Clauses or principles, e.g. "DPDP Act 2023 s.8(7)", "GDPR Art. 5(1)(e)", "ISO 27701 7.4.7".
            linddun_category: The LINDDUN privacy threat category that fits best, or None.
        """
        fid = f"PRV-F{len(state.findings) + 1:03d}"
        state.findings.append({
            "id": fid, "title": title, "control_id": control_id, "severity": severity,
            "confidence": confidence, "description": description, "evidence": evidence,
            "personal_data": personal_data, "impact": impact, "recommendation": recommendation,
            "framework_refs": framework_refs, "linddun_category": linddun_category,
        })
        return f"Recorded {fid}."

    @beta_tool
    def finish_review(
        system_summary: str,
        data_subjects: list[str],
        data_inventory: list[dict],
        control_assessment: list[dict],
        sbd_gate: Literal["pass", "pass_with_conditions", "fail"],
        gate_rationale: str,
        dpia_recommended: bool,
        dpia_rationale: str,
        executive_summary: str,
        open_questions: list[str],
    ) -> str:
        """Submit the completed review. Call exactly once, after all findings are recorded.

        Args:
            system_summary: Two to four sentences on what the system does and how personal data moves through it.
            data_subjects: Groups whose personal data is processed, e.g. "end users", "investors", "bot users".
            data_inventory: One object per personal-data category with keys: category, sensitivity (public|internal|personal|sensitive), source, purpose, storage, shared_with, cross_border (yes|no|unknown), retention, evidence.
            control_assessment: One object per control PRV-01..PRV-15 with keys: control_id, status (met|partially_met|not_met|not_evidenced|not_applicable), note, finding_ids (list of PRV-Fnnn).
            sbd_gate: The release decision for the privacy component.
            gate_rationale: Why that gate decision.
            dpia_recommended: Whether a full DPIA is needed.
            dpia_rationale: Why or why not.
            executive_summary: A short paragraph for a non-specialist approver.
            open_questions: Things the review could not settle from the code and docs, to ask the system owner.
        """
        if state.result is not None:
            return "finish_review was already called; the first submission stands."
        state.result = {
            "system_summary": system_summary, "data_subjects": data_subjects,
            "data_inventory": data_inventory, "control_assessment": control_assessment,
            "sbd_gate": sbd_gate, "gate_rationale": gate_rationale,
            "dpia_recommended": dpia_recommended, "dpia_rationale": dpia_rationale,
            "executive_summary": executive_summary, "open_questions": open_questions,
        }
        return "Review submitted. Reply with one short sentence; do not call more tools."

    return [list_files, read_file, search_code, record_finding, finish_review]


# --------------------------------------------------------------------------- #
# Agent loop
# --------------------------------------------------------------------------- #

def run_review(state: ReviewState, jurisdictions: str, context: str, effort: str, verbose: bool) -> None:
    client = anthropic.Anthropic()
    tools = build_tools(state)
    by_name = {t.name: t for t in tools}

    doc_note = (
        "Design documents supplied: " + ", ".join(state.docs) if state.docs
        else "No design documents were supplied; infer the design from the code and say so where it matters."
    )
    kickoff = (
        f"Perform the Privacy component of the Secure by Design review for the repository at the review root "
        f"('{state.root.name}').\n\n"
        f"Jurisdictions and frameworks in scope: {jurisdictions}\n"
        f"{doc_note}\n"
        f"Additional context from the system owner: {context or 'none'}\n\n"
        "Start by listing the files."
    )
    messages: list = [{"role": "user", "content": kickoff}]
    nudged = False

    for turn in range(1, MAX_TURNS + 1):
        with client.beta.messages.stream(
            model=MODEL,
            max_tokens=64000,
            system=SYSTEM_PROMPT,
            tools=[t.to_dict() for t in tools],
            messages=messages,
            thinking={"type": "adaptive"},
            output_config={"effort": effort},
            cache_control={"type": "ephemeral"},
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
        ) as stream:
            response = stream.get_final_message()

        if response.stop_reason == "refusal":
            details = response.stop_details
            raise RuntimeError(f"The model declined to continue: {getattr(details, 'explanation', None)}")

        messages.append({"role": "assistant", "content": response.content})
        tool_uses = [b for b in response.content if b.type == "tool_use"]

        if verbose:
            for b in response.content:
                if b.type == "text" and b.text.strip():
                    print(f"[agent] {b.text.strip()[:300]}", file=sys.stderr)
                elif b.type == "tool_use":
                    print(f"[tool]  {b.name} {json.dumps(b.input)[:160]}", file=sys.stderr)

        if response.stop_reason == "max_tokens" and not tool_uses:
            messages.append({"role": "user", "content": "Your reply was cut off. Continue, keeping replies shorter."})
            continue

        if not tool_uses:
            if state.result is not None:
                return
            if nudged:
                raise RuntimeError("The agent stopped without calling finish_review.")
            nudged = True
            messages.append({"role": "user", "content": (
                "You have not submitted the review. Record any remaining findings with record_finding, "
                "then call finish_review."
            )})
            continue

        results = []
        for tu in tool_uses:
            tool = by_name.get(tu.name)
            try:
                if tool is None:
                    raise ValueError(f"Unknown tool {tu.name}")
                output = tool.call(tu.input)
                results.append({"type": "tool_result", "tool_use_id": tu.id, "content": str(output)})
            except Exception as exc:  # report tool errors to the model rather than crashing
                results.append({"type": "tool_result", "tool_use_id": tu.id,
                                "content": f"Error: {exc}", "is_error": True})
        messages.append({"role": "user", "content": results})

        if state.result is not None and all(tu.name == "finish_review" for tu in tool_uses):
            return

    raise RuntimeError(f"Review did not finish within {MAX_TURNS} turns.")


# --------------------------------------------------------------------------- #
# Reports
# --------------------------------------------------------------------------- #

def render_markdown(state: ReviewState, jurisdictions: str) -> str:
    r = state.result or {}
    findings = sorted(state.findings, key=lambda f: SEVERITY_ORDER.index(f["severity"]))
    counts = {s: sum(f["severity"] == s for f in findings) for s in SEVERITY_ORDER}
    gate = {"pass": "PASS", "pass_with_conditions": "PASS WITH CONDITIONS", "fail": "FAIL"}.get(r.get("sbd_gate"), "N/A")

    out = [
        f"# Secure by Design Review: Privacy Component",
        "",
        f"- **System:** `{state.root.name}`",
        f"- **Date:** {date.today().isoformat()}",
        f"- **Jurisdictions / frameworks:** {jurisdictions}",
        f"- **Privacy gate:** **{gate}**",
        f"- **DPIA recommended:** {'Yes' if r.get('dpia_recommended') else 'No'}",
        f"- **Findings:** " + ", ".join(f"{counts[s]} {s}" for s in SEVERITY_ORDER),
        "",
        "> Generated by an AI reviewer. A privacy professional must validate findings before sign-off.",
        "",
        "## Executive summary", "", r.get("executive_summary", ""), "",
        f"**Gate rationale:** {r.get('gate_rationale', '')}", "",
        f"**DPIA:** {r.get('dpia_rationale', '')}", "",
        "## System and data subjects", "", r.get("system_summary", ""), "",
        "Data subjects: " + (", ".join(r.get("data_subjects", [])) or "none identified"), "",
        "## Personal data inventory", "",
        "| Category | Sensitivity | Source | Purpose | Storage | Shared with | Cross-border | Retention |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for d in r.get("data_inventory", []):
        cells = [str(d.get(k, "")).replace("|", "\\|").replace("\n", " ") for k in
                 ("category", "sensitivity", "source", "purpose", "storage", "shared_with", "cross_border", "retention")]
        out.append("| " + " | ".join(cells) + " |")

    out += ["", "## Control assessment", "", "| Control | Area | Status | Findings | Note |", "|---|---|---|---|---|"]
    for c in r.get("control_assessment", []):
        cid = c.get("control_id", "")
        out.append(f"| {cid} | {CONTROL_NAMES.get(cid, '')} | {c.get('status', '')} | "
                   f"{', '.join(c.get('finding_ids', []))} | {str(c.get('note', '')).replace('|', '/')} |")

    out += ["", "## Findings", ""]
    if not findings:
        out.append("No findings recorded.")
    for f in findings:
        out += [
            f"### {f['id']} [{f['severity'].upper()}] {f['title']}",
            "",
            f"- **Control:** {f['control_id']} {CONTROL_NAMES.get(f['control_id'], '')}",
            f"- **Confidence:** {f['confidence']}  |  **LINDDUN:** {f['linddun_category']}",
            f"- **Personal data:** {', '.join(f['personal_data'])}",
            f"- **References:** {', '.join(f['framework_refs'])}",
            "",
            f["description"], "",
            f"**Impact:** {f['impact']}", "",
            "**Evidence:**", *[f"- `{e}`" for e in f["evidence"]], "",
            f"**Recommendation:** {f['recommendation']}", "",
        ]

    if r.get("open_questions"):
        out += ["## Open questions for the system owner", "", *[f"- {q}" for q in r["open_questions"]], ""]
    return "\n".join(out)


def main() -> int:
    ap = argparse.ArgumentParser(description="AI agent for the Privacy component of a Secure by Design review.")
    ap.add_argument("--target", required=True, help="Path to the repository or directory to review.")
    ap.add_argument("--docs", nargs="*", default=[], help="Design documents (architecture, DFD, data map) to include.")
    ap.add_argument("--jurisdictions", default="India DPDP Act 2023 & DPDP Rules 2025, GDPR, ISO/IEC 27701",
                    help="Laws and frameworks in scope.")
    ap.add_argument("--context", default="", help="Free-text context from the system owner (users, deployment, region).")
    ap.add_argument("--effort", default="high", choices=["low", "medium", "high", "xhigh", "max"])
    ap.add_argument("--out", default="privacy_review_output", help="Directory for the reports.")
    ap.add_argument("--fail-on", default="none", choices=["none", "fail", "conditions"],
                    help="Exit non-zero for CI: on a 'fail' gate, or on any gate other than 'pass'.")
    ap.add_argument("-v", "--verbose", action="store_true", help="Print the agent's progress to stderr.")
    args = ap.parse_args()

    root = Path(args.target).resolve()
    if not root.is_dir():
        ap.error(f"--target {root} is not a directory")
    docs = {}
    for d in args.docs:
        p = Path(d).resolve()
        if not p.is_file():
            ap.error(f"--docs {p} is not a file")
        docs[f"doc:{p.name}"] = p

    state = ReviewState(root=root, docs=docs)
    run_review(state, args.jurisdictions, args.context, args.effort, args.verbose)

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    report = {"system": root.name, "date": date.today().isoformat(), "jurisdictions": args.jurisdictions,
              "model": MODEL, "files_read": sorted(state.files_read), "findings": state.findings, **(state.result or {})}
    (out_dir / "privacy_review.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    (out_dir / "privacy_review.md").write_text(render_markdown(state, args.jurisdictions), encoding="utf-8")

    gate = report.get("sbd_gate")
    print(f"Privacy gate: {gate}. {len(state.findings)} findings. Reports in {out_dir}/")
    if args.fail_on == "fail" and gate == "fail":
        return 2
    if args.fail_on == "conditions" and gate != "pass":
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
