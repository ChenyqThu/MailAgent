"""报告组装器 —— LLM draft + 邮件 brief → 完整 ReportDoc 块（**代码权威回填**）。

防幻觉纪律（同 DailyDigest）：LLM 只写文案（headline/overview/section intro/
key_points/highlights）+ 分组（email_refs = internal_id）。**邮件的事实数据
（主题/发件人/链接/时间）+ counts 统计卡，全部由代码从 brief 回填**；LLM 给的
email_refs 必须命中真实 brief，否则丢弃。LLM 出错爆炸半径限定在文案。

事项（S5）走**同一套**纪律：LLM 只给 matter_refs（public_id）+ 一句汇总，事项的事实
（状态 / 进度 / 在等谁 / 下一步）由代码从 MatterBrief 回填；幻觉 public_id 直接丢弃。
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Dict, List, Optional, Sequence, Set

from src.reports import models as m
from src.reports.data import (
    ReportEmailBrief,
    TeamsReportContext,
    fetch_teams_report_context,
    group_for_report,
    sanitize_teams_human_label,
)
from src.reports.matter_data import MatterBrief, matter_stats
from src.reports.summarizer import ReportDraft
from src.teams.public_sanitize import clean_teams_public_label, redact_teams_sensitive_urls

# section.summary 内的跳转标记：[锚文本](#email-<internal_id>)。
_SUMMARY_LINK_RE = re.compile(r"\[([^\]]+)\]\(#email-(\d+)\)")

_WEEKDAY_CN = "一二三四五六日"

_TITLE_BY_CADENCE = {"daily": "邮件日报", "weekly": "邮件周报", "monthly": "邮件月报"}
# 滚动窗口（遵循 window_hours，跑的时刻往前推 N 小时）→ 标"过去 N"。
_SPAN_BY_CADENCE = {"daily": "过去 24 小时", "weekly": "过去 7 天", "monthly": "过去 30 天"}

# stat_row 规格（key 与 compute_report_counts 对齐）。urgent 已排除已回复+含置顶 = 真待办；
# 「已回复 / 已发出」让处理产出一目了然（已回复=收到且回了的，已发出=本窗口你发出的封数）。
_STAT_SPEC = [
    ("total", "总邮件", m.TONE_NEUTRAL),
    ("unread", "未读", m.TONE_INFO),
    ("urgent", "待你处理", m.TONE_CRITICAL),
    ("replied", "已回复", m.TONE_SUCCESS),
    ("sent", "已发出", m.TONE_INFO),
    ("ai_handled", "AI 已处理", m.TONE_NEUTRAL),
]

_ALLOWED_ICONS = {"alert", "check", "info", "inbox", "star", "archive"}
_SECTION_ICON_FALLBACK = {"attention": "alert", "handled": "check", "fyi": "inbox"}

# fallback（LLM 不可用）模式每组明细上限，避免 FYI 刷屏。
_FALLBACK_SECTION_CAP = 25

# 事项区渲染条目上限。取数层给到 30 条是**喂 LLM 的候选池**；报告里铺 30 张事项卡片
# 就把「先看事」变成又一份长清单，故渲染侧另设一道上限。
_MATTER_SECTION_CAP = 12


def _subtitle(report_date: str, cadence: str, now: datetime) -> tuple[str, str]:
    # weekday 从 report_date（覆盖日，通常是昨天）推导 —— 不用 now（生成日），
    # 否则"昨天的报告"会标成今天的星期。
    weekday = ""
    try:
        dt = datetime.strptime(report_date, "%Y-%m-%d")
        date_str = f"{dt.year}年{dt.month}月{dt.day}日"
        weekday = f"周{_WEEKDAY_CN[dt.weekday()]}"
    except (ValueError, TypeError):
        date_str = report_date
    span = _SPAN_BY_CADENCE.get(cadence, "")
    subtitle = f"{date_str} · {span}" if span else date_str
    return subtitle, weekday


def _stat_row(
    counts: Dict[str, Any],
    matter_briefs: Sequence[MatterBrief] = (),
    teams_context: Optional[TeamsReportContext] = None,
) -> Dict[str, Any]:
    """统计卡。事项在场时**追加**两格（PRD R3：不改 stat_row schema，只多两个 stat）。"""
    stats = [
        m.stat(key, label, int(counts.get(key, 0)), tone) for key, label, tone in _STAT_SPEC
    ]
    if matter_briefs:
        mc = matter_stats(matter_briefs)
        stats.append(m.stat("matters_active", "推进中", mc["matters_active"], m.TONE_INFO))
        stats.append(
            m.stat("matters_attention", "需你决策", mc["matters_attention"], m.TONE_WARN)
        )
    if teams_context is not None:
        stats.append(
            m.stat(
                "teams_attention",
                "Teams 待关注",
                int(teams_context.attention_open_count),
                m.TONE_WARN,
            )
        )
        if int(getattr(teams_context, "meetings_attended_count", 0) or 0) > 0:
            stats.append(
                m.stat(
                    "teams_meetings",
                    "Teams 会议",
                    int(teams_context.meetings_attended_count),
                    m.TONE_INFO,
                )
            )
        if int(getattr(teams_context, "transcripts_archived_count", 0) or 0) > 0:
            stats.append(
                m.stat(
                    "teams_transcripts",
                    "逐字稿归档",
                    int(teams_context.transcripts_archived_count),
                    m.TONE_SUCCESS,
                )
            )
    return m.stat_row(stats)


def _sanitize_summary(summary: str, valid_ids: Set[int]) -> str:
    """防幻觉：把 summary 里指向不存在邮件的 [锚文本](#email-<id>) 降级为纯锚文本。

    valid_ids = 本报告候选集（真实 brief 的 internal_id）。命中 → 保留跳转；
    未命中（LLM 编造的 id）→ 去掉 [..](#email-..) 包裹只留锚文本（§3.3）。
    **bold** 等其他标记原样保留（前端 renderSummary 解析）。
    """

    def _repl(match: "re.Match[str]") -> str:
        anchor, sid = match.group(1), match.group(2)
        try:
            iid = int(sid)
        except ValueError:
            return anchor
        return match.group(0) if iid in valid_ids else anchor

    return _SUMMARY_LINK_RE.sub(_repl, summary)


def _is_fyi_section(sec: Dict[str, Any]) -> bool:
    """FYI / 通知类 section 的识别 —— 重排时整组移到报告末尾（看过即可，避免海量
    list 把上面的关键信息淹没）。LLM 正常用 id='fyi' + icon='inbox'（prompt + schema
    已约定）；多重判据兜底，某次没严格遵守也能识别，不至于把 FYI 留在报告中部。"""
    sid = (sec.get("id") or "").strip().lower()
    icon = (sec.get("icon") or "").strip().lower()
    title = sec.get("title") or ""
    return "fyi" in sid or icon == "inbox" or "FYI" in title.upper()


def _is_attention_section(sec: Dict[str, Any]) -> bool:
    """"需要你亲自关注"类 section —— 行动 / 决策项，排在 callout 之后、key_points 之前
    （最该拍板的事先看）。id=attention/alert 或 icon=alert 命中；识别不到时归入 other，
    key_points 则落到正文最前（仍优于沉底）。"""
    sid = (sec.get("id") or "").strip().lower()
    icon = (sec.get("icon") or "").strip().lower()
    return sid in {"attention", "alert"} or icon == "alert"


#: badge_keys → 旧 badges 的中文文本；badges 只为还没迁完的前端保留。
_LEGACY_BADGE_TEXT = {"replied": "已回复", "flagged": "已标旗", "pinned": "置顶"}


def _email_item(b: ReportEmailBrief) -> Dict[str, Any]:
    # 状态 → badge_keys（REPORT_EMAIL_BADGES，前端按界面语言显示）：已处理/答复一目了然。
    badge_keys: List[str] = []
    if b.replied:
        badge_keys.append("replied")
    if b.is_flagged:
        badge_keys.append("flagged")
    if b.is_pinned:
        badge_keys.append("pinned")
    badges = [_LEGACY_BADGE_TEXT[key] for key in badge_keys]
    return m.email_item(
        internal_id=b.internal_id,
        subject=b.subject,
        sender_name=b.sender_name,
        time=b.date_received,
        sender_addr=b.sender_addr or None,
        category=b.category or None,
        priority=b.priority or None,
        ai_summary=b.ai_summary or None,
        ai_action=b.action_type or None,
        notion_page_id=b.notion_page_id,
        badges=badges or None,
        badge_keys=badge_keys or None,
    )


def _matter_item(b: MatterBrief) -> Dict[str, Any]:
    return m.matter_item(
        public_id=b.public_id,
        title=b.title,
        status=b.status,
        health=b.health,
        priority=b.priority,
        due_at=b.due_at,
        summary=b.current_summary or None,
        progress={"done": b.goal_done, "total": b.goal_total},
        waiting_on=b.waiting_on or None,
        next_action=(b.open_actions[0] if b.open_actions else None),
        signal_count=b.signal_count,
    )


def _matter_blocks(
    briefs: Sequence[MatterBrief],
    *,
    refs: Sequence[str] = (),
    summary: str = "",
    valid_email_ids: Set[int] = frozenset(),
) -> List[Dict[str, Any]]:
    """「事项进展」区：section + matter_item 条目。

    条目顺序 = LLM 的 ``matter_refs``（**幻觉 public_id 直接丢弃**，同 email_refs 纪律）；
    LLM 没给（或全是幻觉）→ 退回取数层的重要度序。briefs 为空 → 返回空列表，
    整段不出现（不是渲染一个空框）。
    """
    if not briefs:
        return []
    by_id = {b.public_id: b for b in briefs}
    ordered: List[MatterBrief] = []
    seen: Set[str] = set()
    for ref in refs:
        brief = by_id.get(str(ref).strip())
        if brief is not None and brief.public_id not in seen:
            ordered.append(brief)
            seen.add(brief.public_id)
    if not ordered:
        ordered = list(briefs)
    ordered = ordered[:_MATTER_SECTION_CAP]

    text = _sanitize_summary(summary.strip(), valid_email_ids) if summary.strip() else ""
    blocks: List[Dict[str, Any]] = [
        m.section(
            "matters",
            "事项进展",
            "star",
            None if text else f"共 {len(ordered)} 件在推进 / 需推动的事项",
            text or None,
        )
    ]
    blocks.extend(_matter_item(b) for b in ordered)
    return blocks


def _resolve_teams_context(
    teams_context: Optional[TeamsReportContext],
    window_start: str,
    window_end: str,
    *,
    sync_store_db_path: Optional[str] = None,
) -> Optional[TeamsReportContext]:
    if teams_context is not None:
        return teams_context
    try:
        from src.config import config as app_config

        sync_db = sync_store_db_path or getattr(app_config, "sync_store_db_path", "")
        if not sync_db:
            return None
        return fetch_teams_report_context(
            sync_db,
            window_start,
            window_end,
        )
    except Exception:  # noqa: BLE001 — graceful no-op when Teams DB absent/unconfigured
        return None


def _teams_blocks(teams_context: Optional[TeamsReportContext]) -> List[Dict[str, Any]]:
    """Teams 摘要区：仅使用既有公开 block 类型 + 跳转元数据，Teams 未启用或无数据时返回空列表。"""
    if teams_context is None:
        return []
    meetings_cnt = int(getattr(teams_context, "meetings_attended_count", 0) or 0)
    transcripts_cnt = int(getattr(teams_context, "transcripts_archived_count", 0) or 0)
    recent_meetings = list(getattr(teams_context, "recent_meetings", ()) or ())
    if (
        not teams_context.digests
        and teams_context.attention_open_count <= 0
        and not teams_context.top_conversations
        and meetings_cnt <= 0
        and transcripts_cnt <= 0
    ):
        return []

    parts: List[str] = []
    if teams_context.top_conversations:
        total_msgs = sum(int(c.get("message_count") or 0) for c in teams_context.top_conversations)
        parts.append(f"活跃会话 {len(teams_context.top_conversations)} 个（{total_msgs} 条消息）")
    if meetings_cnt > 0:
        parts.append(f"会议 {meetings_cnt} 场")
    if transcripts_cnt > 0:
        parts.append(f"逐字稿归档 {transcripts_cnt} 份")
    if teams_context.digests:
        parts.append(f"摘要 {len(teams_context.digests)} 条")
    if teams_context.attention_open_count > 0:
        parts.append(f"待关注 {teams_context.attention_open_count} 项")
    intro = " · ".join(parts) if parts else "Teams 会话摘要"

    attn_meta: List[Dict[str, Any]] = []
    attn_lines: List[str] = []
    for item in teams_context.attention_items[:5]:
        cid = str(item.get("conversation_id") or "")
        title = clean_teams_public_label(
            sanitize_teams_human_label(item.get("title"), fallback="Teams 会话"),
            fallback="Teams 会话",
        )
        sender = clean_teams_public_label(
            sanitize_teams_human_label(item.get("sender_name"), fallback=""),
            fallback="",
        )
        preview = redact_teams_sensitive_urls(str(item.get("content_text") or "")).strip()[:80].strip()
        raw_mid = item.get("trigger_message_id")
        trig_mid = int(raw_mid) if raw_mid is not None else None
        attn_lines.append(f"- {title}: {sender} {preview}".strip())
        attn_meta.append(
            {
                "kind": "attention",
                "conversation_id": cid,
                "trigger_message_id": trig_mid,
                "title": title,
                "sender_name": sender,
                "preview": preview,
            }
        )

    points: List[str] = []
    highlight_meta: List[Dict[str, Any]] = []
    for mtg in recent_meetings[:5]:
        cid = str(mtg.get("conversation_id") or "")
        title = clean_teams_public_label(
            sanitize_teams_human_label(mtg.get("title"), fallback="Teams 会议"),
            fallback="Teams 会议",
        )
        tid = mtg.get("transcript_id")
        entry_cnt = int(mtg.get("entry_count") or 0)
        if tid is not None:
            points.append(f"会议「{title}」：已归档逐字稿（{entry_cnt} 条发言）")
        else:
            points.append(f"会议「{title}」")
        highlight_meta.append(
            {
                "kind": "meeting",
                "conversation_id": cid,
                "title": title,
                "transcript_id": int(tid) if tid is not None else None,
                "entry_count": entry_cnt,
            }
        )
    for d in teams_context.digests[:5]:
        cid = str(d.get("conversation_id") or "")
        title = clean_teams_public_label(
            sanitize_teams_human_label(d.get("title"), fallback="Teams 会话"),
            fallback="Teams 会话",
        )
        text = redact_teams_sensitive_urls(str(d.get("summary_text") or "").strip())
        raw_last = d.get("last_message_id")
        last_mid = int(raw_last) if raw_last is not None else None
        if text:
            points.append(f"{title}：{text}")
            highlight_meta.append(
                {
                    "kind": "digest",
                    "conversation_id": cid,
                    "message_id": last_mid,
                    "title": title,
                    "summary": text,
                }
            )
    for c in teams_context.top_conversations[:5]:
        cid = str(c.get("conversation_id") or "")
        title = clean_teams_public_label(
            sanitize_teams_human_label(c.get("title"), fallback="Teams 会话"),
            fallback="Teams 会话",
        )
        cnt = int(c.get("message_count") or 0)
        points.append(f"活跃会话「{title}」：{cnt} 条消息")
        highlight_meta.append(
            {
                "kind": "conversation",
                "conversation_id": cid,
                "title": title,
                "chat_type": c.get("chat_type"),
                "message_count": cnt,
            }
        )

    sec_block = m.section("teams", "Teams 动态", "info", intro)
    sec_block["meetings_attended_count"] = meetings_cnt
    sec_block["transcripts_archived_count"] = transcripts_cnt
    sec_block["teams_items"] = [*attn_meta, *highlight_meta]

    blocks: List[Dict[str, Any]] = [sec_block]
    if attn_lines:
        attn_block = m.callout(
            "\n".join(attn_lines),
            m.TONE_WARN,
            f"Teams 待关注（{teams_context.attention_open_count}）",
        )
        attn_block["items"] = attn_meta
        blocks.append(attn_block)

    if points:
        kp_block = m.key_points(points, "Teams 重点动态")
        kp_block["teams_items"] = highlight_meta
        blocks.append(kp_block)
    return blocks


def assemble_report_doc(
    *,
    draft: ReportDraft,
    briefs: List[ReportEmailBrief],
    counts: Dict[str, Any],
    agent_id: str,
    cadence: str,
    report_date: str,
    window_start: str,
    window_end: str,
    generated_at: str,
    model: str,
    now: datetime,
    matter_briefs: Sequence[MatterBrief] = (),
    teams_context: Optional[TeamsReportContext] = None,
    sync_store_db_path: Optional[str] = None,
) -> m.ReportDoc:
    """LLM draft → ReportDoc。email_refs 校验回真实 brief，每封最多出现一次。

    发件箱（outbound）排除出 brief_map —— 即便 LLM 误把已发出的 id 放进 email_refs，
    也不会渲染成条目（它只用于统计 + 上下文）。

    ``matter_briefs`` 为空（flag off / 取数失败 / 窗口内无事项）→ 无事项区、无空框。
    """
    brief_map = {b.internal_id: b for b in briefs if not b.is_outbound}
    subtitle, weekday = _subtitle(report_date, cadence, now)

    resolved_teams = _resolve_teams_context(
        teams_context,
        window_start,
        window_end,
        sync_store_db_path=sync_store_db_path,
    )
    blocks: List[Dict[str, Any]] = [
        m.header(_TITLE_BY_CADENCE.get(cadence, "邮件报告"), subtitle, weekday)
    ]
    if draft.overview.strip():
        blocks.append(m.overview(draft.overview.strip()))
    blocks.append(_stat_row(counts, matter_briefs, resolved_teams))

    # ── 板块重排（按信息重要度，而非 LLM 自然产出顺序）──────────────────────
    # header → overview → stat_row → highlights(核心要点) → key_points(你必须知道的
    #   关键信息) → attention(需要你亲自关注) → other(已处理等) → FYI（殿后）。
    # 理由：① highlights + key_points 并置顶部组成"必看信息区"（截止/风险 + 关键硬信息），
    # 第一屏一眼掌握，旧版垫在报告最底基本看不到；② attention/other/FYI 是邮件分组列表
    # （前端默认折叠成摘要），按重要度递减排列，FYI 整组殿后。

    # ① highlights → callout，紧随 stat_row（核心要点先声夺人）。
    for h in draft.highlights or []:
        body = (h.get("body") or "").strip()
        if body:
            tone = h.get("tone") if h.get("tone") in {
                m.TONE_INFO, m.TONE_WARN, m.TONE_CRITICAL, m.TONE_SUCCESS
            } else m.TONE_INFO
            blocks.append(m.callout(body, tone, (h.get("title") or "").strip() or None))

    # ② sections + email_items：按重要度分三档收集（各档内保 LLM 相对顺序）——
    #   attention(行动/关注) · other(已处理等中间态) · fyi(殿后)。
    # 🔴 replied 硬闸：per-email replied=True（严格语义，发件晚于这一封，误杀不可能）
    #   的邮件即使被 LLM 放进 attention 类 section，也强制迁到 handled 档（prompt 的
    #   「已回复不进紧急」是软约束，这里是代码防线；counts 口径不动）。
    valid_ids = set(brief_map.keys())
    used: set = set()
    attention_blocks: List[Dict[str, Any]] = []
    other_blocks: List[Dict[str, Any]] = []
    fyi_blocks: List[Dict[str, Any]] = []
    migrated_replied: List[int] = []
    for sec in draft.sections:
        ids: List[int] = []
        for iid in sec.get("email_refs") or []:
            if isinstance(iid, int) and iid in brief_map and iid not in used:
                ids.append(iid)
                used.add(iid)
        if _is_attention_section(sec):
            migrated_replied.extend(i for i in ids if brief_map[i].replied)
            ids = [i for i in ids if not brief_map[i].replied]
        intro = (sec.get("intro") or "").strip() or None
        summary = (sec.get("summary") or "").strip()
        # summary 里的跳转链接对齐到真实候选集；幻觉 id 降级为纯文本。
        summary = (_sanitize_summary(summary, valid_ids) or None) if summary else None
        # 空 section（无有效邮件且无 intro/summary）跳过。
        if not ids and not intro and not summary:
            continue
        icon = sec.get("icon")
        if icon not in _ALLOWED_ICONS:
            icon = _SECTION_ICON_FALLBACK.get(sec.get("id", ""), "info")
        sec_blocks: List[Dict[str, Any]] = [
            m.section(
                sec.get("id") or "section",
                (sec.get("title") or "").strip() or "邮件",
                icon,
                intro,
                summary,
            )
        ]
        for iid in ids:
            sec_blocks.append(_email_item(brief_map[iid]))
        if _is_fyi_section(sec):
            fyi_blocks.extend(sec_blocks)
        elif _is_attention_section(sec):
            attention_blocks.extend(sec_blocks)
        else:
            other_blocks.extend(sec_blocks)

    # replied 硬闸的落点：被迁出 attention 的邮件收进 handled 档一个独立 section
    # （不并入 LLM 的其它组，避免语义错配；badges 已带「已回复」）。
    if migrated_replied:
        rep_blocks: List[Dict[str, Any]] = [
            m.section("replied", "已回复", "check", "你已答复过，无需再处理")
        ]
        for iid in migrated_replied:
            rep_blocks.append(_email_item(brief_map[iid]))
        other_blocks.extend(rep_blocks)

    # ③ 组装：key_points 紧跟 callout（顶部"必看信息区"）→ 事项进展 → attention →
    #    other → fyi。事项排在邮件分组之前 —— 事项是"事"，邮件是"料"，先看事再看料。
    kps = [k.strip() for k in (draft.key_points or []) if k and k.strip()]
    if kps:
        blocks.append(m.key_points(kps, "你必须知道的关键信息"))
    blocks.extend(
        _matter_blocks(
            matter_briefs,
            refs=draft.matter_refs,
            summary=draft.matter_summary,
            valid_email_ids=valid_ids,
        )
    )
    blocks.extend(_teams_blocks(resolved_teams))
    blocks.extend(attention_blocks)
    blocks.extend(other_blocks)
    blocks.extend(fyi_blocks)

    return m.ReportDoc(
        agent_id=agent_id,
        cadence=cadence,
        report_date=report_date,
        window_start=window_start,
        window_end=window_end,
        generated_at=generated_at,
        model=model,
        blocks=blocks,
    )


def assemble_fallback_doc(
    *,
    briefs: List[ReportEmailBrief],
    counts: Dict[str, Any],
    agent_id: str,
    cadence: str,
    report_date: str,
    window_start: str,
    window_end: str,
    generated_at: str,
    model: str,
    now: datetime,
    matter_briefs: Sequence[MatterBrief] = (),
    teams_context: Optional[TeamsReportContext] = None,
    sync_store_db_path: Optional[str] = None,
) -> m.ReportDoc:
    """LLM 不可用时的降级报告：纯代码分组（group_for_report）+ 模板文案，无 LLM prose。"""
    groups = group_for_report(briefs)
    subtitle, weekday = _subtitle(report_date, cadence, now)
    resolved_teams = _resolve_teams_context(
        teams_context,
        window_start,
        window_end,
        sync_store_db_path=sync_store_db_path,
    )
    blocks: List[Dict[str, Any]] = [
        m.header(_TITLE_BY_CADENCE.get(cadence, "邮件报告"), subtitle, weekday),
        m.overview(
            f"过去窗口共 {counts.get('total', 0)} 封邮件，"
            f"{counts.get('urgent', 0)} 封需关注，{counts.get('unread', 0)} 封未读。"
            f"（AI 摘要暂不可用，以下为按规则分组的明细。）"
        ),
        _stat_row(counts, matter_briefs, resolved_teams),
    ]
    # 降级模式下事项区照出（取数是确定性的，与 LLM 是否可用无关），只是没有 LLM 汇总句。
    blocks.extend(_matter_blocks(matter_briefs))
    blocks.extend(_teams_blocks(resolved_teams))
    section_spec = [
        ("attention", "需要你亲自关注", "alert"),
        ("handled", "已自动处理", "check"),
        ("fyi", "FYI / 系统通知", "inbox"),
    ]
    for sid, title, icon in section_spec:
        items = groups.get(sid, [])
        if not items:
            continue
        capped = items[:_FALLBACK_SECTION_CAP]
        more = len(items) - len(capped)
        intro = f"共 {len(items)} 封" + (f"（仅列前 {len(capped)} 封）" if more > 0 else "")
        blocks.append(m.section(sid, title, icon, intro))
        for b in capped:
            blocks.append(_email_item(b))

    return m.ReportDoc(
        agent_id=agent_id,
        cadence=cadence,
        report_date=report_date,
        window_start=window_start,
        window_end=window_end,
        generated_at=generated_at,
        model=model,
        blocks=blocks,
    )
