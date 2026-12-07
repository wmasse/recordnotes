#!/usr/bin/env python3
"""RecordNotes code check: compiles the Rust code samples in a saved notes page.

Usage: codecheck.py notes.html
Prints nothing and exits 0 when every Rust sample type-checks (or there is no Rust, or no rustc).
Otherwise prints a short report of the samples that don't compile and exits 1.

Samples in notes are fragments, so each one is checked together with every type and helper
function defined elsewhere in the same document. Errors that only mean "this fragment refers to
something not shown" (unknown names, duplicates) are ignored; real mistakes (type errors, borrow
errors, wrong patterns) are reported.
"""
import html
import os
import re
import shutil
import subprocess
import sys
import tempfile

IGNORED = {"E0425", "E0412", "E0433", "E0432", "E0428", "E0601", "E0601", "E0422", "E0423", "E0531", "E0599", "E0405", "E0404", "E0576", "E0411"}
RUST_HINT = re.compile(r"\bfn\s+\w+\s*\(|\blet\s+(mut\s+)?\w+|&mut\b|\w::\w|\bimpl\b|\benum\s+\w+\s*\{|\bmatch\s+\w")
NOT_RUST = re.compile(r"─{4,}|\bdatatype\b|\bfun\s+\w+|\bval\s+\w+\s*=|⊢|↦")


def find_rustc():
    for c in (shutil.which("rustc"), "/opt/homebrew/bin/rustc", "/usr/local/bin/rustc", os.path.expanduser("~/.cargo/bin/rustc")):
        if c and os.path.exists(c):
            return c
    return None


def blocks(page):
    out = []
    for m in re.finditer(r"<pre><code>(.*?)</code></pre>", page, re.S):
        code = html.unescape(re.sub(r"<[^>]+>", "", m.group(1)))
        if RUST_HINT.search(code) and not NOT_RUST.search(code):
            out.append(code)
    return out


def items(code, kinds=("fn", "enum", "struct", "impl", "type", "use")):
    """Top-level items (by brace matching) as (kind, name, text)."""
    res, i = [], 0
    pat = re.compile(r"^[ \t]*(?:pub\s+)?(fn|enum|struct|impl|type|use)\b\s*([A-Za-z_]\w*)?", re.M)
    while True:
        m = pat.search(code, i)
        if not m:
            break
        kind, name = m.group(1), m.group(2) or ""
        if kind not in kinds:
            i = m.end(); continue
        if kind in ("use", "type"):
            end = code.find(";", m.end())
            end = len(code) if end < 0 else end + 1
        else:
            j = code.find("{", m.end())
            semi = code.find(";", m.end())
            if j < 0 or (0 <= semi < j):
                i = m.end(); continue
            depth, k = 0, j
            while k < len(code):
                if code[k] == "{": depth += 1
                elif code[k] == "}":
                    depth -= 1
                    if depth == 0: break
                k += 1
            end = k + 1
        res.append((kind, name, code[m.start():end]))
        i = end
    return res


def check(page_path):
    rustc = find_rustc()
    if not rustc:
        return 0, ""
    page = open(page_path, encoding="utf-8", errors="replace").read()
    bs = blocks(page)
    if not bs:
        return 0, ""
    types, fns = {}, {}
    for b in bs:
        for kind, name, text in items(b, ("enum", "struct", "impl", "type")):
            types[kind + ":" + name] = text
        for kind, name, text in items(b, ("fn",)):
            fns[name] = text
    enums = [n.split(":", 1)[1] for n in types if n.startswith("enum:")]
    header = "#![allow(unused, non_snake_case, non_camel_case_types, dead_code, unreachable_patterns)]\n"
    header += "\n".join(types.values()) + "\n" + "".join(f"use {e}::*;\n" for e in enums)
    problems = []
    with tempfile.TemporaryDirectory() as tmp:
        for n, b in enumerate(bs, 1):
            own = items(b, ("fn",))
            own_names = {name for _, name, _ in own}
            if own:
                body = "\n".join(t for _, _, t in own)
            else:
                # Statements only: check them inside a function.
                stripped = "\n".join(l for l in b.splitlines() if not re.match(r"\s*(enum|struct|impl|use)\b", l))
                if not stripped.strip() or re.search(r"^\s*(enum|struct)\b", b, re.M) and not re.search(r"\blet\b|;\s*$", stripped, re.M):
                    continue
                body = "fn __sample() {\n" + stripped + "\n}"
            # Other samples' functions are included as signatures only, so a mistake is reported on its own sample.
            helpers = "\n".join(t[:t.index("{")] + "{ unimplemented!() }" for name, t in fns.items() if name not in own_names and "{" in t)
            src = header + helpers + "\n" + body + "\n"
            f = os.path.join(tmp, f"s{n}.rs")
            open(f, "w").write(src)
            r = subprocess.run([rustc, "--edition", "2021", "--crate-type", "lib", "--emit=metadata", "-o", os.path.join(tmp, f"s{n}.rmeta"), f],
                               capture_output=True, text=True, timeout=60)
            if r.returncode == 0:
                continue
            errs = re.findall(r"^error(?:\[(E\d+)\])?: (.+)$", r.stderr, re.M)
            real = [(c, msg) for c, msg in errs if c and c not in IGNORED and "aborting" not in msg]
            if real:
                first = b.strip().splitlines()[0][:80]
                problems.append(f"Sample {n} (starts \"{first}\"):\n" + "\n".join(f"  - [{c}] {msg}" for c, msg in real[:4]))
    if not problems:
        return 0, ""
    report = ("RecordNotes code check\n"
              "These Rust samples in the PDF don't compile, so they may have a mistake. Check them against the lecture.\n"
              "(Each sample was checked together with the types and functions defined elsewhere in the same PDF.)\n\n"
              + "\n\n".join(problems) + "\n")
    return 1, report


if __name__ == "__main__":
    code, report = check(sys.argv[1])
    if report:
        sys.stdout.write(report)
    sys.exit(code)
