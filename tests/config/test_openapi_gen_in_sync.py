"""静态闸: Python FastAPI OpenAPI SuccessEnvelope_* 与前端生成的 openapi.gen.ts 保持 100% 同步."""

from __future__ import annotations

import os
import re
from pathlib import Path

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.api.app import app  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[2]
OPENAPI_GEN_TS = REPO_ROOT / "frontend" / "src" / "shared" / "types" / "openapi.gen.ts"

_INTERFACE_HEADER_RE = re.compile(
    r"^export\s+interface\s+TypedEnvelopeRegistry\s*\{", re.MULTILINE
)
_PROPERTY_KEY_RE = re.compile(
    r"""^\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z0-9_.\-]+))\s*:"""
)


def _extract_generated_registry_keys(ts_source: str) -> set[str]:
    match = _INTERFACE_HEADER_RE.search(ts_source)
    assert match is not None, (
        "TypedEnvelopeRegistry interface missing from frontend/src/shared/types/openapi.gen.ts"
    )
    keys: set[str] = set()
    for line in ts_source[match.end() :].splitlines():
        if line.startswith("}"):
            break
        prop = _PROPERTY_KEY_RE.match(line)
        if prop is not None:
            keys.add(prop.group(1) or prop.group(2) or prop.group(3))
    return keys


def test_python_openapi_envelopes_match_generated_typescript_registry():
    """Fail immediately when backend SuccessEnvelope_* schemas drift from openapi.gen.ts."""
    assert OPENAPI_GEN_TS.exists(), (
        f"Missing {OPENAPI_GEN_TS}; run `pnpm --dir frontend run gen:openapi`."
    )

    schemas = app.openapi().get("components", {}).get("schemas", {})
    expected_keys = {name for name in schemas if name.startswith("SuccessEnvelope_")}
    assert len(expected_keys) >= 280, (
        f"expected >=280 SuccessEnvelope_* schemas in app.openapi(), got {len(expected_keys)}"
    )

    generated_keys = _extract_generated_registry_keys(
        OPENAPI_GEN_TS.read_text(encoding="utf-8")
    )

    missing_in_ts = sorted(expected_keys - generated_keys)
    stale_in_ts = sorted(generated_keys - expected_keys)
    assert not missing_in_ts and not stale_in_ts, (
        "Python OpenAPI SuccessEnvelope_* schemas are out of sync with "
        "frontend/src/shared/types/openapi.gen.ts; run `pnpm --dir frontend run gen:openapi`. "
        f"missing_in_ts={missing_in_ts}, stale_in_ts={stale_in_ts}"
    )
