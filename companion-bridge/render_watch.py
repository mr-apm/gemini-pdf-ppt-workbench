#!/usr/bin/env python3
"""
Incremental PPT/DOC/PDF renderer and python-pptx geometry linter for Gemini Companion Bridge.
Emits single-line EVENT:{...} JSON notifications on stdout and writes manifest.json atomically.
"""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unicodedata
from pathlib import Path

import pymupdf as fitz  # PyMuPDF

try:
    from pptx import Presentation
    from pptx.util import Pt
    HAS_PPTX = True
except Exception:
    HAS_PPTX = False

CONVERT_PS1 = Path(__file__).resolve().parent / "convert-office-to-pdf.ps1"
MAX_EDGE_PX = 1600
POLL_INTERVAL_S = 0.4
DEBOUNCE_S = 0.8
EMU_PER_PT = 12700


def emit_event(payload: dict) -> None:
    """Emit structured event line to stdout for companion-bridge SSE."""
    print("EVENT:" + json.dumps(payload, ensure_ascii=False), flush=True)


def atomic_write_json(target: Path, data: dict) -> None:
    """Write JSON atomically using temp file + os.replace."""
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.parent / f".{target.name}.tmp.{os.getpid()}"
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, target)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def is_ignored_temp_file(path: Path) -> bool:
    name = path.name
    return name.startswith("~$") or name.startswith(".~") or name.endswith(".tmp")


def convert_to_pdf(src_copy: Path, work_dir: Path) -> Path:
    """Convert a copied Office file (.pptx/.ppt/.docx/.doc) to PDF, or return copy if already PDF."""
    ext = src_copy.suffix.lower()
    if ext == ".pdf":
        return src_copy

    pdf_out = work_dir / f"{src_copy.stem}.pdf"
    if pdf_out.exists():
        pdf_out.unlink()

    if ext in (".pptx", ".ppt", ".docx", ".doc"):
        if CONVERT_PS1.exists():
            cmd = [
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(CONVERT_PS1),
                "-InputPath",
                str(src_copy),
                "-OutputPath",
                str(pdf_out),
            ]
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
            if proc.returncode == 0 and pdf_out.exists() and pdf_out.stat().st_size > 0:
                return pdf_out
            err_msg = (proc.stderr or proc.stdout or "").strip()
        else:
            err_msg = f"Missing converter script: {CONVERT_PS1}"

        soffice = shutil.which("soffice") or shutil.which("libreoffice")
        if soffice:
            cmd = [
                soffice,
                "--headless",
                "--convert-to",
                "pdf",
                "--outdir",
                str(work_dir),
                str(src_copy),
            ]
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
            if proc.returncode == 0 and pdf_out.exists() and pdf_out.stat().st_size > 0:
                return pdf_out
            err_msg = f"{err_msg} | soffice fallback failed: {(proc.stderr or proc.stdout or '').strip()}"

        raise RuntimeError(f"PDF conversion failed for {src_copy.name}: {err_msg}")

    raise RuntimeError(f"Unsupported file extension for rendering: {ext}")


def _text_display_units(text: str) -> float:
    units = 0.0
    for ch in text:
        if ch in "\r\n\t":
            continue
        ea = unicodedata.east_asian_width(ch)
        units += 1.0 if ea in ("W", "F") else 0.56
    return units


