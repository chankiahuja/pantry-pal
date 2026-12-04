package com.pantrypal.compare;

import com.pantrypal.compare.PriceProvider.ProviderException;
import com.pantrypal.compare.PriceProvider.ProviderException.Kind;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.client.ExpectedCount.once;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.anything;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

class RewaltoPriceProviderTest {

    private MockRestServiceServer server;
    private RewaltoPriceProvider provider;

    @BeforeEach
    void setUp() {
        RestClient.Builder builder = RestClient.builder().baseUrl("https://rewalto.test");
        server = MockRestServiceServer.bindTo(builder).build();
        provider = new RewaltoPriceProvider(builder.build());
    }

    @Test
    void sendsDocumentedSearchPathAndPinScopedQuery() {
        server.expect(once(), requestTo(
                "https://rewalto.test/v1/data/listings/search?q=milk&pincode=122001&include=latest&limit=10"))
            .andRespond(withSuccess("{\"data\":[],\"meta\":{}}", MediaType.APPLICATION_JSON));

        // Response mapping is intentionally blocked pending schema verification.
        ProviderException e = assertThrows(ProviderException.class,
            () -> provider.quotes("milk", "122001"));
        assertEquals(Kind.BAD_RESPONSE, e.kind());
    }

    @Test
    void rejectsMalformedPinBeforeCallingProvider() {
        assertThrows(ProviderException.class, () -> provider.quotes("milk", "012345"));
        assertThrows(ProviderException.class, () -> provider.quotes("milk", "12345"));
        server.verify();
    }

    @Test
    void unauthorisedMapsToAuthAndIsNotRetryable() {
        server.expect(once(), anything()).andRespond(withStatus(HttpStatus.UNAUTHORIZED)
            .body("{\"error\":{\"code\":\"key_expired\",\"retry\":\"refresh_credentials\"}}"));
        ProviderException e = assertThrows(ProviderException.class, () -> provider.quotes("milk", "122001"));
        assertEquals(Kind.AUTH, e.kind());
        assertEquals("key_expired", e.providerCode());
        assertFalse(e.retryable());
    }

    @Test
    void forbiddenMapsToPermissionDeniedAndIsNotRetryable() {
        server.expect(once(), anything()).andRespond(withStatus(HttpStatus.FORBIDDEN)
            .body("{\"error\":{\"code\":\"scope_missing\",\"retry\":\"never\"}}"));
        ProviderException e = assertThrows(ProviderException.class, () -> provider.quotes("milk", "122001"));
        assertEquals(Kind.PERMISSION_DENIED, e.kind());
        assertEquals("scope_missing", e.providerCode());
        assertEquals("never", e.retryAdvice());
        assertFalse(e.retryable());
    }

    @Test
    void paymentRequiredMapsToCreditsExhaustedAndIsNotRetryable() {
        server.expect(once(), anything()).andRespond(withStatus(HttpStatus.PAYMENT_REQUIRED)
            .body("{\"error\":{\"code\":\"credits_exhausted\",\"retry\":\"never\"}}"));
        ProviderException e = assertThrows(ProviderException.class, () -> provider.quotes("milk", "122001"));
        assertEquals(Kind.CREDITS_EXHAUSTED, e.kind());
        assertFalse(e.retryable());
    }

    @Test
    void tooManyRequestsPreservesProviderRetryAdvice() {
        server.expect(once(), anything()).andRespond(withStatus(HttpStatus.TOO_MANY_REQUESTS)
            .body("{\"error\":{\"code\":\"rate_limited\",\"retry\":\"after_reset\"}}"));
        ProviderException e = assertThrows(ProviderException.class, () -> provider.quotes("milk", "122001"));
        assertEquals(Kind.RATE_LIMITED, e.kind());
        assertEquals("after_reset", e.retryAdvice());
        assertTrue(e.retryable());
    }

    @Test
    void serverErrorMapsToUnavailable() {
        server.expect(once(), anything()).andRespond(withStatus(HttpStatus.SERVICE_UNAVAILABLE));
        ProviderException e = assertThrows(ProviderException.class, () -> provider.quotes("milk", "122001"));
        assertEquals(Kind.UNAVAILABLE, e.kind());
        assertTrue(e.retryable());
    }

    @Test
    void errorMessagesDoNotLeakThePinCode() {
        server.expect(once(), anything()).andRespond(withStatus(HttpStatus.INTERNAL_SERVER_ERROR));
        ProviderException e = assertThrows(ProviderException.class, () -> provider.quotes("milk", "122001"));
        assertFalse(e.getMessage().contains("122001"));
    }
}
