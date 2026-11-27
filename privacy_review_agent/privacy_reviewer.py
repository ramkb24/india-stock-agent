"""Privacy Reviewer agent: the Privacy component of a Secure by Design review.

The agent explores a codebase (and optional design documents) with read-only
tools, records evidence-backed privacy findings, and produces a Markdown report
and a JSON report you can feed into a review tracker or CI gate.

It runs on open-weight models such as Qwen through any OpenAI-compatible
chat-completions server: Ollama, vLLM, LM Studio, llama.cpp server, SGLang,
TGI, or a hosted endpoint. With a local server, no code leaves your machine.

Usage:
    ollama pull qwen3:32b
    python privacy_reviewer.py --target ../app --docs design.md dfd.txt \
        --jurisdictions "India DPDP Act 2023, GDPR" --out reports/

    # vLLM:  vllm serve Qwen/Qwen3-32B --enable-auto-tool-choice --tool-call-parser hermes
    python privacy_reviewer.py --target ../app \
        --base-url http://localhost:8000/v1 --model Qwen/Qwen3-32B
"""

from __future__ import annotations

import argparse
import fnmatch
import inspect
import json
import os
import re
import sys
import typing
import uuid
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Literal

from openai import OpenAI
from pydantic import ConfigDict, Field, ValidationError, create_model

DEFAULT_BASE_URL = os.environ.get("PRIVACY_REVIEWER_BASE_URL", "http://localhost:11434/v1")  # Ollama
DEFAULT_MODEL = os.environ.get("PRIVACY_REVIEWER_MODEL", "auto")
MAX_TURNS = 150
MAX_READ_LINES = 250          # kept modest so local models with 32K context don't overflow
MAX_SEARCH_HITS = 60
MAX_FILE_BYTES = 2_000_000
KEEP_RECENT_MESSAGES = 8      # never elide the most recent messages when trimming history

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


# --------------------------------------------------------------------------- #
# Model auto-selection for local machines
# --------------------------------------------------------------------------- #

# (minimum RAM in GB, Ollama tag, note). Sizes are 4-bit quantised weights plus room for a 32K context.
# On Apple Silicon the GPU can use roughly two thirds to three quarters of unified memory.
MODEL_TIERS = [
    (48, "qwen3:32b", "dense 32B: the most careful reviewer that fits a single machine"),
    (32, "qwen3:30b", "30B mixture-of-experts (3B active): near-32B quality, fast on Apple Silicon"),
    (24, "qwen3:14b", "14B: workable, expect some missed findings"),
    (8, "qwen3:8b", "8B: minimum viable; use only for a first pass"),
]


def _total_ram_gb() -> float | None:
    try:
        if sys.platform == "darwin":
            import subprocess
            return int(subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True)) / 2**30
        if sys.platform.startswith("linux"):
            for line in open("/proc/meminfo"):
                if line.startswith("MemTotal:"):
                    return int(line.split()[1]) / 2**20
        if sys.platform == "win32":
            import ctypes

            class MS(ctypes.Structure):
                _fields_ = [("l", ctypes.c_ulong), ("m", ctypes.c_ulong), ("t", ctypes.c_ulonglong),
                            ("a", ctypes.c_ulonglong), ("pt", ctypes.c_ulonglong), ("pa", ctypes.c_ulonglong),
                            ("vt", ctypes.c_ulonglong), ("va", ctypes.c_ulonglong), ("e", ctypes.c_ulonglong)]
            ms = MS(); ms.l = ctypes.sizeof(MS)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(ms))
            return ms.t / 2**30
    except Exception:
        return None
    return None


def _ollama_models(base_url: str) -> list[str] | None:
    """Names of models installed in Ollama, or None if the server isn't Ollama / isn't reachable."""
    import urllib.request
    root = base_url.rstrip("/").removesuffix("/v1")
    try:
        with urllib.request.urlopen(f"{root}/api/tags", timeout=3) as r:
            return [m["name"] for m in json.load(r).get("models", [])]
    except Exception:
        return None


def choose_model(base_url: str) -> tuple[str, str]:
    """Pick the best Qwen model this machine can run. Returns (model, explanation)."""
    ram = _total_ram_gb()
    if ram is None:
        return "qwen3:14b", "could not read system memory; defaulting to qwen3:14b"
    # Machines report slightly less than their nominal size (a 16 GB box shows ~15.7 GB).
    fitting = [(tag, note) for need, tag, note in MODEL_TIERS if ram >= need * 0.93]
    if not fitting:
        raise SystemExit(f"This machine has {ram:.0f} GB RAM; a privacy review needs at least 8 GB for qwen3:8b. "
                         "Use --base-url to point at a bigger server.")
    best, note = fitting[0]
    installed = _ollama_models(base_url)
    if installed is not None:
        names = {n.removesuffix(":latest") for n in installed}
        for tag, n in fitting:
            if tag in names:
                if tag != best:
                    note = f"{n}. {best} would fit better: ollama pull {best}"
                    return tag, f"{ram:.0f} GB RAM; using installed {tag} ({note})"
                return tag, f"{ram:.0f} GB RAM; using installed {tag} ({n})"
        raise SystemExit(f"{ram:.0f} GB RAM: the best fit is {best} ({note}). Install it first:\n"
                         f"    ollama pull {best}\nthen run this command again.")
    return best, f"{ram:.0f} GB RAM; chose {best} ({note})"


