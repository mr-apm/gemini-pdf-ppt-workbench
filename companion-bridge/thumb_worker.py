#!/usr/bin/env python3
"""Persistent stdio JPEG thumbnail generator for Gemini Companion Bridge."""
import json
import os
import sys
from PIL import Image, ImageOps


def make_thumbnail(src: str, dst: str, max_w: int = 360) -> None:
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    tmp = f"{dst}.tmp.{os.getpid()}.jpg"
    with Image.open(src) as img:
        img = ImageOps.exif_transpose(img)
        if img.mode in ("RGBA", "LA", "PA") or (img.mode == "P" and "transparency" in img.info):
            rgba = img.convert("RGBA")
            bg = Image.new("RGB", rgba.size, (255, 255, 255))
            bg.paste(rgba, mask=rgba.split()[3])
            rgb = bg
        elif img.mode != "RGB":
            rgb = img.convert("RGB")
        else:
            rgb = img.copy()

        rgb.thumbnail((max_w, max_w), Image.Resampling.LANCZOS)
        rgb.save(tmp, format="JPEG", quality=78, optimize=True)
    os.replace(tmp, dst)


def main() -> None:
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        req_id = ""
        try:
            job = json.loads(raw)
            req_id = str(job.get("id", ""))
            src = str(job.get("src", ""))
            dst = str(job.get("dst", ""))
            max_w = max(80, min(800, int(job.get("max_w", 360))))
            make_thumbnail(src, dst, max_w)
            sys.stdout.write(json.dumps({"id": req_id, "ok": True}, ensure_ascii=False) + "\n")
        except Exception as exc:
            sys.stdout.write(json.dumps({"id": req_id, "ok": False, "error": str(exc)}, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
