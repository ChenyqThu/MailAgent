"""Golden fixture tests for Teams normalizer (Contract 3 §3.2, Fixtures 1-10 + S4 offsets)."""

from __future__ import annotations

import json
from pathlib import Path

from src.teams.db import TeamsDb
from src.teams.normalizer import normalize_message, normalize_mri, parse_transcript_offset_ms
from src.teams.repository import TeamsRepository

ACCOUNT_ID = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"
SELF_MRI = "8:orgid:11111111-1111-1111-1111-111111111111"


def test_fixture_1_mentions_and_mentions_me() -> None:
    raw = {
        "id": "1768919400000",
        "version": "1768919400000",
        "conversationid": "19:group123@thread.v2",
        "from": "https://amer.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:22222222-2222-2222-2222-222222222222",
        "imdisplayname": "Alice Chen",
        "messagetype": "RichText/Html",
        "originalarrivaltime": "2026-01-20T14:30:00.000Z",
        "content": (
            '<p>Hi <readonly class="skipProofing" itemtype="http://schema.skype.com/Mention" '
            'contenteditable="false"><span itemtype="http://schema.skype.com/Mention" itemscope itemid="0">'
            "Bob</span></readonly>, please review the PR.</p>"
        ),
        "properties": {
            "mentions": json.dumps(
                [
                    {
                        "@type": "http://schema.skype.com/Mention",
                        "itemid": "0",
                        "mri": "8:orgid:11111111-1111-1111-1111-111111111111",
                        "mentionType": "person",
                        "displayName": "Bob",
                    }
                ]
            )
        },
    }
    res = normalize_message(raw, account_id=ACCOUNT_ID, self_mri=SELF_MRI)
    assert res.action == "upsert"
    assert res.index_in_fts is True
    assert res.message is not None
    assert res.message.message_id == 1768919400000
    assert res.message.version == 1768919400000
    assert res.message.kind == "user"
    assert res.message.sender_mri == "8:orgid:22222222-2222-2222-2222-222222222222"
    assert res.message.sender_name == "Alice Chen"
    assert res.message.is_from_me == 0
    assert res.message.sent_at_ms == 1768919400000
    assert res.message.content_text == "Hi Bob, please review the PR."
    assert res.message.mentions_me == 1
    assert res.message.has_attachments == 0
    assert len(res.mentions) == 1
    assert res.mentions[0].ordinal == 0
    assert res.mentions[0].mention_type == "person"
    assert res.mentions[0].target_mri == "8:orgid:11111111-1111-1111-1111-111111111111"
    assert res.mentions[0].display_text == "Bob"


def test_fixture_2a_pure_inline_ams_image() -> None:
    raw = {
        "id": "1768919500000",
        "version": "1768919500000",
        "conversationid": "19:group123@thread.v2",
        "from": "8:orgid:22222222-2222-2222-2222-222222222222",
        "imdisplayname": "Alice Chen",
        "messagetype": "RichText/Html",
        "originalarrivaltime": "2026-01-20T14:31:40.000Z",
        "content": (
            '<p><img src="https://us-api.asm.skype.com/v1/objects/0-eus-d1-abc123/views/imgpsh_fullsize_anim" '
            'itemtype="http://schema.skype.com/AMSImage"></p>'
        ),
        "properties": {},
    }
    res = normalize_message(raw, account_id=ACCOUNT_ID, self_mri=SELF_MRI)
    assert res.action == "upsert"
    assert res.index_in_fts is True
    assert res.message is not None
    assert res.message.kind == "user"
    assert res.message.content_text == "[图片]"
    assert res.message.has_attachments == 1
    assert len(res.attachments) == 1
    att = res.attachments[0]
    assert att.ordinal == 0
    assert att.kind == "image"
    assert att.cache_state == "remote"
    assert (
        att.remote_ref_json
        == '{"authMode":"skypetoken","objectId":"0-eus-d1-abc123","url":"https://us-api.asm.skype.com/v1/objects/0-eus-d1-abc123/views/imgpsh_fullsize_anim"}'
    )