# --------------------------------------------------------------------------- #
# Tool definitions: plain Python functions -> OpenAI-style function schemas
# --------------------------------------------------------------------------- #

class Tool:
    """Wrap a function as a tool: JSON schema from its signature, validation with pydantic.

    Argument descriptions come from the "Args:" section of the docstring.
    """

    def __init__(self, fn):
        self.fn = fn
        self.name = fn.__name__
        doc = inspect.getdoc(fn) or ""
        head, _, args_part = doc.partition("Args:")
        self.description = " ".join(head.split())
        arg_docs = dict(re.findall(r"^\s*(\w+):\s*(.+?)(?=^\s*\w+:|\Z)", args_part, re.M | re.S))
        hints = typing.get_type_hints(fn)
        fields = {}
        for p in inspect.signature(fn).parameters.values():
            default = ... if p.default is inspect.Parameter.empty else p.default
            fields[p.name] = (hints[p.name], Field(default, description=" ".join(arg_docs.get(p.name, "").split())))
        self.args_model = create_model(f"{self.name}_args", __config__=ConfigDict(extra="ignore"), **fields)
        self._list_fields = {n for n, f in self.args_model.model_fields.items()
                             if typing.get_origin(f.annotation) is list}

    def spec(self) -> dict:
        schema = self.args_model.model_json_schema()
        schema.pop("title", None)
        for prop in schema.get("properties", {}).values():
            prop.pop("title", None)
        return {"type": "function", "function": {
            "name": self.name, "description": self.description, "parameters": schema}}

    def call(self, args: dict) -> str:
        # Open-weight models sometimes send a list as a JSON string or a bare string; be forgiving.
        args = dict(args)
        for k, v in args.items():
            if isinstance(v, str) and v.strip()[:1] in "[{":
                try:
                    args[k] = json.loads(v)
                except json.JSONDecodeError:
                    pass
            if k in self._list_fields and isinstance(args[k], (str, dict)):
                args[k] = [args[k]]
        parsed = self.args_model.model_validate(args)
        return str(self.fn(**{k: getattr(parsed, k) for k in self.args_model.model_fields}))


def tool(fn) -> Tool:
    return Tool(fn)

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
    @tool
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

    @tool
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

    @tool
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

    @tool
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

    @tool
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

def run_review(state: ReviewState, jurisdictions: str, context: str, llm: dict, verbose: bool) -> None:
    client = OpenAI(base_url=llm["base_url"], api_key=llm["api_key"] or "not-needed", timeout=llm["timeout"])
    tools = build_tools(state)
    by_name = {t.name: t for t in tools}
    specs = [t.spec() for t in tools]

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
        "Work only through tool calls. Start by calling list_files."
    )
    messages: list[dict] = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": kickoff},
    ]
    tool_names_by_id: dict[str, str] = {}
    nudges = 0

    for turn in range(1, MAX_TURNS + 1):
        _trim_history(messages, tool_names_by_id, llm["max_context_chars"])
        extra = {"max_tokens": llm["max_tokens"]} if llm["max_tokens"] else {}
        resp = client.chat.completions.create(
            model=llm["model"], messages=messages, tools=specs, tool_choice="auto",
            temperature=llm["temperature"], **extra,
        )
        choice = resp.choices[0]
        msg = choice.message
        raw_text = msg.content or ""
        text = _strip_thinking(raw_text)

        calls = [(tc.id or _new_id(), tc.function.name, tc.function.arguments) for tc in (msg.tool_calls or [])]
        if not calls:
            # Some servers don't parse Qwen/Hermes-style tool calls out of the text; do it here.
            calls = [(_new_id(), name, args) for name, args in _parse_text_tool_calls(raw_text)]
            if calls:
                text = _TEXT_TOOL_CALL.sub("", text).strip()

        assistant: dict = {"role": "assistant", "content": text}
        if calls:
            assistant["tool_calls"] = [
                {"id": cid, "type": "function", "function": {"name": name, "arguments": _as_json_text(args)}}
                for cid, name, args in calls
            ]
        messages.append(assistant)

        if verbose:
            if text:
                print(f"[agent] {text[:300]}", file=sys.stderr)
            for _, name, args in calls:
                print(f"[tool]  {name} {_as_json_text(args)[:160]}", file=sys.stderr)

        if not calls:
            if state.result is not None:
                return
            if nudges >= 3:
                raise RuntimeError("The model stopped without calling finish_review.")
            nudges += 1
            recorded = "; ".join(f"{f['id']} {f['title']}" for f in state.findings) or "none yet"
            cut = " Your last reply was cut off; keep replies short." if choice.finish_reason == "length" else ""
            messages.append({"role": "user", "content": (
                f"You have not submitted the review.{cut} Findings recorded so far: {recorded}. "
                "Continue the review with tool calls, record any remaining findings with record_finding, "
                "then call finish_review. Do not write the report as text."
            )})
            continue

        for cid, name, args in calls:
            tool_names_by_id[cid] = name
            try:
                t = by_name.get(name)
                if t is None:
                    raise ValueError(f"Unknown tool '{name}'. Available: {', '.join(by_name)}")
                parsed_args = args if isinstance(args, dict) else json.loads(args or "{}")
                output = t.call(parsed_args)
            except json.JSONDecodeError as exc:
                output = f"Error: arguments were not valid JSON ({exc}). Call the tool again with valid JSON."
            except ValidationError as exc:
                output = f"Error: invalid arguments for {name}: {exc.errors(include_url=False)}. Fix them and retry."
            except Exception as exc:  # report tool errors to the model rather than crashing
                output = f"Error: {exc}"
            messages.append({"role": "tool", "tool_call_id": cid, "content": output})

        if state.result is not None:
            return

    raise RuntimeError(f"Review did not finish within {MAX_TURNS} turns.")


