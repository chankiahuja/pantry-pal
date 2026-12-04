# Existing basket-comparison services: Rewalto integration guidance

Reviewed source files supplied on 4 Dec 2026:
- `PriceCompareService.java`
- `BasketSplitService.java`
- `BasketSplitServiceTest.java`

These files describe the current sample/demo comparison behavior. They are useful as the behavioral baseline, but they are **not suitable as a live Rewalto integration unchanged**.

## What the current code does

### PriceCompareService

- Uses a static `CATALOG` keyed by lower-case item name.
- Uses hard-coded retailer prices for Blinkit, Zepto, Instamart and Local Store.
- Uses hard-coded delivery/handling fee rules; the source comments correctly label these values as made up.
- Stores prices and quantities as `double`.
- Matches only by normalized item name and exact unit equality.
- Marks a retailer as lowest only if it matched every requested item.
- Reports whether at least one retailer matched the full list.
- The service is explicitly documented as dummy-data comparison.

### BasketSplitService

- Uses `PriceCompareService` as its pricing source.
- Enumerates non-empty retailer subsets, assigns each buyable item to its cheapest retailer inside the subset, adds fees, and chooses the lowest total.
- Reports items unavailable at every retailer and savings against the cheapest single retailer that can supply all buyable items.
- The source explicitly notes that it is a heuristic: it does not move items to a more expensive retailer to reach free-delivery thresholds.
- Uses `double` and rounds to two decimals.

### Existing tests

The tests establish useful demo behavior: split across retailers when cheaper, prefer one retailer when fees outweigh savings, report unavailable items, reject unit mismatches, and compare split totals with the best single-retailer option. The current expected prices/fees are sample fixture values, not real-world assertions.

## Recommended integration boundary

Do not make `BasketSplitService` call Rewalto directly.

Keep the responsibilities separated:

1. **RewaltoPriceProvider**: HTTP/authentication, request limits, response parsing and provider error mapping.
2. **Provider-neutral quote/catalog layer**: map provider listings into verified PantryPal product matches and normalized offers. Preserve provider listing/product IDs, retailer identity, observation time, source PIN, raw pack price, pack quantity/unit, currency and match confidence where actually supplied.
3. **PriceCompareService**: compare only normalized, eligible offers for the requested list and PIN. It should no longer read the hard-coded live `CATALOG`.
4. **BasketSplitService**: remain a calculation over the comparison result/eligible offers; it should not know Rewalto DTOs, credentials or HTTP behavior.
5. **Sample/demo path**: retain its current fixtures and behavior as a separately labelled sample mode. Never silently substitute sample data when live provider results are empty or unavailable.

The provider-neutral `PriceProvider.Quote` reference currently captures raw pack price and optional pack quantity/unit. That is not automatically a unit price. Convert to a comparable per-unit price only when the pack quantity and unit are known and dimensionally compatible with the user's list item. Do not compare a 500 g listing as if it were 1 kg, or compare pack prices across different pack sizes without normalization.

## Required changes before live comparison

### 1. Replace assumptions with verified offers

- Remove the static sample `CATALOG` from the live path; keep it only behind an explicit sample/demo provider or fixture.
- Use provider product/listing identifiers and verified retailer identifiers, not display-name substring guesses.
- Verify Blinkit, Zepto and Instamart retailer identifiers and actual PIN coverage using Rewalto's documented retailer/availability resources before enabling them. Do not assume that all four hard-coded retailers exist in Rewalto.
- Treat Local Store as a separate source/integration unless Rewalto actually returns a verified matching retailer. Do not synthesize a Rewalto quote for it.
- Define a cautious product matching policy. A text match alone must not be represented as an exact product/pack match. Preserve match classification/confidence and exclude uncertain matches from an unqualified “lowest price” claim, or clearly label them for review.

### 2. Normalize price and quantity correctly

- Use `BigDecimal` for monetary values and calculations; avoid `double` for currency.
- Preserve the raw listing/pack price. Derive a unit price only with verified pack quantity, unit and compatible measurement dimensions.
- Keep currency explicit; do not infer INR if absent.
- Missing price, quantity, unit, currency, source PIN or observation timestamp must remain unknown/ineligible as appropriate, not be filled from the sample catalogue.
- Compare totals only within the same currency and compatible quantity basis.

### 3. Location and freshness

- Every live offer must be associated with the requested Indian PIN and its actual source observation PIN.
- Because Rewalto's `include=latest` may return a reading from any PIN when no reading exists at the requested PIN, reject or separately label a mismatched-PIN observation. Never present it as local.
- Separate “valid six-digit PIN”, “provider has listing data at this PIN”, “retailer serves this PIN” and “offer is recent enough to display”. These are different facts.
- A provider `unknown` availability state is not out-of-stock.
- Keep #224's temporary alternate PIN override scoped to the current comparison request. It must not change the saved default unless the user explicitly chooses that action.
- Keep provider freshness timestamp and any freshness policy visible/available to the UI.

### 4. Fees and basket splitting

- Rewalto listing prices do not establish PantryPal delivery/handling fees. Do not carry over the current hard-coded `FEES` map into live mode.
- Only include fees when PantryPal has a separately verified, appropriately scoped fee source/configuration. Otherwise label the comparison as item-price-only and do not imply checkout total.
- Keep basket split calculations downstream of eligible live offers. A missing or rejected location quote must not be treated as a price.
- Preserve the current heuristic limitation in the UI/docs if the heuristic remains. Do not call it globally optimal.
- Revisit the split algorithm only if the live offer model requires it; do not expand #221 into an unsolicited basket-optimization rewrite.

### 5. API/UI result semantics

The comparison result should distinguish:
- matched and eligible offers;
- partial matches at a retailer;
- no listing data for the requested PIN;
- no verified serviceability/availability;
- stale or unknown stock;
- unavailable item;
- provider/auth/credit/rate-limit/outage failure.

Only mark a retailer as the lowest for the full basket if it has eligible offers for every requested item and the total uses comparable units/currency and correctly scoped fees. If no retailer covers every item, do not label a partial subtotal as a full-basket winner. For split plans, list exactly which items and offers are included and disclose excluded/unavailable items.

## Testing implications

Keep existing sample tests as sample-mode regression tests, but do not use their hard-coded price expectations to validate Rewalto.

Add provider-backed tests using redacted contract-accurate fixtures for:
- different pack sizes and correct unit normalization;
- missing/unknown pack quantity, unit, currency, price and stock;
- source PIN equal to and different from requested PIN;
- stale observations and unknown availability;
- retailer identifiers and partial retailer coverage;
- no provider listings at a valid PIN;
- provider errors and credits/rate limits;
- no fallback from live mode to sample data;
- fee exclusion when no verified fee source exists;
- split plan behavior with partial offers and unavailable items;
- no cross-PIN quote/cache contamination.

## Scope placement

- **#221**: provider adapter, response mapping, retailer/product mapping, quote normalization contract, provider-backed comparison path and tests.
- **#222**: cache terms/permissions, TTL and cache-key isolation by provider + country/PIN + query/product/variant and all price-affecting dimensions.
- **#224**: temporary alternate PIN request override, explicit default update, location-specific result labeling, valid-but-no-data handling and India-only documentation.
- Do not merge these sample Java files into production unchanged. They are reference behavior and a source of regression tests, not the target live architecture.