def test_fixture_2b_text_with_emoji_alt() -> None:
    raw = {
        "id": "1768919510000",
        "version": "1768919510000",
        "conversationid": "19:group123@thread.v2",
        "from": "8:orgid:22222222-2222-2222-2222-222222222222",
        "imdisplayname": "Alice Chen",
        "messagetype": "RichText/Html",
        "originalarrivaltime": "2026-01-20T14:31:50.000Z",
        "content": (
            '<p>Looks good <img src="https://statics.teams.cdn.office.net/evergreen-assets/emoticons/like.png" '
            'itemtype="http://schema.skype.com/Emoji" alt="👍"></p>'
        ),
        "properties": {},
    }
    res = normalize_message(raw, account_id=ACCOUNT_ID, self_mri=SELF_MRI)
    assert res.message is not None
    assert res.message.content_text == "Looks good 👍"
    assert res.message.has_attachments == 0
    assert res.attachments == []


def test_fixture_3_sharepoint_files_sanitized() -> None:
    raw = {
        "id": "1768919600000",
        "version": "1768919600000",
        "conversationid": "19:group123@thread.v2",
        "from": "8:orgid:22222222-2222-2222-2222-222222222222",
        "imdisplayname": "Alice Chen",
        "messagetype": "RichText/Html",
        "originalarrivaltime": "2026-01-20T14:33:20.000Z",
        "content": "<p></p>",
        "properties": {
            "files": json.dumps(
                [
                    {
                        "@type": "http://schema.skype.com/File",
                        "id": "guid-file-1",
                        "fileName": "../../Q4 Budget.xlsx",
                        "fileType": "xlsx",
                        "objectUrl": "https://contoso.sharepoint.com/sites/eng/Shared%20Documents/Q4%20Budget.xlsx",
                        "sharepointIds": {
                            "siteUrl": "https://contoso.sharepoint.com/sites/eng",
                            "listItemUniqueId": "guid-file-1",
                        },
                    }
                ]
            )
        },
    }
    res = normalize_message(raw, account_id=ACCOUNT_ID, self_mri=SELF_MRI)
    assert res.action == "upsert"
    assert res.index_in_fts is True
    assert res.message is not None
    assert res.message.content_text == "[文件: .._.._Q4 Budget.xlsx]"
    assert res.message.has_attachments == 1
    assert len(res.attachments) == 1
    assert res.attachments[0].kind == "file"
    assert res.attachments[0].name == ".._.._Q4 Budget.xlsx"
    assert res.attachments[0].mime == "xlsx"
    assert res.attachments[0].cache_state == "remote"


def test_fixture_4_quoted_blockquote_extraction() -> None:
    raw = {
        "id": "1768919700000",
        "version": "1768919700000",
        "conversationid": "19:group123@thread.v2",
        "from": "8:orgid:22222222-2222-2222-2222-222222222222",
        "imdisplayname": "Alice Chen",
        "messagetype": "RichText/Html",
        "originalarrivaltime": "2026-01-20T14:35:00.000Z",
        "content": (
            '<blockquote itemtype="http://schema.skype.com/Reply" itemscope itemid="1768919400000">'
            '<strong itemprop="mri" itemid="8:orgid:11111111-1111-1111-1111-111111111111">Bob</strong>'
            '<span itemprop="time" itemid="1768919400000">14:30</span>'
            '<p itemprop="preview">Can you ship the hotfix today?</p>'
            "</blockquote><p>Yes, deploying at 5pm.</p>"
        ),
        "properties": {},
    }
    res = normalize_message(raw, account_id=ACCOUNT_ID, self_mri=SELF_MRI)
    assert res.action == "upsert"
    assert res.index_in_fts is True
    assert res.message is not None
    assert res.message.content_text == "Yes, deploying at 5pm."
    assert res.message.quoted_message_id == 1768919400000
    assert res.message.quoted_preview == "Bob 14:30 Can you ship the hotfix today?"