_THINK = re.compile(r"<think>.*?</think>", re.S)
_TEXT_TOOL_CALL = re.compile(r"<tool_call>\s*(\{.*?\})\s*</tool_call>", re.S)


def _strip_thinking(text: str) -> str:
    """Drop Qwen-style <think> blocks; they should not be fed back into the history."""
    text = _THINK.sub("", text)
    if "</think>" in text:  # opening tag was in the chat template, not the output
        text = text.split("</think>", 1)[1]
    return text.strip()


def _parse_text_tool_calls(text: str) -> list[tuple[str, dict]]:
    out = []
    for blob in _TEXT_TOOL_CALL.findall(_THINK.sub("", text)):
        try:
            obj = json.loads(blob)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and "name" in obj:
            out.append((obj["name"], obj.get("arguments") or obj.get("parameters") or {}))
    return out


def _as_json_text(args) -> str:
    return args if isinstance(args, str) else json.dumps(args)


def _new_id() -> str:
    return f"call_{uuid.uuid4().hex[:12]}"


def _trim_history(messages: list[dict], names: dict[str, str], budget: int) -> None:
    """Keep the conversation within the model's context by eliding old exploration output.

    Findings live in ReviewState, so dropping old file reads loses nothing the report needs.
    """
    def size() -> int:
        return sum(len(m.get("content") or "") + len(json.dumps(m.get("tool_calls", ""))) for m in messages)

    if size() <= budget:
        return
    for m in messages[2:-KEEP_RECENT_MESSAGES]:
        if m["role"] == "tool" and names.get(m["tool_call_id"]) in {"list_files", "read_file", "search_code"} \
                and not m["content"].startswith("[elided"):
            m["content"] = "[elided to save context: re-run the tool if you still need this output]"
            if size() <= budget:
                return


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
    ap.add_argument("--base-url", default=DEFAULT_BASE_URL,
                    help="OpenAI-compatible endpoint. Ollama: http://localhost:11434/v1, vLLM: http://localhost:8000/v1, "
                         "LM Studio: http://localhost:1234/v1. Env: PRIVACY_REVIEWER_BASE_URL.")
    ap.add_argument("--model", default=DEFAULT_MODEL,
                    help="'auto' (default) picks the best Qwen for this machine's memory; or a name the server knows, "
                         "e.g. qwen3:32b, qwen3:30b, Qwen/Qwen3-32B. "
                         "Env: PRIVACY_REVIEWER_MODEL.")
    ap.add_argument("--api-key", default=os.environ.get("PRIVACY_REVIEWER_API_KEY", ""),
                    help="Only for servers that need one. Env: PRIVACY_REVIEWER_API_KEY.")
    ap.add_argument("--temperature", type=float, default=0.2)
    ap.add_argument("--max-tokens", type=int, default=8192, help="Max tokens per model reply (0 = server default).")
    ap.add_argument("--max-context-chars", type=int, default=90_000,
                    help="Trim old file reads once the history passes this size. ~90K chars fits a 32K-token "
                         "context; raise it for 128K-context deployments.")
    ap.add_argument("--timeout", type=float, default=900, help="Seconds to wait for one model reply.")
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
    if args.model == "auto":
        args.model, why = choose_model(args.base_url)
        print(f"Model: {why}", file=sys.stderr)
    llm = {"base_url": args.base_url, "model": args.model, "api_key": args.api_key, "temperature": args.temperature,
           "max_tokens": args.max_tokens, "max_context_chars": args.max_context_chars, "timeout": args.timeout}
    run_review(state, args.jurisdictions, args.context, llm, args.verbose)

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    report = {"system": root.name, "date": date.today().isoformat(), "jurisdictions": args.jurisdictions,
              "model": args.model, "files_read": sorted(state.files_read), "findings": state.findings, **(state.result or {})}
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
