package com.pantrypal.compare;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

/**
 * PantryPal's provider-neutral contract for live price data.
 *
 * Keep Rewalto wire DTOs out of this interface. Provider fields that are absent
 * or unknown must remain null/UNKNOWN; do not infer price, pack size, currency,
 * stock state, or location from a listing title.
 */
public interface PriceProvider {

    enum StockStatus {
        IN_STOCK,
        OUT_OF_STOCK,
        UNKNOWN
    }

    /**
     * One provider listing/observation associated with a PantryPal item.
     *
     * Monetary and quantity values use BigDecimal to avoid floating-point
     * rounding. Optional values may be null when the provider does not supply
     * them. sourcePinCode is the PIN code attached to the actual price
     * observation, not merely the requested search filter.
     */
    record Quote(
        String providerListingId,
        String providerProductId,
        String retailer,
        String listingTitle,
        BigDecimal packPrice,
        BigDecimal mrp,
        BigDecimal packQuantity,
        String packUnit,
        String currencyCode,
        StockStatus stockStatus,
        String sourcePinCode,
        Instant observedAt,
        String productUrl,
        String matchType
    ) {}

    /** Quotes for an item at the requested Indian PIN code. */
    List<Quote> quotes(String itemName, String pinCode);

    class ProviderException extends RuntimeException {
        public enum Kind {
            AUTH,
            CREDITS_EXHAUSTED,
            PERMISSION_DENIED,
            BAD_REQUEST,
            RATE_LIMITED,
            UNAVAILABLE,
            BAD_RESPONSE
        }

        private final Kind kind;
        private final String providerCode;
        private final String retryAdvice;

        public ProviderException(Kind kind, String message, Throwable cause) {
            this(kind, message, null, null, cause);
        }

        public ProviderException(Kind kind, String message,
                                 String providerCode, String retryAdvice,
                                 Throwable cause) {
            super(message, cause);
            this.kind = kind;
            this.providerCode = providerCode;
            this.retryAdvice = retryAdvice;
        }

        public Kind kind() { return kind; }
        public String providerCode() { return providerCode; }
        public String retryAdvice() { return retryAdvice; }

        /**
         * A hint only. The calling service must apply bounded retry policy and
         * respect Rewalto's retry advice (notably after_reset for HTTP 429).
         * Never automatically retry credit-consuming requests without a
         * bounded, explicitly approved policy.
         */
        public boolean retryable() {
            if ("never".equalsIgnoreCase(retryAdvice)) return false;
            if ("after_reset".equalsIgnoreCase(retryAdvice)
                    || "bounded".equalsIgnoreCase(retryAdvice)) return true;
            return kind == Kind.RATE_LIMITED || kind == Kind.UNAVAILABLE;
        }
    }
}