def test_fixture_5_system_and_call_non_fts() -> None:
    raw_call = {
        "id": "1768919800000",
        "version": "1768919800000",
        "conversationid": "19:meeting_abc@thread.v2",
        "from": "8:orgid:22222222-2222-2222-2222-222222222222",
        "messagetype": "Event/Call",
        "originalarrivaltime": "2026-01-20T14:36:40.000Z",
        "content": '<partlist type="ended" callId="call-1"><part><duration>1800</duration></part></partlist>',
        "properties": {},
    }
    res_call = normalize_message(raw_call, account_id=ACCOUNT_ID, self_mri=SELF_MRI)
    assert res_call.action == "upsert"
    assert res_call.index_in_fts is False
    assert res_call.message is not None
    assert res_call.message.kind == "call"
    assert res_call.message.content_text == "通话已结束 (30分钟)"

    raw_sys = {
        "id": "1768919810000",
        "version": "1768919810000",
        "conversationid": "19:group123@thread.v2",
        "from": "8:orgid:22222222-2222-2222-2222-222222222222",
        "messagetype": "ThreadActivity/AddMember",
        "originalarrivaltime": "2026-01-20T14:36:50.000Z",
        "content": "<addmember><initiator>8:orgid:2222</initiator><target>8:orgid:3333</target></addmember>",
        "properties": {},
    }
    res_sys = normalize_message(raw_sys, account_id=ACCOUNT_ID, self_mri=SELF_MRI)
    assert res_sys.action == "upsert"
    assert res_sys.index_in_fts is False
    assert res_sys.message is not None
    assert res_sys.message.kind == "system"


