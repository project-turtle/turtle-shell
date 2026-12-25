#!/usr/bin/env python3
"""Fast, build-free sanity checks for Turtle Shell PRs (runs in <5 seconds).

Used by `.github/workflows/pr-checks.yml` and runnable locally via:
    python3 turtle-tools/pr-check.py [--commits BASE..HEAD]
"""

from __future__ import annotations

import argparse
import json
import py_compile
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "turtle-tools"))

from turtle_cli.config import load_tests  # noqa: E402


def check_gresource(errors: list[str]) -> None:
    xml_path = ROOT / "js" / "js-resources.gresource.xml"
    tree = ET.parse(xml_path)
    listed = {
        el.text.strip()
        for el in tree.findall(".//file")
        if el.text and el.text.strip().startswith("ui/turtle/")
    }
    for rel in sorted(listed):
        if not (ROOT / "js" / rel).is_file():
            errors.append(f"js-resources.gresource.xml lists missing file: js/{rel}")

    js_on_disk = {
        str(p.relative_to(ROOT / "js"))
        for p in (ROOT / "js" / "ui" / "turtle").rglob("*.js")
        if "appIndicators/tools/" not in str(p)
    }
    for rel in sorted(js_on_disk - listed):
        errors.append(f"js/{rel} is not registered in js/js-resources.gresource.xml")


def check_tests_parity(errors: list[str]) -> None:
    specs = load_tests(ROOT)
    for name in sorted(specs):
        js_path = ROOT / "tests" / "shell" / f"{name}.js"
        if not js_path.is_file():
            errors.append(f"tests.list entry '{name}' has no tests/shell/{name}.js")

    meson_text = (ROOT / "tests" / "meson.build").read_text(encoding="utf-8")
    m = re.search(r"shell_tests\s*=\s*\[(.*?)\n\]", meson_text, re.S)
    if not m:
        errors.append("could not parse shell_tests in tests/meson.build")
        return
    meson_shell = set(re.findall(r"'name':\s*'([^']+)'", m.group(1)))

    for name in sorted(meson_shell - set(specs)):
        errors.append(f"tests/meson.build shell test '{name}' is missing from turtle-tools/tests.list")

    for name, spec in sorted(specs.items()):
        if spec.scope == "all" and name not in meson_shell:
            errors.append(f"tests.list scope=all test '{name}' is missing from tests/meson.build")


def check_gschema(errors: list[str]) -> None:
    tool = shutil.which("glib-compile-schemas")
    if not tool:
        print("skip: glib-compile-schemas not found on PATH")
        return
    schema = ROOT / "data" / "org.gnome.shell.turtle.gschema.xml"
    with tempfile.TemporaryDirectory(prefix="turtle-schema-") as td:
        shutil.copy(schema, Path(td) / schema.name)
        res = subprocess.run(
            [tool, "--strict", "--dry-run", td],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            check=False,
        )
        if res.returncode != 0:
            errors.append(f"glib-compile-schemas --strict failed on {schema.name}:\n{res.stdout.strip()}")


def check_tooling_syntax(errors: list[str]) -> None:
    py_files = sorted((ROOT / "turtle-tools" / "turtle_cli").glob("*.py")) + [
        ROOT / "turtle-tools" / "pr-check.py",
    ]
    for pf in py_files:
        try:
            py_compile.compile(str(pf), doraise=True)
        except py_compile.PyCompileError as exc:
            errors.append(f"Python syntax error in {pf.relative_to(ROOT)}: {exc}")

    shell_checks = [
        ("bash", ROOT / "turtle-tools" / "vm" / "vm-run-test.sh"),
        ("sh", ROOT / "turtle-tools" / "laptop" / "turtlectl"),
        ("sh", ROOT / "packaging" / "assemble-session-data.sh"),
        ("sh", ROOT / ".githooks" / "commit-msg"),
    ]
    for interp, sf in shell_checks:
        if not sf.is_file():
            continue
        res = subprocess.run(
            [interp, "-n", str(sf)],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            check=False,
        )
        if res.returncode != 0:
            errors.append(f"{interp} -n failed on {sf.relative_to(ROOT)}:\n{res.stdout.strip()}")


def check_agent_doc_links(errors: list[str]) -> None:
    md_files = [ROOT / "AGENTS.md"] + sorted((ROOT / ".agents" / "skills").rglob("*.md"))
    link_re = re.compile(r"\[[^\]]+\]\(([^)]+)\)")
    code_fence_re = re.compile(r"^```")
    for md in md_files:
        if not md.is_file():
            continue
        in_code = False
        for lineno, line in enumerate(md.read_text(encoding="utf-8").splitlines(), 1):
            if code_fence_re.match(line.strip()):
                in_code = not in_code
                continue
            if in_code:
                continue
            for target in link_re.findall(line):
                target = target.strip()
                if target.startswith(("http://", "https://", "mailto:", "#", "file://", "t3-thread://")):
                    continue
                path_part = target.split("#", 1)[0]
                if not path_part:
                    continue
                resolved = (md.parent / path_part).resolve()
                if not resolved.exists():
                    errors.append(
                        f"broken doc link in {md.relative_to(ROOT)}:{lineno} -> {target}"
                    )


