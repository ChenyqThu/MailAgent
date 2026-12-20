"""主动层费用的预留和记账（stage-2 契约 7.2）。"""

from __future__ import annotations

import pytest

from src.llm_agent.client import LLMResult
from src.llm_agent.model_cost import estimate_cost_usd, lookup_model_cost
from src.proactive.pricing import (
    TRIAGE_OUTPUT_TOKENS_ESTIMATE,
    UNKNOWN_PRICE_CALL_CHARGE_USD,
    charge_usd,
    estimate_reserve_usd,
)

PRICED = "claude-sonnet-4-6"
UNPRICED = "acme-fictional-model-9"


def _result(model, *, cost_usd=None, cost_source=None, inp=1000, out=200):
    return LLMResult(
        tool_input={},
        input_tokens=inp,
        output_tokens=out,
        cache_creation_input_tokens=0,
        cache_read_input_tokens=0,
        model=model,
        latency_ms=1,
        cost_usd=cost_usd,
        cost_source=cost_source,
    )


def test_constants():
    assert UNKNOWN_PRICE_CALL_CHARGE_USD == 0.50
    assert TRIAGE_OUTPUT_TOKENS_ESTIMATE == 4000


def test_reserve_with_known_price_rounds_input_tokens_up():
    price = lookup_model_cost(PRICED)
    assert price is not None and price["input"] and price["output"]
    usd, source = estimate_reserve_usd(PRICED, 3)  # 3 个字符按 2 个 token 估
    assert source == "catalog"
    assert usd == pytest.approx((2 * price["input"] + 4000 * price["output"]) / 1_000_000)
    big, _ = estimate_reserve_usd(PRICED, 40_000)
    assert big == pytest.approx((20_000 * price["input"] + 4000 * price["output"]) / 1_000_000)


def test_reserve_accepts_provider_ref():
    assert estimate_reserve_usd(f"prov1:{PRICED}", 100) == estimate_reserve_usd(PRICED, 100)


def test_reserve_without_price_uses_fallback():
    assert estimate_reserve_usd(UNPRICED, 10_000) == (0.50, "fallback")


def test_charge_prefers_gateway_cost_even_when_catalog_has_price():
    assert charge_usd(_result(PRICED, cost_usd=0.0123, cost_source="gateway")) == (0.0123, "gateway")
    assert charge_usd(_result(PRICED, cost_usd=0.0, cost_source="gateway")) == (0.0, "gateway")


def test_charge_uses_direct_leg_catalog_cost():
    assert charge_usd(_result(UNPRICED, cost_usd=0.04, cost_source="catalog")) == (0.04, "catalog")


def test_charge_estimates_from_tokens_when_no_cost_on_result():
    usd, source = charge_usd(_result(PRICED, inp=1000, out=200))
    assert source == "catalog"
    assert usd == pytest.approx(estimate_cost_usd(PRICED, input_tokens=1000, output_tokens=200))


def test_charge_falls_back_when_nothing_prices_it():
    assert charge_usd(_result(UNPRICED)) == (0.50, "fallback")
    # 用量全为 0 时价格表也给不出数
    assert charge_usd(_result(PRICED, inp=0, out=0)) == (0.50, "fallback")