def test_fixture_6_and_7_version_monotone_and_tombstone(tmp_path: Path) -> None:
    db = TeamsDb(str(tmp_path / "teams_store.db"))
    repo = TeamsRepository(db)
    repo.upsert_account(account_id=ACCOUNT_ID, tenant_id="tid-1", user_mri=SELF_MRI, auth_state="ok")
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:group123@thread.v2",
            "chat_type": "group",
            "sync_policy_effective": "full",
        }
    )

    # Seed v2
    v2 = normalize_message(
        {
            "id": "1768919900000",
            "version": "1768919920000",
            "conversationid": "19:group123@thread.v2",
            "from": "8:orgid:22222222-2222-2222-2222-222222222222",
            "messagetype": "RichText/Html",
            "content": "<p>Revised draft v2</p>",
            "properties": {"edittime": "1768919920000"},
        },
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert repo.ingest_normalized_message(ACCOUNT_ID, "19:group123@thread.v2", v2) == "inserted"

    # Fixture 6a: stale out-of-order v1
    v1_stale = normalize_message(
        {
            "id": "1768919900000",
            "version": "1768919900000",
            "conversationid": "19:group123@thread.v2",
            "from": "8:orgid:22222222-2222-2222-2222-222222222222",
            "messagetype": "RichText/Html",
            "content": "<p>Initial draft v1</p>",
            "properties": {},
        },
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert repo.ingest_normalized_message(ACCOUNT_ID, "19:group123@thread.v2", v1_stale) == "ignored_stale_version"
    # Equal version also ignored
    assert repo.ingest_normalized_message(ACCOUNT_ID, "19:group123@thread.v2", v2) == "ignored_stale_version"

    stored = repo.get_message("19:group123@thread.v2", 1768919900000, ACCOUNT_ID)
    assert stored is not None
    assert stored["content_text"] == "Revised draft v2"

    # Fixture 6b: newer v3
    v3 = normalize_message(
        {
            "id": "1768919900000",
            "version": "1768919950000",
            "conversationid": "19:group123@thread.v2",
            "from": "8:orgid:22222222-2222-2222-2222-222222222222",
            "messagetype": "RichText/Html",
            "content": "<p>Final draft v3</p>",
            "properties": {"edittime": "1768919950000"},
        },
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert repo.ingest_normalized_message(ACCOUNT_ID, "19:group123@thread.v2", v3) == "updated"
    stored_v3 = repo.get_message("19:group123@thread.v2", 1768919900000, ACCOUNT_ID)
    assert stored_v3 is not None
    assert stored_v3["content_text"] == "Final draft v3"
    assert stored_v3["edited_at_ms"] == 1768919950000

    # Fixture 7: deletetime tombstone
    tomb = normalize_message(
        {
            "id": "1768919900000",
            "version": "1768920060000",
            "conversationid": "19:group123@thread.v2",
            "from": "8:orgid:22222222-2222-2222-2222-222222222222",
            "messagetype": "RichText/Html",
            "content": "",
            "properties": {"deletetime": "1768920060000"},
        },
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert tomb.action == "tombstone"
    assert tomb.index_in_fts is False
    assert repo.ingest_normalized_message(ACCOUNT_ID, "19:group123@thread.v2", tomb) == "tombstoned"
    assert repo.search_messages("Final", account_id=ACCOUNT_ID).hits == []


def test_fixture_8_url_mri_normalization_and_is_from_me() -> None:
    raw = {
        "id": "1768920100000",
        "version": "1768920100000",
        "conversationid": "19:11111111-1111-1111-1111-111111111111_22222222-2222-2222-2222-222222222222@unq.gbl.spaces",
        "from": "https://amer.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8%3Aorgid%3A11111111-1111-1111-1111-111111111111?client=web",
        "imdisplayname": "Bob",
        "messagetype": "Text",
        "originalarrivaltime": "2026-01-20T14:41:40.000Z",
        "clientmessageid": "1768920100000123456",
        "isFromMe": False,  # deliberately untrusted
        "content": "Sent from my phone",
        "properties": {},
    }
    res = normalize_message(raw, account_id=ACCOUNT_ID, self_mri=SELF_MRI)
    assert res.message is not None
    assert res.message.sender_mri == "8:orgid:11111111-1111-1111-1111-111111111111"
    assert res.message.is_from_me == 1
    assert res.message.client_message_id == "1768920100000123456"
    assert res.message.content_text == "Sent from my phone"
    assert normalize_mri("  HTTPS://x.com/v1/users/ME/contacts/8%3AORGID%3AABC ") == "8:orgid:abc"


def test_fixture_9_channel_threaded_reply() -> None:
    raw = {
        "id": "1768920200000",
        "version": "1768920200000",
        "conversationid": "19:chan999@thread.tacv2;messageid=1768919000000",
        "rootMessageId": "1768919000000",
        "from": "8:orgid:22222222-2222-2222-2222-222222222222",
        "imdisplayname": "Alice Chen",
        "messagetype": "RichText/Html",
        "originalarrivaltime": "2026-01-20T14:43:20.000Z",
        "content": "<p>Confirmed in staging.</p>",
        "properties": {},
    }
    res = normalize_message(raw, account_id=ACCOUNT_ID, self_mri=SELF_MRI)
    assert res.message is not None
    assert res.message.conversation_id == "19:chan999@thread.tacv2"
    assert res.message.thread_root_id == 1768919000000
    assert res.message.kind == "user"
    assert res.message.content_text == "Confirmed in staging."


def test_fixture_10_activity_pointer_resolution() -> None:
    raw = {
        "id": "1768920300000",
        "version": "1768920300000",
        "conversationid": "48:notifications",
        "clumpId": "nr:system:clump:Reactions",
        "messagetype": "Text",
        "originalarrivaltime": "2026-01-20T14:45:00.000Z",
        "content": "",
        "properties": {
            "activity": {
                "activityType": "mentionInChat",
                "activitySubtype": "mention",
                "sourceThreadId": "19:chan999@thread.tacv2",
                "sourceMessageId": "1768920200000",
                "sourceReplyChainId": "1768919000000",
                "sourceUserId": "8:orgid:22222222-2222-2222-2222-222222222222",
                "messagePreview": "Confirmed in staging.",
            }
        },
    }
    res = normalize_message(raw, account_id=ACCOUNT_ID, self_mri=SELF_MRI)
    assert res.action == "activity_pointer"
    assert res.index_in_fts is False
    assert res.pointer is not None
    assert res.pointer.activity_type == "mentionInChat"
    assert res.pointer.source_conversation_id == "19:chan999@thread.tacv2"
    assert res.pointer.source_message_id == 1768920200000
    assert res.pointer.source_reply_chain_id == 1768919000000
    assert res.pointer.source_user_mri == "8:orgid:22222222-2222-2222-2222-222222222222"


def test_transcript_offset_parsing_m0_s4() -> None:
    assert parse_transcript_offset_ms("00:02:03.6712974") == 123671
    assert parse_transcript_offset_ms("00:00:38.8261541") == 38826
    assert parse_transcript_offset_ms("01:00:00") == 3600000


def test_parse_system_event_xml_json_and_renormalize(tmp_path: Path) -> None:
    from src.teams.constants import NORMALIZER_VERSION
    from src.teams.normalizer import parse_system_event

    names = {
        "8:orgid:11111111-1111-1111-1111-111111111111": "Bob",
        "8:orgid:22222222-2222-2222-2222-222222222222": "Alice Chen",
        "8:orgid:33333333-3333-3333-3333-333333333333": "Carol Li",
    }

    txt_topic, refs_topic, _ = parse_system_event(
        "ThreadActivity/TopicUpdate",
        "<topicupdate><eventtime>1775264965813</eventtime><initiator>8:orgid:22222222-2222-2222-2222-222222222222</initiator><value>Omada App 需求讨论群</value></topicupdate>",
        name_lookup=names,
    )
    assert txt_topic == "Alice Chen 将会话主题更新为「Omada App 需求讨论群」"
    assert "1775264965813" not in txt_topic
    assert "8:orgid:" not in txt_topic
    assert refs_topic == ["8:orgid:22222222-2222-2222-2222-222222222222"]

    txt_add, refs_add, _ = parse_system_event(
        "ThreadActivity/AddMember",
        "<addmember><eventtime>1775</eventtime><initiator>8:orgid:11111111-1111-1111-1111-111111111111</initiator>"
        "<target>8:orgid:22222222-2222-2222-2222-222222222222</target>"
        "<detailedtargetinfo><id>8:orgid:22222222-2222-2222-2222-222222222222</id></detailedtargetinfo>"
        "<target>8:orgid:33333333-3333-3333-3333-333333333333</target></addmember>",
        name_lookup=names,
    )
    assert txt_add == "Bob 邀请 Alice Chen、Carol Li 加入会话"
    assert len(refs_add) == 3

    txt_join, _, _ = parse_system_event(
        "ThreadActivity/MemberJoined",
        '{"eventtime":1775,"initiator":"8:orgid:1111","members":[{"id":"8:orgid:2222","friendlyname":"Joe Qiu"}]}',
        name_lookup={},
    )
    assert txt_join == "Joe Qiu 加入会议"

    txt_pic, _, pic_url = parse_system_event(
        "ThreadActivity/PictureUpdate",
        "<pictureupdate><eventtime>1775</eventtime><initiator>8:orgid:22222222-2222-2222-2222-222222222222</initiator><value>URL@https://as-prod.asyncgw.teams.microsoft.com/v1/objects/obj-1/views/avatar_fullsize</value></pictureupdate>",
        name_lookup=names,
    )
    assert txt_pic == "Alice Chen 更新了会话头像"
    assert pic_url == "https://as-prod.asyncgw.teams.microsoft.com/v1/objects/obj-1/views/avatar_fullsize"

    # Retroactive DB renormalization upgrades legacy normalizer_version=1 rows
    db = TeamsDb(str(tmp_path / "teams_store.db"))
    repo = TeamsRepository(db)
    repo.upsert_account(account_id=ACCOUNT_ID, tenant_id="tid-1", user_mri=SELF_MRI, display_name="Bob")
    repo.upsert_conversation(
        {"account_id": ACCOUNT_ID, "conversation_id": "19:g_sys@thread.v2", "chat_type": "group", "sync_policy_effective": "full"}
    )
    repo.upsert_person_cache(
        [{"mri": "8:orgid:22222222-2222-2222-2222-222222222222", "display_name": "Alice Chen"}],
        now_ms=1000,
    )
    repo.ingest_raw_messages(
        "19:g_sys@thread.v2",
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "1768920999000",
                "version": "1768920999000",
                "conversationid": "19:g_sys@thread.v2",
                "from": "19:g_sys@thread.v2",
                "messagetype": "ThreadActivity/AddMember",
                "content": "<addmember><initiator>8:orgid:22222222-2222-2222-2222-222222222222</initiator><target>8:orgid:11111111-1111-1111-1111-111111111111</target></addmember>",
            }
        ],
    )
    with db.transaction() as conn:
        conn.execute(
            "UPDATE teams_message SET content_text = '成员加入会话', normalizer_version = 1 WHERE conversation_id = '19:g_sys@thread.v2'"
        )
    repo.renormalize_system_events(ACCOUNT_ID)
    msg = repo.get_message("19:g_sys@thread.v2", 1768920999000, ACCOUNT_ID)
    assert msg is not None
    assert msg["content_text"] == "Alice Chen 邀请 Bob 加入会话"
    assert msg["normalizer_version"] == NORMALIZER_VERSION


def test_parse_call_recording_transcript_and_purge_from_fts(tmp_path: Path) -> None:
    from src.teams.constants import NORMALIZER_VERSION
    from src.teams.normalizer import parse_call_or_media_event

    call_xml = (
        '<ended/><partlist alt="" count="7">'
        '<part identity="8:orgid:22222222-2222-2222-2222-222222222222">'
        '<name>8:orgid:22222222-2222-2222-2222-222222222222</name>'
        '<displayName>Lucien Chen</displayName>'
        '<duration>16812</duration>'
        '</part>'
        '<part identity="8:orgid:33333333-3333-3333-3333-333333333333">'
        '<name>8:orgid:33333333-3333-3333-3333-333333333333</name>'
        '<displayName>Ezreal Yang</displayName>'
        '<duration>16800</duration>'
        '</part>'
        '</partlist>'
    )
    txt_call, refs_call = parse_call_or_media_event("Event/Call", call_xml)
    assert "8:orgid:" not in txt_call
    assert txt_call == "通话已结束 (280分钟) · Lucien Chen、Ezreal Yang 等 7 人"
    assert len(refs_call) == 2

    txt_start, _ = parse_call_or_media_event(
        "Event/Call",
        '<partlist alt=""></partlist><meetingDetails><organizerUpn>a@b.com</organizerUpn></meetingDetails>',
    )
    assert txt_start == "会议已开始"

    txt_trans, _ = parse_call_or_media_event(
        "RichText/Media_CallTranscript",
        '{"scopeId":"scope-1","storageId":"user@tp-link.com","callId":"c1"}',
    )
    assert txt_trans == "会议逐字稿已生成"

    txt_rec, _ = parse_call_or_media_event(
        "RichText/Media_CallRecording",
        '<URIObject type="Video.2/CallRecording.1"><RecordingStatus status="Success"/><SessionEndReason value="CallEnded"/><Title>周例会</Title></URIObject>',
    )
    assert txt_rec == "会议录制已生成 · 周例会"

    # Legacy DB rows: Event/Call with raw MRI text + kind='user' CallTranscript in FTS5
    db = TeamsDb(str(tmp_path / "teams_store.db"))
    repo = TeamsRepository(db)
    repo.upsert_account(account_id=ACCOUNT_ID, tenant_id="tid-1", user_mri=SELF_MRI, display_name="Bob")
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": "19:meeting_test@thread.v2",
            "chat_type": "meeting",
            "topic": "Weekly Sync",
            "display_name": "Weekly Sync",
            "sync_policy_effective": "full",
        }
    )
    res_trans = normalize_message(
        {
            "id": "1768921000000",
            "version": "1768921000000",
            "conversationid": "19:meeting_test@thread.v2",
            "from": "8:orgid:44444444-4444-4444-4444-444444444444",
            "messagetype": "RichText/Media_CallTranscript",
            "content": '{"scopeId":"abc","storageId":"user@example.com"}',
        },
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert res_trans.message is not None
    assert res_trans.message.kind == "call"
    assert res_trans.index_in_fts is False
    assert res_trans.message.content_text == "会议逐字稿已生成"
    assert res_trans.message.sender_name is None

    repo.ingest_normalized_message(ACCOUNT_ID, "19:meeting_test@thread.v2", res_trans)
    repo.ingest_raw_messages(
        "19:meeting_test@thread.v2",
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": "1768921001000",
                "version": "1768921001000",
                "conversationid": "19:meeting_test@thread.v2",
                "from": "8:orgid:44444444-4444-4444-4444-444444444444",
                "messagetype": "Event/Call",
                "content": call_xml,
            }
        ],
    )
    # Simulate legacy rows polluted with raw JSON/8:orgid and user kind indexed in FTS
    with db.transaction() as conn:
        conn.execute(
            "UPDATE teams_message SET kind = 'user', content_text = '{\"scopeId\":\"abc\"}', normalizer_version = 1 WHERE message_id = 1768921000000"
        )
        conn.execute(
            "UPDATE teams_message SET content_text = '8:orgid:22222222-2222-2222-2222-222222222222 Lucien Chen 16812', normalizer_version = 2 WHERE message_id = 1768921001000"
        )

    repo.renormalize_system_events(ACCOUNT_ID)

    m_trans = repo.get_message("19:meeting_test@thread.v2", 1768921000000, ACCOUNT_ID)
    m_call = repo.get_message("19:meeting_test@thread.v2", 1768921001000, ACCOUNT_ID)
    assert m_trans is not None
    assert m_trans["kind"] == "call"
    assert m_trans["content_text"] == "会议逐字稿已生成"
    assert m_trans["normalizer_version"] == NORMALIZER_VERSION
    assert m_call is not None
    assert m_call["kind"] == "call"
    assert "8:orgid:" not in m_call["content_text"]
    assert m_call["content_text"] == "通话已结束 (280分钟) · Lucien Chen、Ezreal Yang 等 7 人"
    assert m_call["normalizer_version"] == NORMALIZER_VERSION

    # Ensure converted transcript row was purged from all 3 FTS5 tables
    search_hits = repo.search_messages("scopeId", account_id=ACCOUNT_ID)
    assert search_hits.hits == []