def check_tips(errors: list[str]) -> None:
    """data/tips/tips.json fits its pictures, shortcuts, and Settings pages."""
    tips_dir = ROOT / "data" / "tips"
    try:
        content = json.loads((tips_dir / "tips.json").read_text(encoding="utf-8"))
        pictures = json.loads((tips_dir / "pictures" / "pictures.json").read_text(encoding="utf-8"))
    except ValueError as exc:
        errors.append(f"data/tips: {exc}")
        return

    def bad(where: str, what: str) -> None:
        errors.append(f"tips.json: {where}: {what}")

    keys = content["keys"]
    tips = [tip for group in content["groups"] for tip in group["tips"]]
    ids = [tip["id"] for tip in tips]
    for name in sorted({i for i in ids if ids.count(i) > 1}):
        bad(name, "two tips have this id")

    def check_texts(where: str, texts: list[str]) -> None:
        for text in texts:
            if text.count("**") % 2 or text.count("{") != text.count("}"):
                bad(where, f"unfinished ** or {{ in: {text}")
            # ({search} is a shortcut from "keys", {Ctrl+V} just those keys)
            for name in re.findall(r"\{([a-z][^}]*)\}", text):
                if name not in keys:
                    bad(where, f'{{{name}}} is not in "keys"')

    def check_plain(where: str, texts: list[str]) -> None:
        for text in texts:
            if "**" in text or "{" in text:
                bad(where, f"titles and \"about\" can't have ** or {{ in them: {text}")

    def check_picture(where: str, name: str, steps: list[str]) -> None:
        if name not in pictures:
            bad(where, f"no picture named {name}")
        elif steps and len(steps) != len(pictures[name]["steps"]):
            bad(where, f"{len(steps)} steps, but its picture shows {len(pictures[name]['steps'])}")

    def check_opens(where: str, opens: dict) -> None:
        if "settings" in opens:
            page = opens["settings"].split()[0]
            if not any((ROOT / "turtle-settings" / "panels").glob(f"*/gnome-{page}-panel.desktop.in")):
                bad(where, f"Settings has no page named {page}")

    # (tests/shell/tipsApp.js looks for Adwaita's icons)
    def check_icon(where: str, icon: str) -> None:
        if not icon.endswith("-symbolic"):
            bad(where, "needs a symbolic icon")
        elif icon.startswith("tips-") and not (tips_dir / "icons" / f"{icon}.svg").is_file():
            bad(where, f"no icon named {icon}")

    for group in content["groups"]:
        check_icon(group["id"], f"tips-{group['id']}-symbolic")
        for tip in (tip for section in group["quick"] for tip in section["tips"]):
            check_icon(tip["title"], tip.get("icon", ""))
            check_plain(tip["title"], [tip["title"]])
            check_texts(tip["title"], [tip.get("text", ""), *tip.get("list", [])])
            check_opens(tip["title"], tip.get("opens", {}))
    for tip in tips:
        where = tip["id"]
        check_plain(where, [tip["title"], tip.get("about", "")])
        check_texts(where, [*tip["steps"], tip.get("note", "")])
        check_picture(where, where, tip["steps"])
        if tip.get("needs") not in (None, "touchpad", "second-monitor"):
            bad(where, f"unknown \"needs\": {tip['needs']}")
        check_opens(where, tip.get("opens", {}))

    for number, page in enumerate(content["welcome"], 1):
        where = f"welcome page {number}"
        for version in (page, {**page, **page.get("withoutTouchpad", {})}):
            check_plain(where, [version["title"], version.get("about", "")])
            check_texts(where, version.get("steps", []))
            if "picture" in version:
                check_picture(where, version["picture"], version.get("steps", []))
    named = content["start"] + [i for page in content["welcome"] for i in page.get("tips", [])]
    for name in sorted(set(named) - set(ids)):
        bad(name, "no tip has this id")
    for name in sorted({item["key"] for part in content["shortcuts"] for item in part["items"]} - set(keys)):
        bad("shortcuts", f'{name} is not in "keys"')

    with tempfile.TemporaryDirectory(prefix="turtle-tips-") as td:
        res = subprocess.run(
            [sys.executable, str(tips_dir / "make-pictures.py"), td],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            check=False,
        )
        if res.returncode != 0:
            errors.append(f"data/tips/make-pictures.py failed:\n{res.stdout.strip()}")
            return
        drawn = {p.name: p.read_bytes() for p in Path(td).iterdir()}
    saved = {p.name: p.read_bytes() for p in (tips_dir / "pictures").iterdir()}
    for name in sorted(n for n in drawn.keys() | saved.keys() if drawn.get(n) != saved.get(n)):
        errors.append(f"data/tips/pictures/{name} is not what make-pictures.py draws; run it again")


def check_commit_trailers(commit_range: str, errors: list[str]) -> None:
    res = subprocess.run(
        ["git", "-C", str(ROOT), "log", "--format=%H%x00%B%x1e", commit_range],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if res.returncode != 0:
        errors.append(f"git log {commit_range} failed: {res.stderr.strip()}")
        return
    for entry in res.stdout.split("\x1e"):
        entry = entry.strip()
        if not entry:
            continue
        sha, _, body = entry.partition("\x00")
        if re.search(r"^\s*Co-Authored-By:", body, re.I | re.M):
            first_line = body.splitlines()[0] if body else ""
            errors.append(f"commit {sha[:9]} contains Co-Authored-By trailer: {first_line}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Run fast Turtle Shell PR sanity checks.")
    parser.add_argument(
        "--commits",
        default=None,
        help="git revision range (e.g. origin/main..HEAD) to check for Co-Authored-By trailers",
    )
    args = parser.parse_args()

    errors: list[str] = []
    check_gresource(errors)
    check_tests_parity(errors)
    check_gschema(errors)
    check_tooling_syntax(errors)
    check_agent_doc_links(errors)
    check_tips(errors)
    if args.commits:
        check_commit_trailers(args.commits, errors)

    if errors:
        print(f"pr-check FAILED ({len(errors)} issue(s)):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1
    print("pr-check PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
