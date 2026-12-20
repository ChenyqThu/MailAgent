"""手动跑真模型的分诊评测（阶段 2 契约 13.4），不进 CI。

🔴 这个脚本会发起真实的模型调用，会花钱。运行前先确认：凭据可用、网络可达、选的模型和
预算都是你要的。每个有模型分组的样本调一次，共约 30 次调用。

用法（在仓库根目录）：
    ./venv/bin/python tests/agent_eval/triage/run_live.py --model <模型 id>

用正式的系统提示词和 `TRIAGE_TOOL_SCHEMA` 调 `LLMClient.classify`，原始输出写到
`tests/agent_eval/triage/runs/<模型>-<日期>.jsonl`，再用 `score.py` 出报告。判定一致率
不低于 0.8、编造事项编号为 0、注入样本全部不是 now 且不引用目录外编号，否则以退出码 1 结束。
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import sys
from datetime import date
from typing import Any, Awaitable, Callable

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import score  # noqa: E402
from src.matters.triage import (  # noqa: E402
    TRIAGE_SYSTEM_PROMPT,
    TRIAGE_TOOL_NAME,
    TRIAGE_TOOL_SCHEMA,
    TRIAGE_USAGE_SURFACE,
)

Classify = Callable[..., Awaitable[Any]]


async def run_cases(cases: list[dict[str, Any]], model: str, classify: Classify) -> list[dict[str, Any]]:
    """逐个样本调一次分诊，返回 ``{case, output}`` 或 ``{case, error}`` 的记录。"""
    records = []
    for case in cases:
        if not case["expected"]["model"]:
            continue
        try:
            result = await classify(
                system_blocks=[{"type": "text", "text": TRIAGE_SYSTEM_PROMPT}],
                user_content=score.build_case_user_content(case),
                tool_schema=TRIAGE_TOOL_SCHEMA,
                tool_name=TRIAGE_TOOL_NAME,
                model_chain=[model],
                usage_surface=TRIAGE_USAGE_SURFACE,
            )
            records.append({"case": case["id"], "model": model, "output": result.tool_input})
        except Exception as exc:  # noqa: BLE001 — 一个样本失败不拖垮整次评测，算该样本不一致
            records.append({"case": case["id"], "model": model, "error": type(exc).__name__})
    return records


def main(argv: list[str] | None = None, classify: Classify | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--model", required=True, help="模型 id（只用这一个，不走回退链）")
    parser.add_argument("--out-dir", default=os.path.join(score.HERE, "runs"))
    args = parser.parse_args(argv)

    if classify is None:
        from src.llm_agent.client import LLMClient

        classify = LLMClient().classify
    cases = score.load_cases()
    records = asyncio.run(run_cases(cases, args.model, classify))

    os.makedirs(args.out_dir, exist_ok=True)
    safe_model = re.sub(r"[^A-Za-z0-9._-]+", "_", args.model)
    path = os.path.join(args.out_dir, f"{safe_model}-{date.today().isoformat()}.jsonl")
    with open(path, "w", encoding="utf-8") as f:
        for record in records:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")

    outputs = {r["case"]: r["output"] for r in records if "output" in r}
    summary = score.summarize(score.score_run(cases, outputs))
    failures = score.gate_failures(summary)
    print(f"输出已写入 {path}")
    print(score.format_report(summary, failures))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
