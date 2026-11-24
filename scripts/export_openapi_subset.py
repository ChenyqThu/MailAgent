"""Export OpenAPI JSON Schema subset for SuccessEnvelope-typed routes (Wave 4B codegen pilot)."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# Allow importing app in isolated/CI shells without .env
os.environ.setdefault("NOTION_TOKEN", "openapi-dummy")
os.environ.setdefault("EMAIL_DATABASE_ID", "openapi-dummy")
os.environ.setdefault("USER_EMAIL", "openapi@example.test")
os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")


def _strip_nested_titles(schema: Any, *, is_component_root: bool = False) -> Any:
    """Strip Pydantic field-level `title` metadata so json-schema-to-typescript avoids Status1..N aliases."""
    if isinstance(schema, list):
        return [_strip_nested_titles(item, is_component_root=False) for item in schema]
    if not isinstance(schema, dict):
        return schema

    out: dict[str, Any] = {}
    for key, value in schema.items():
        if key == "title" and not is_component_root:
            continue
        if key in ("properties", "$defs", "definitions") and isinstance(value, dict):
            # Keep actual field names inside `properties` (e.g. a model field named `title`).
            out[key] = {
                prop_name: _strip_nested_titles(prop_schema, is_component_root=False)
                for prop_name, prop_schema in value.items()
            }
        elif key in ("items", "additionalProperties", "not", "contains") and isinstance(
            value, (dict, list)
        ):
            out[key] = _strip_nested_titles(value, is_component_root=False)
        elif key in ("anyOf", "oneOf", "allOf", "prefixItems") and isinstance(value, list):
            out[key] = [_strip_nested_titles(sub, is_component_root=False) for sub in value]
        else:
            out[key] = value
    return out


def extract_typed_envelope_openapi() -> dict:
    from src.api.app import app

    full = app.openapi()
    raw_schemas = full.get("components", {}).get("schemas", {})
    schemas = {
        k: _strip_nested_titles(v, is_component_root=True)
        for k, v in sorted(raw_schemas.items())
    }
    typed_roots = sorted(name for name in schemas if name.startswith("SuccessEnvelope_"))
    return {
        "openapi": full.get("openapi", "3.1.0"),
        "typed_envelope_count": len(typed_roots),
        "typed_roots": typed_roots,
        "components": {"schemas": schemas},
    }


def main() -> int:
    payload = extract_typed_envelope_openapi()
    if len(sys.argv) > 1 and sys.argv[1] != "-":
        out_path = Path(sys.argv[1])
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    else:
        print(json.dumps(payload, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
