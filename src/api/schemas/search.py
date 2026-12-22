"""``GET /api/search`` 和 ``GET /api/search/similar`` 的响应模型。

字段含义见 docs/plans/search-optimization/contract.md。
"""

from __future__ import annotations

from typing import Literal, Optional, Union

from pydantic import BaseModel

SearchKind = Literal["mail", "teams", "matter", "file", "person"]


class SearchSegment(BaseModel):
    """一段纯文本；``hit`` 只在命中时出现。"""

    t: str
    hit: Optional[bool] = None


class SearchThreadMail(BaseModel):
    internal_id: int
    who: str
    date: str
    snippet: list[SearchSegment]


class SearchItemBase(BaseModel):
    id: str
    who: str
    who_hit: bool
    title: list[SearchSegment]
    snippet: list[SearchSegment]
    matched: Literal["name", "title", "who", "filename", "body", "attachment"]
    date: Optional[str]


class SearchMailRef(BaseModel):
    internal_id: int
    mailbox: Optional[str]


class SearchMailItem(SearchItemBase):
    kind: Literal["mail"]
    ref: SearchMailRef
    thread: Optional[list[SearchThreadMail]] = None
    thread_count: Optional[int] = None
    filename: Optional[str] = None


class SearchTeamsRef(BaseModel):
    conversation_id: str
    message_id: int
    thread_root_id: Optional[int]
    chat_type: str


class SearchTeamsItem(SearchItemBase):
    kind: Literal["teams"]
    ref: SearchTeamsRef
    chat_title: Optional[str]
    day_count: int


class SearchMatterRef(BaseModel):
    public_id: str


class SearchMatterItem(SearchItemBase):
    kind: Literal["matter"]
    ref: SearchMatterRef
    status: str


class SearchFileRef(BaseModel):
    file_id: int


class SearchFileItem(SearchItemBase):
    kind: Literal["file"]
    ref: SearchFileRef
    ext: str
    folder: str


class SearchPersonRef(BaseModel):
    contact_id: int


class SearchPersonItem(SearchItemBase):
    kind: Literal["person"]
    ref: SearchPersonRef
    email: Optional[str]
    org: Optional[str]


SearchItem = Union[
    SearchMailItem, SearchTeamsItem, SearchMatterItem, SearchFileItem, SearchPersonItem
]


class SearchCondition(BaseModel):
    raw: str
    field: str
    value: Optional[str] = None
    since: Optional[str] = None
    until: Optional[str] = None


class SearchQueryInfo(BaseModel):
    terms: list[str]
    conditions: list[SearchCondition]
    sort: Literal["default", "date", "oldest"]
    warnings: list[str]


class SearchCounts(BaseModel):
    all: int
    mail: int
    teams: int
    matter: int
    file: int
    person: int
    weak: int


class SearchMonth(BaseModel):
    month: str
    count: int


class UnifiedSearchData(BaseModel):
    query: SearchQueryInfo
    counts: SearchCounts
    failed: list[SearchKind]
    best: list[SearchItem]
    months: list[SearchMonth]
    items: list[SearchItem]
    offset: int
    total: int
    snapshot: str
    took_ms: int


class SimilarSearchData(BaseModel):
    available: bool
    items: list[SearchItem]
    has_more: bool
