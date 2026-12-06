"""md_to_html 转换器单测 —— compose reply_suggestion 富文本回复正文用。

覆盖 compose 「签名 / 链接 / 换行」修复批的三个核心 transform:
literal "\\n" 还原、3+ 连续空行收敛、裸占位链接去括号 (保留数字脚注)。
src/converter 与 scripts/html_clipboard 同款实现, 这里测前者 (compose / handlers 走它)。
"""

from src.converter.markdown_to_html import md_to_html


def test_unescapes_literal_newlines_in_signature():
    # 早期 prompt double-escape: 存量 reply_suggestion_md 含字面 "\n" → 应还原成真换行,
    # 签名才不会渲染成可见的反斜杠-n ("\n\n----\nBest,\nLucien")。
    html = md_to_html("正文段落\\n\\n----\\nBest,\\nLucien")
    assert "\\n" not in html  # 字面反斜杠-n 不再出现
    assert "<hr" in html  # ---- → 水平线
    assert "Best," in html and "Lucien" in html


def test_collapses_3plus_blank_lines():
    collapsed = md_to_html("a\n\n\n\n\nb")
    expanded = md_to_html("a\n\nb")
    # 5 连换行收敛到 2 → <br> 数量与「单个空行」一致, 不堆一长串。
    assert collapsed.count("<br>") == expanded.count("<br>")


def test_real_markdown_link_converted():
    html = md_to_html("see [doc](https://x.com/y)")
    assert '<a href="https://x.com/y"' in html
    assert ">doc</a>" in html


def test_bare_placeholder_link_stripped():
    # 无 URL 的占位链接 [文字] → 去方括号按纯文本 (避免「坏掉的链接」观感)。
    html = md_to_html("文档链接在此：[多通道解耦方案讨论文档]")
    assert "[多通道" not in html
    assert "多通道解耦方案讨论文档" in html


def test_numeric_footnote_brackets_preserved():
    # 首字符为数字的方括号是脚注标记, 不应被裸括号清理误删。
    html = md_to_html("参考 [1] 与 [12] 两处")
    assert "[1]" in html and "[12]" in html


def test_inline_bold_and_code_still_work():
    html = md_to_html("**粗体** 和 `code`")
    assert "<strong style='font-weight:700'>粗体</strong>" in html
    assert "<code" in html and ">code</code>" in html


def test_wrapper_line_height_matches_compose_default():
    # 外层 wrapper 的 line-height 对齐前端撰写行距默认 (COMPOSE_LINE_HEIGHT_DEFAULT
    # = 1.5, frontend/src/shared/state/appearance.ts): AI 建议落草稿/发送后, 行距要
    # 与用户在 composer 里手写的一致。
    assert "line-height:1.5" in md_to_html("正文")


def test_ordered_lists_and_custom_start():
    html = md_to_html("前缀\n\n1. 第一项\n2. **第二项**\n\n3. 续第三")
    assert "<ol style='margin:0 0 12px;padding-left:28px;list-style-type:decimal;list-style-position:outside'>" in html
    assert "<ol start='3' style='margin:0 0 12px;padding-left:28px;list-style-type:decimal;list-style-position:outside'>" in html
    assert "<strong style='font-weight:700'>第二项</strong>" in html
    assert html.count("<li ") == 3


def test_bullet_variants_and_nested_lists():
    md = "* 星号一\n+ 加号二\n  - 嵌套无序\n    1. 深层有序"
    html = md_to_html(md)
    assert "list-style-type:disc" in html
    assert "list-style-type:circle" in html
    assert "list-style-type:decimal" in html
    assert html.count("</ul>") == 2
    assert html.count("</ol>") == 1


def test_paragraph_splitting_vs_line_breaks():
    html = md_to_html("第一行\n第二行\n\n新段落")
    assert "<p style='margin:0 0 12px'>第一行<br>第二行</p>" in html
    assert "<p style='margin:0 0 12px'>新段落</p>" in html


def test_parity_with_html_clipboard_script():
    import importlib.util
    from pathlib import Path

    script_path = Path(__file__).resolve().parents[2] / "scripts" / "html_clipboard.py"
    spec = importlib.util.spec_from_file_location("html_clipboard", script_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    sample = "Hi,\n\n1. **Item 1**\n   - Sub A\n2. Item 2\n\n----\nBest,\nLucien"
    assert md_to_html(sample) == mod.md_to_html(sample)
