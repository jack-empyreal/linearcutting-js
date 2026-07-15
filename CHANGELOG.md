# Changelog

## 1.1.0

Everything since 1.0.0, as one release (1.0.x on the registries went straight
here).

- **Method names match the trade.** `fewest_setups` (was `cutters_dream` /
  `fewest_layouts`, both still accepted as aliases), and `setups` / `parts` in the
  results.
- **`cheapest` is a real, documented method.** Give a price on a stock and
  `method="cheapest"` minimises money instead of material. Prices are ignored by
  every other method (and no cost is reported), so `balanced` can never quietly
  become a money optimiser. The README example, docstrings and error messages all
  say this now; earlier drafts implied a price alone was enough, which it is not.
- **Corrected what `optimal` means.** The search proved no better plan exists,
  which is not the same as matching the (frequently unreachable) lower bound.
- **The free-tier limits are stated, not gestured at.** The public tier allows 30
  requests an hour and 250 a calendar month per IP; past either it returns a 429
  (surfaced as `RateLimited`, with `.retry_after` / `.retryAfter`) and a $5 Hobby
  key lifts both.

## 1.0.0

- First release: `optimise()`, shorthand request formats, typed results, and the
  five error classes.
