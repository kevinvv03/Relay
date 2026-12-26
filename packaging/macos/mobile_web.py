"""Embed only the deployable Expo entry point, script and hashed static assets."""

import base64
import json
import os
import re
from pathlib import Path
from urllib.parse import urlsplit


def package_mobile_web(root: Path, target: Path) -> None:
    origin = os.getenv("RELAY_TRUSTED_WEB_ORIGIN", "").strip().rstrip("/")
    if origin:
        parsed = urlsplit(origin)
        if (
            parsed.scheme != "https"
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path
            or parsed.query
            or parsed.fragment
            or origin != "https://" + parsed.netloc
        ):
            raise ValueError("Set RELAY_TRUSTED_WEB_ORIGIN to a trusted HTTPS origin")
    files: dict[str, str] = {}
    for src in root.rglob("*"):
        if src.is_symlink():
            raise ValueError("Unexpected symlink in mobile export")
        if not src.is_file():
            continue
        path = src.relative_to(root).as_posix()
        if path == "index.html":
            route = "/connect"
        elif re.fullmatch(r"_expo/static/js/web/index-[a-f0-9]{32}\.js", path):
            route = "/" + path
        elif re.fullmatch(r"assets/[a-zA-Z0-9_@/-]+\.[a-f0-9]{32}\.(ttf|png)", path):
            route = "/" + path
        else:
            continue
        files[route] = base64.b64encode(src.read_bytes()).decode("ascii")
    if "/connect" not in files or not any(k.endswith(".ttf") for k in files):
        raise ValueError("Missing Expo web entry point or fonts")
    entry = base64.b64decode(files["/connect"]).decode("utf-8")
    scripts = re.findall(r'<script src="([^"]+)"', entry)
    if len(scripts) != 1 or scripts[0] not in files:
        raise ValueError("Expected one packaged Expo script")
    target.write_text(json.dumps({"origin": origin, "files": files}, separators=(",", ":")))
