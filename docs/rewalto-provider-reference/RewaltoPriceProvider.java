package com.pantrypal.compare;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.HttpStatusCode;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;

import java.util.List;
import java.util.regex.Pattern;

import static com.pantrypal.compare.PriceProvider.ProviderException.Kind.*;

/**
 * Rewalto adapter for GET /v1/data/listings/search.
 *
 * Verified against Rewalto's published commerce-data contract (snapshot
 * 0.203.0, checked 2026-12-04):
 * - Base URL: https://api.rewalto.com
 * - Authorization: Bearer <API key>
 * - Search parameters include q, pincode, include=latest and limit (1..100).
 * - One credit per 10 listings delivered, rounded up; an empty search costs
 *   nothing. Re-reading the same listings/page within 7 days is free.
 *
 * IMPORTANT LOCATION RULE:
 * Rewalto documents that include=latest returns the newest reading at the
 * requested PIN code when available, otherwise it may return the latest
 * reading at ANY PIN code. The latest observation's own PIN code must be
 * inspected and must equal the requested PIN before its price/stock is
 * presented as location-specific. A pincode search filter alone is not proof
 * that the latest observation itself belongs to that PIN.
 *
 * The published HTML docs describe response semantics but the full reusable
 * JSON schema/sample payload must be checked against the connected deployment
 * before implementing toQuotes(). Do not guess JSON property names.
 *
 * Keep the request page small to control credit use. Never log the API key or
 * the full PIN code.
 */
public class RewaltoPriceProvider implements PriceProvider {

    static final int MAX_LISTINGS = 10;
    private static final Pattern INDIAN_PIN = Pattern.compile("^[1-9][0-9]{5}$");
    private static final ObjectMapper JSON = new ObjectMapper();

    private final RestClient http;

    public RewaltoPriceProvider(RestClient http) {
        this.http = http;
    }

    @Override
    public List<Quote> quotes(String itemName, String pinCode) {
        if (itemName == null || itemName.isBlank()) {
            throw new ProviderException(BAD_REQUEST, "Item search text is required", null);
        }
        if (pinCode == null || !INDIAN_PIN.matcher(pinCode).matches()) {
            throw new ProviderException(BAD_REQUEST, "A valid six-digit Indian PIN code is required", null);
        }

        try {
            JsonNode body = http.get()
                .uri(u -> u.path("/v1/data/listings/search")
                    .queryParam("q", itemName)
                    .queryParam("pincode", pinCode)
                    .queryParam("include", "latest")
                    .queryParam("limit", MAX_LISTINGS)
                    .build())
                .retrieve()
                .body(JsonNode.class);

            if (body == null || body.isNull()) {
                throw new ProviderException(BAD_RESPONSE, "Empty provider response", null);
            }
            return toQuotes(body, pinCode);

        } catch (RestClientResponseException e) {
            ErrorDetails details = errorDetails(e);
            throw new ProviderException(
                kindFor(e.getStatusCode()),
                "Rewalto request failed (HTTP " + e.getStatusCode().value() + ")"
                    + safeCodeSuffix(details.code()),
                details.code(),
                details.retryAdvice(),
                e
            );
        } catch (ResourceAccessException e) {
            throw new ProviderException(UNAVAILABLE, "Rewalto is temporarily unreachable", e);
        }
    }

    /**
     * TODO: implement only after inspecting the actual OpenAPI response schema
     * and a real, redacted response from the connected Rewalto deployment.
     *
     * Required mapping rules:
     * - Keep listingId/productId/retailer identifiers and provider match
     *   classification where supplied.
     * - Parse price/MRP/quantity with BigDecimal, never double.
     * - Map stock to IN_STOCK / OUT_OF_STOCK / UNKNOWN. Missing stock is UNKNOWN.
     * - Preserve the observation timestamp and its actual source PIN code.
     * - If latest's source PIN differs from requestedPinCode, do not return its
     *   price/stock as a quote for this location.
     * - Do not infer missing currency, pack size, price or availability.
     */
    List<Quote> toQuotes(JsonNode body, String requestedPinCode) {
        throw new ProviderException(BAD_RESPONSE,
            "Response mapping is pending verification against the deployed OpenAPI schema", null);
    }

    static ProviderException.Kind kindFor(HttpStatusCode status) {
        return switch (status.value()) {
            case 400 -> BAD_REQUEST;
            case 401 -> AUTH;
            case 402 -> CREDITS_EXHAUSTED;
            case 403 -> PERMISSION_DENIED;
            case 429 -> RATE_LIMITED;
            case 500, 503 -> UNAVAILABLE;
            default -> status.is5xxServerError() ? UNAVAILABLE : BAD_RESPONSE;
        };
    }

    private record ErrorDetails(String code, String retryAdvice) {}

    private static ErrorDetails errorDetails(RestClientResponseException e) {
        try {
            JsonNode error = JSON.readTree(e.getResponseBodyAsString()).path("error");
            return new ErrorDetails(textOrNull(error.path("code")), textOrNull(error.path("retry")));
        } catch (Exception ignored) {
            return new ErrorDetails(null, null);
        }
    }

    private static String textOrNull(JsonNode node) {
        if (node == null || node.isMissingNode() || node.isNull()) return null;
        String value = node.asText();
        return value == null || value.isBlank() ? null : value;
    }

    private static String safeCodeSuffix(String code) {
        return code == null ? "" : " (" + code + ")";
    }
}
