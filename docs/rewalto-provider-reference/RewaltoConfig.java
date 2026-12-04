package com.pantrypal.compare;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

import java.time.Duration;
import java.util.Set;

@Configuration
@EnableConfigurationProperties(RewaltoConfig.RewaltoProperties.class)
@ConditionalOnProperty(name = "rewalto.enabled", havingValue = "true")
public class RewaltoConfig {

    /**
     * Example configuration (secret must come from environment/secret store):
     *
     * rewalto:
     *   enabled: true
     *   base-url: https://api.rewalto.com
     *   api-key: ${REWALTO_API_KEY}
     *   timeout: 5s
     *   allowed-account-ids: [123]
     *   daily-call-cap: 20
     *
     * allowed-account-ids and daily-call-cap are policy inputs, NOT enforced by
     * this HTTP-client configuration. The application service/call guard must
     * enforce the allowlist and daily cap before invoking this provider.
     */
    @ConfigurationProperties("rewalto")
    public record RewaltoProperties(
        boolean enabled,
        String baseUrl,
        String apiKey,
        Duration timeout,
        Set<Long> allowedAccountIds,
        int dailyCallCap
    ) {}

    @Bean
    RewaltoPriceProvider rewaltoPriceProvider(RewaltoProperties p) {
        if (p.apiKey() == null || p.apiKey().isBlank()) {
            throw new IllegalStateException("Rewalto is enabled but REWALTO_API_KEY is not configured");
        }
        if (p.baseUrl() == null || p.baseUrl().isBlank()) {
            throw new IllegalStateException("Rewalto is enabled but rewalto.base-url is not configured");
        }

        var factory = new SimpleClientHttpRequestFactory();
        Duration timeout = p.timeout() == null ? Duration.ofSeconds(5) : p.timeout();
        factory.setConnectTimeout(timeout);
        factory.setReadTimeout(timeout);

        // Rewalto docs: Authorization: Bearer <API key>.
        RestClient client = RestClient.builder()
            .baseUrl(p.baseUrl())
            .defaultHeader(HttpHeaders.AUTHORIZATION, "Bearer " + p.apiKey())
            .requestFactory(factory)
            .build();

        return new RewaltoPriceProvider(client);
    }
}
