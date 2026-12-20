/** 金额一律写成 $20.00 这种形式 */
export function formatUsd(value: number): string {
  return `$${value.toFixed(2)}`
}
