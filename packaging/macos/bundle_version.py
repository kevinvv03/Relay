"""Keep new builds above the legacy CFBundleVersion range (1 through 3)."""


def build_number(version: str) -> str:
    major, minor, patch = map(int, version.split("."))
    if major > 9995 or minor > 99 or patch > 99:
        raise ValueError("Version does not fit CFBundleVersion")
    return f"{major + 4}.{minor}.{patch}"
