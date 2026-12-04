# Rewalto provider reference files (draft)

These files are a **reviewed integration scaffold**, not a production-ready implementation and not a claim that Rewalto has been tested against PantryPal staging.

Baseline: `GS-134` (the branch this reference set is based on).

## What has been aligned with the published Rewalto contract

Checked on 4 Dec 2026:
- https://rewalto.com/developers/api
- https://rewalto.com/developers/docs/data
- https://rewalto.com/pricing?tab=shelf

Published contract snapshot shown by the docs: `0.203.0`.

Verified in the published docs:
- API base URL: `https://api.rewalto.com`
- Authentication: `Authorization: Bearer <API key>`
- Search endpoint: `GET /v1/data/listings/search`
- Search parameters used here: `q`, `pincode`, `include=latest`, `limit`
- `pincode` is a six-digit PIN and filters listings read at that PIN within the last 30 days.
- `include=latest` adds the newest kept reading in the last 30 days. Critically, if no reading exists at the requested PIN, the returned latest reading may be from **any PIN**. PantryPal must check the observation's actual PIN before treating the price/stock as local to the requested PIN.
- Search results are listings; the docs charge 1 credit per 10 delivered listings, rounded up. Empty results cost nothing. Re-reading the same page/listings within 7 days is free.
- Error statuses include 400, 401, 402, 403, 429, 500 and 503, with `error.code` and retry advice in the documented error envelope.
- `/v1/data/availability` is a separate endpoint for PIN-specific stock state; its states include `in_stock`, `out_of_stock` and `unknown`. Unknown can mean stale (>48h), no reading at that PIN, stock not reported, or excluded pin-day.

## Deliberate blockers / do not guess

1. `toQuotes()` remains intentionally unimplemented. The published HTML docs point to a downloadable OpenAPI contract for full schemas, but this review could not retrieve the JSON schema/sample payload from the connected documentation source. Inspect the actual connected deployment's OpenAPI JSON and capture one redacted response before mapping JSON property names.
2. Do not assume that `latest` price belongs to the requested PIN. Verify the source PIN on each observation.
3. Do not infer `OUT_OF_STOCK` from missing stock. Use `UNKNOWN`.
4. Do not infer INR, pack quantity, unit, MRP, product identity, or URL when the provider omits them.
5. The search API is a listing search, not proof of current retailer serviceability or a guaranteed shopper-facing offer.
6. Rewalto's repeat-read credit rule is not equivalent to permission for PantryPal to persistently cache provider data. #222 remains gated on explicit storage/reuse terms.

## File notes

- `PriceProvider.java`: provider-neutral result contract uses `BigDecimal`, explicit unknown stock, source PIN and provider IDs. Null optional fields remain unknown.
- `RewaltoPriceProvider.java`: uses documented path/query/auth contract, validates India PIN syntax, maps documented HTTP classes and preserves provider error code/retry advice. Response mapping is intentionally blocked pending exact schema verification.
- `RewaltoConfig.java`: server-side bearer key and timeout configuration. Allowlist and daily cap are configuration inputs only; a separate service-level guard must enforce them before any paid/credit-consuming call.
- `RewaltoPriceProviderTest.java`: adapter request, PIN validation and documented error classification tests. The successful-response test intentionally exposes the remaining mapper blocker.

## Existing comparison and basket-split services reviewed

The additional source files `PriceCompareService.java`, `BasketSplitService.java` and `BasketSplitServiceTest.java` were reviewed. Their behavior and the recommended migration boundary are documented in [existing-comparison-services-review.md](./existing-comparison-services-review.md).

Key conclusion: the current `PriceCompareService` is explicitly dummy-data backed (hard-coded catalogue and made-up fees). Keep that behavior isolated as sample/demo mode. Rewalto should feed a provider-neutral verified-offer layer; `PriceCompareService` should compare eligible normalized offers, and `BasketSplitService` should remain downstream and provider-agnostic.

Do not carry the dummy prices/fees into live mode. Normalize pack sizes only when quantity/unit are verified, preserve source PIN and observation freshness, and don't call a partial basket the lowest full-basket option. Delivery fees require a separate verified source; Rewalto listing prices alone do not establish checkout totals.

## Before enabling a real call

- Verify connected deployment version and account permissions.
- Verify Blinkit/Zepto retailer identifiers via the free `/v1/data/retailers` endpoint and confirm the test PIN has observations for those retailers.
- Verify exact OpenAPI response schemas and one redacted response.
- Record credits before/after and keep the response's `meta.credits`/receipt as documented.
- Keep calls restricted to the explicitly allowed test accounts and enforce a hard daily call cap in the service.
- Do not automatically retry credit-consuming requests; respect retry advice (`after_reset`, `bounded`, `never`) and apply bounded policy.
- Keep #224's temporary PIN override request-scoped; never mutate the saved default unless the user explicitly asks.
