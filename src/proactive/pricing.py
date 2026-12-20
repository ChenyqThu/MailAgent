"""主动层模型调用的费用预留和记账（契约 7.2）。

默认分诊模型不在内置价格表里，打包后的 Python 也很可能读不到价格表，所以两处都有兜底价：
宁可高估早停，不超支（Q15）。
"""

from __future__ import annotations

import math
from typing import Tuple

from src.llm_agent.client import LLMResult
from src.llm_agent.model_cost import estimate_cost_usd

#: 价格算不出时每次调用按这个数预留和记账
UNKNOWN_PRICE_CALL_CHARGE_USD = 0.50
#: 一批分诊的输出 token 预估，只用于调用前的预留
TRIAGE_OUTPUT_TOKENS_ESTIMATE = 4000


def estimate_reserve_usd(model: str, prompt_chars: int) -> Tuple[float, str]:
    """调用前的预留：输入按每 2 个字符 1 个 token 往大估（中文偏多）。

    返回 ``(美元, 'catalog' | 'fallback')``。
    """
    usd = estimate_cost_usd(
        model,
        input_tokens=math.ceil(max(prompt_chars, 0) / 2),
        output_tokens=TRIAGE_OUTPUT_TOKENS_ESTIMATE,
    )
    if usd is None:
        return UNKNOWN_PRICE_CALL_CHARGE_USD, "fallback"
    return usd, "catalog"


def charge_usd(result: LLMResult) -> Tuple[float, str]:
    """调用后的记账，按顺序取第一个有的：Gateway 回包、Python 价格表、兜底价。

    返回 ``(美元, 'gateway' | 'catalog' | 'fallback')``。
    """
    if result.cost_usd is not None:
        return result.cost_usd, result.cost_source or "catalog"
    usd = estimate_cost_usd(
        result.model,
        input_tokens=result.input_tokens,
        output_tokens=result.output_tokens,
        cache_read_tokens=result.cache_read_input_tokens,
        cache_write_tokens=result.cache_creation_input_tokens,
    )
    if usd is None:
        return UNKNOWN_PRICE_CALL_CHARGE_USD, "fallback"
    return usd, "catalog"
