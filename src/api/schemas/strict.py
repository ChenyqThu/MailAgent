"""Shared strict Pydantic / SQLite int64 validation primitives for REST request schemas.

Centralises the SQLite signed 64-bit integer ceiling (``2**63 - 1``) and strict
non-coercive boolean/integer annotations so endpoints reject ``bool``-as-``int``,
string coercion (``"true"`` / ``"1"``), and int64 overflows cleanly at validation time.
"""

from __future__ import annotations

from typing import Annotated, Final, TypeGuard

from pydantic import Field, StrictBool, StrictInt

SQLITE_INT64_MAX: Final[int] = (1 << 63) - 1  # 9_223_372_036_854_775_807

StrictPositiveSQLiteId = Annotated[StrictInt, Field(ge=1, le=SQLITE_INT64_MAX)]
StrictNonNegativeSQLiteId = Annotated[StrictInt, Field(ge=0, le=SQLITE_INT64_MAX)]


def is_strict_sqlite_id(value: object, *, allow_zero: bool = False) -> TypeGuard[int]:
    """Return True iff ``value`` is a strict ``int`` (not ``bool``) within SQLite int64 bounds."""
    lower = 0 if allow_zero else 1
    return type(value) is int and lower <= value <= SQLITE_INT64_MAX


__all__ = [
    "SQLITE_INT64_MAX",
    "StrictBool",
    "StrictInt",
    "StrictPositiveSQLiteId",
    "StrictNonNegativeSQLiteId",
    "is_strict_sqlite_id",
]