def test_normalizer_rejects_spoofed_ams_and_transcript_hostnames() -> None:
    spoofed_html = (
        '<p>'
        '<img src="https://evil.example.com/v1/objects/abc?asyncgw=1" itemtype="http://schema.skype.com/AMSImage">'
        '<img src="https://evil-asyncgw.com/v1/objects/def">'
        '<img src="http://us-api.asm.skype.com/v1/objects/insecure">'
        '<img src="https://statics.teams.cdn.office.net/evergreen-assets/emoji.png" alt="🙂">'
        '<item type="amsTranscript" uri="https://evil.example.com/asm.skype.com/v1/objects/tr"></item>'
        '</p>'
    )
    res = normalize_message(
        {
            "id": "1768922000000",
            "version": "1768922000000",
            "conversationid": "19:chat_1@thread.v2",
            "from": SELF_MRI,
            "messagetype": "RichText/Html",
            "content": spoofed_html,
        },
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert res.attachments == []
    assert "🙂" in res.message.content_text

    valid_html = (
        '<p>'
        '<img src="https://as-prod.asyncgw.teams.microsoft.com/v1/objects/ok-1/views/img" itemtype="http://schema.skype.com/AMSImage">'
        '<item type="amsTranscript" uri="https://us-api.asm.skype.com/v1/objects/tr-1/views/vtt"></item>'
        '</p>'
    )
    res_ok = normalize_message(
        {
            "id": "1768922001000",
            "version": "1768922001000",
            "conversationid": "19:chat_1@thread.v2",
            "from": SELF_MRI,
            "messagetype": "RichText/Html",
            "content": valid_html,
        },
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert len(res_ok.attachments) == 2
    assert res_ok.attachments[0].kind == "image"
    assert res_ok.attachments[1].kind == "recording"