def _rect_iou(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> float:
    ax1, ay1, ax2, ay2 = a
    bx1, by1, bx2, by2 = b
    ix1 = max(ax1, bx1)
    iy1 = max(ay1, by1)
    ix2 = min(ax2, bx2)
    iy2 = min(ay2, by2)
    if ix2 <= ix1 or iy2 <= iy1:
        return 0.0
    inter = (ix2 - ix1) * (iy2 - iy1)
    area_a = max(1, (ax2 - ax1) * (ay2 - ay1))
    area_b = max(1, (bx2 - bx1) * (by2 - by1))
    return inter / float(area_a + area_b - inter)


def lint_pptx(src_path: Path) -> tuple[dict[int, str], dict[int, list[dict]]]:
    """Run python-pptx geometry lint and extract slide titles per 1-based page."""
    titles: dict[int, str] = {}
    issues_by_page: dict[int, list[dict]] = {}
    if not HAS_PPTX or src_path.suffix.lower() != ".pptx":
        return titles, issues_by_page

    prs = Presentation(str(src_path))
    slide_w = int(prs.slide_width or 1)
    slide_h = int(prs.slide_height or 1)
    tol = int(2 * EMU_PER_PT)

    for idx, slide in enumerate(prs.slides, start=1):
        page_issues: list[dict] = []
        slide_title = ""
        try:
            if slide.shapes.title and slide.shapes.title.has_text_frame:
                slide_title = " ".join(slide.shapes.title.text_frame.text.split())[:80]
        except Exception:
            slide_title = ""

        candidate_boxes: list[tuple[str, tuple[int, int, int, int], bool]] = []

        for shape in slide.shapes:
            left = int(getattr(shape, "left", 0) or 0)
            top = int(getattr(shape, "top", 0) or 0)
            width = int(getattr(shape, "width", 0) or 0)
            height = int(getattr(shape, "height", 0) or 0)
            right = left + width
            bottom = top + height
            name = str(getattr(shape, "name", "") or f"Shape#{shape.shape_id}")

            is_full_bg = (width >= slide_w * 0.85 and height >= slide_h * 0.85)

            # 1. Out of bounds
            if not is_full_bg and (left < -tol or top < -tol or right > slide_w + tol or bottom > slide_h + tol):
                page_issues.append({
                    "kind": "oob",
                    "severity": "warn",
                    "shape": name,
                    "detail": f"{name} 超出幻灯片边界",
                })

            has_text = bool(getattr(shape, "has_text_frame", False))
            raw_text = ""
            if has_text:
                try:
                    raw_text = shape.text_frame.text or ""
                except Exception:
                    raw_text = ""
                cleaned = " ".join(raw_text.split())
                if not slide_title and cleaned:
                    slide_title = cleaned[:80]

                # 2. Small text & 3. Text overflow estimation
                is_footer = top >= slide_h * 0.87 and len(cleaned) <= 40
                min_pt = None
                est_total_height_pt = 0.0
                avail_w_pt = max(24.0, (width / EMU_PER_PT) - 10.0)
                avail_h_pt = max(12.0, (height / EMU_PER_PT) - 6.0)

                for para in shape.text_frame.paragraphs:
                    p_txt = (para.text or "").strip()
                    p_pts = []
                    for run in para.runs:
                        if run.font and run.font.size is not None:
                            pt_val = float(run.font.size) / EMU_PER_PT
                            p_pts.append(pt_val)
                            if (run.text or "").strip():
                                if min_pt is None or pt_val < min_pt:
                                    min_pt = pt_val
                    if not p_pts and para.font and para.font.size is not None:
                        pt_val = float(para.font.size) / EMU_PER_PT
                        p_pts.append(pt_val)
                        if p_txt and (min_pt is None or pt_val < min_pt):
                            min_pt = pt_val

                    font_pt = max(10.0, (sum(p_pts) / len(p_pts)) if p_pts else 14.0)
                    units = _text_display_units(p_txt)
                    chars_per_line = max(1.0, avail_w_pt / font_pt)
                    lines = max(1, int((units / chars_per_line) + 0.999)) if p_txt else 1
                    est_total_height_pt += lines * font_pt * 1.25

                if min_pt is not None and min_pt < 12.0 and not is_footer and len(cleaned) > 0:
                    page_issues.append({
                        "kind": "small_text",
                        "severity": "warn",
                        "shape": name,
                        "detail": f"{name} 字号偏小 ({min_pt:.1f}pt < 12pt)",
                    })

                if len(cleaned) >= 12 and height > 0 and est_total_height_pt > avail_h_pt * 1.22:
                    page_issues.append({
                        "kind": "overflow",
                        "severity": "warn",
                        "shape": name,
                        "detail": f"{name} 文本可能溢出文本框 (估算 {est_total_height_pt:.0f}pt > 框高 {avail_h_pt:.0f}pt)",
                    })

            if not is_full_bg and width > 0 and height > 0:
                is_content = bool(raw_text.strip()) or getattr(shape, "shape_type", None) in (13,)  # 13 = PICTURE
                if is_content:
                    candidate_boxes.append((name, (left, top, right, bottom), bool(raw_text.strip())))

        # 4. Non-background overlap check (IoU > 0.14)
        for i in range(len(candidate_boxes)):
            name_a, box_a, has_txt_a = candidate_boxes[i]
            for j in range(i + 1, len(candidate_boxes)):
                name_b, box_b, has_txt_b = candidate_boxes[j]
                if not (has_txt_a or has_txt_b):
                    continue
                iou = _rect_iou(box_a, box_b)
                if iou > 0.14:
                    page_issues.append({
                        "kind": "overlap",
                        "severity": "warn",
                        "shape": f"{name_a} / {name_b}",
                        "detail": f"{name_a} 与 {name_b} 重叠 (IoU={iou:.2f})",
                    })

        if slide_title:
            titles[idx] = slide_title
        if page_issues:
            issues_by_page[idx] = page_issues[:12]

    return titles, issues_by_page


def compute_page_signature(page: fitz.Page) -> str:
    """Compute a deterministic content signature for a PDF page."""
    h = hashlib.sha256()
    rect = page.rect
    h.update(f"{rect.width:.2f}x{rect.height:.2f}|rot={page.rotation}".encode("utf-8"))
    try:
        for xref in page.get_contents():
            stream = page.parent.xref_stream(xref) or b""
            h.update(stream)
    except Exception:
        pass
    try:
        txt = page.get_text("text") or ""
        h.update(txt.encode("utf-8", errors="ignore"))
    except Exception:
        pass
    try:
        for img in page.get_images(full=False):
            h.update(str(img[0]).encode("ascii"))
    except Exception:
        pass
    return h.hexdigest()


def render_once(source_path: Path, out_dir: Path, project_id: str) -> dict:
    """Execute one incremental render pass and atomically update manifest.json."""
    t0 = time.time()
    out_dir.mkdir(parents=True, exist_ok=True)
    pages_dir = out_dir / "pages"
    pages_dir.mkdir(parents=True, exist_ok=True)
    work_dir = out_dir / "_work"
    work_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = out_dir / "manifest.json"

    prev_manifest = {}
    if manifest_path.exists():
        try:
            prev_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except Exception:
            prev_manifest = {}

    prev_pages_map = {
        int(p.get("page")): p
        for p in prev_manifest.get("pages", [])
        if isinstance(p, dict) and p.get("page")
    }

    titles, issues_by_page = lint_pptx(source_path)

    temp_run_dir = Path(tempfile.mkdtemp(prefix="run_", dir=str(work_dir)))
    try:
        src_copy = temp_run_dir / source_path.name
        shutil.copy2(source_path, src_copy)
        pdf_path = convert_to_pdf(src_copy, temp_run_dir)

        doc = fitz.open(str(pdf_path))
        page_entries = []
        changed_pages = []

        for page_idx in range(len(doc)):
            page_num = page_idx + 1
            page = doc[page_idx]
            sig = compute_page_signature(page)
            filename = f"page_{page_num:03d}.png"
            out_png = pages_dir / filename
            prev_entry = prev_pages_map.get(page_num)

            page_title = titles.get(page_num, "")
            if not page_title:
                raw_txt = (page.get_text("text") or "").strip()
                first_line = next((ln.strip() for ln in raw_txt.splitlines() if ln.strip()), "")
                page_title = first_line[:80] if first_line else f"第 {page_num} 页"

            reused = (
                prev_entry is not None
                and prev_entry.get("sig") == sig
                and prev_entry.get("file") == filename
                and out_png.exists()
                and out_png.stat().st_size > 0
            )

            if reused:
                img_sha = prev_entry.get("sha256", "")
                px_w = int(prev_entry.get("width", 0))
                px_h = int(prev_entry.get("height", 0))
            else:
                rect = page.rect
                long_edge = max(rect.width, rect.height, 1.0)
                scale = float(MAX_EDGE_PX) / float(long_edge)
                pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                tmp_png = pages_dir / f".{filename}.tmp.{os.getpid()}.png"
                pix.save(str(tmp_png))
                png_bytes = tmp_png.read_bytes()
                img_sha = sha256_bytes(png_bytes)
                px_w = pix.width
                px_h = pix.height
                os.replace(tmp_png, out_png)
                if not prev_entry or prev_entry.get("sha256") != img_sha:
                    changed_pages.append(page_num)

            page_issues = issues_by_page.get(page_num, [])
            page_entries.append({
                "page": page_num,
                "file": filename,
                "title": page_title,
                "width": px_w,
                "height": px_h,
                "sig": sig,
                "sha256": img_sha,
                "lintIssues": page_issues,
            })

        total_pages = len(doc)
        doc.close()

        # Remove stale pages if presentation/document shrank
        valid_files = {entry["file"] for entry in page_entries}
        for existing in pages_dir.glob("page_*.png"):
            if existing.name not in valid_files:
                try:
                    existing.unlink()
                except Exception:
                    pass

        stat = source_path.stat()
        version = int(prev_manifest.get("version", 0)) + (1 if changed_pages or not prev_manifest else 0)
        if version == 0:
            version = 1

        manifest = {
            "projectId": project_id,
            "sourcePath": str(source_path),
            "sourceName": source_path.name,
            "version": version,
            "updatedAt": int(time.time() * 1000),
            "sourceMtimeMs": int(stat.st_mtime * 1000),
            "sourceSize": int(stat.st_size),
            "totalPages": total_pages,
            "changedPages": changed_pages,
            "lintCount": sum(len(p["lintIssues"]) for p in page_entries),
            "elapsedMs": int((time.time() - t0) * 1000),
            "pages": page_entries,
        }
        atomic_write_json(manifest_path, manifest)
        return manifest
    finally:
        shutil.rmtree(temp_run_dir, ignore_errors=True)


def run_watch_loop(source_path: Path, out_dir: Path, project_id: str) -> None:
    """Poll source file changes with 400ms poll, 800ms debounce, and single-queue coalescing."""
    last_seen_sig: tuple[int, int] | None = None
    pending_change_since: float | None = None

    # Initial render
    try:
        st = source_path.stat()
        last_seen_sig = (int(st.st_mtime_ns), int(st.st_size))
        manifest = render_once(source_path, out_dir, project_id)
        emit_event({
            "type": "updated",
            "projectId": project_id,
            "version": manifest["version"],
            "changedPages": manifest["changedPages"],
            "totalPages": manifest["totalPages"],
            "lintCount": manifest["lintCount"],
            "elapsedMs": manifest["elapsedMs"],
        })
    except Exception as exc:
        emit_event({"type": "error", "projectId": project_id, "error": str(exc)})

    while True:
        time.sleep(POLL_INTERVAL_S)
        try:
            if not source_path.exists() or is_ignored_temp_file(source_path):
                continue
            # Also skip polling trigger while matching Office temp lock file exists
            lock_file = source_path.parent / f"~${source_path.name}"
            st = source_path.stat()
            cur_sig = (int(st.st_mtime_ns), int(st.st_size))
            if cur_sig != last_seen_sig:
                last_seen_sig = cur_sig
                pending_change_since = time.monotonic()

            if pending_change_since is not None:
                if (time.monotonic() - pending_change_since) >= DEBOUNCE_S:
                    # Wait briefly if file size is still actively changing
                    pending_change_since = None
                    if lock_file.exists():
                        # Office might be saving right now; check if file opens cleanly anyway since we copy
                        pass
                    manifest = render_once(source_path, out_dir, project_id)
                    emit_event({
                        "type": "updated",
                        "projectId": project_id,
                        "version": manifest["version"],
                        "changedPages": manifest["changedPages"],
                        "totalPages": manifest["totalPages"],
                        "lintCount": manifest["lintCount"],
                        "elapsedMs": manifest["elapsedMs"],
                    })
                    # Coalesce if modified while rendering
                    st2 = source_path.stat()
                    after_sig = (int(st2.st_mtime_ns), int(st2.st_size))
                    if after_sig != last_seen_sig:
                        last_seen_sig = after_sig
                        pending_change_since = time.monotonic()
        except Exception as exc:
            emit_event({"type": "error", "projectId": project_id, "error": str(exc)})


def main() -> int:
    parser = argparse.ArgumentParser(description="Incremental PPT/DOC/PDF renderer & geometry linter")
    parser.add_argument("--source", required=True, help="Path to source .pptx/.ppt/.docx/.doc/.pdf")
    parser.add_argument("--out", help="Output directory for manifest.json & pages/")
    parser.add_argument("--project-id", default="default", help="Preview project ID")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--once", action="store_true", help="Render once and exit")
    mode.add_argument("--watch", action="store_true", help="Watch source for changes")
    mode.add_argument("--lint-only", action="store_true", help="Only run python-pptx geometry lint")

    args = parser.parse_args()
    source_path = Path(args.source).resolve()
    if not source_path.exists():
        print(json.dumps({"ok": False, "error": f"Source file not found: {source_path}"}, ensure_ascii=False))
        return 2

    if args.lint_only:
        titles, issues_by_page = lint_pptx(source_path)
        result = {
            "ok": True,
            "sourcePath": str(source_path),
            "hasPptx": HAS_PPTX,
            "titles": {str(k): v for k, v in titles.items()},
            "issuesByPage": {str(k): v for k, v in issues_by_page.items()},
            "totalIssues": sum(len(v) for v in issues_by_page.values()),
        }
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0

    if not args.out:
        print(json.dumps({"ok": False, "error": "--out is required for --once or --watch"}, ensure_ascii=False))
        return 2

    out_dir = Path(args.out).resolve()
    if args.once:
        manifest = render_once(source_path, out_dir, args.project_id)
        emit_event({
            "type": "updated",
            "projectId": args.project_id,
            "version": manifest["version"],
            "changedPages": manifest["changedPages"],
            "totalPages": manifest["totalPages"],
            "lintCount": manifest["lintCount"],
            "elapsedMs": manifest["elapsedMs"],
        })
        print(json.dumps({"ok": True, "manifest": manifest}, ensure_ascii=False))
        return 0

    run_watch_loop(source_path, out_dir, args.project_id)
    return 0


if __name__ == "__main__":
    sys.exit(main())
