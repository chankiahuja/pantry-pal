package com.pantrypal;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Transactional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc(addFilters = false)
@Transactional
class PriceLocationResponseContractTest {
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper objectMapper;
    @Autowired PantryRepository repository;
    @Autowired AccountDeletionService accountDeletionService;

    @Test
    void priceLocationIsExactPersistentAndAccountScoped() throws Exception {
        long alice = account("price-location-alice");
        long bob = account("price-location-bob");
        var alicePrincipal = new TestingAuthenticationToken(Long.toString(alice), null);
        var bobPrincipal = new TestingAuthenticationToken(Long.toString(bob), null);

        JsonNode initial = body(mvc.perform(get("/api/price-location").principal(alicePrincipal))
            .andExpect(status().isOk()).andReturn());
        assertFields(initial, "countryCode", "postalCode");
        assertThat(initial.get("countryCode").isNull()).isTrue();
        assertThat(initial.get("postalCode").isNull()).isTrue();

        JsonNode saved = body(mvc.perform(patch("/api/price-location").principal(alicePrincipal)
                .contentType("application/json")
                .content("{\"countryCode\":\" in \",\"postalCode\":\" 134109 \"}"))
            .andExpect(status().isOk()).andReturn());
        assertFields(saved, "countryCode", "postalCode");
        assertThat(saved.get("countryCode").asText()).isEqualTo("IN");
        assertThat(saved.get("postalCode").asText()).isEqualTo("134109");

        JsonNode fresh = body(mvc.perform(get("/api/price-location").principal(alicePrincipal))
            .andExpect(status().isOk()).andReturn());
        assertThat(fresh).isEqualTo(saved);

        JsonNode bobInitial = body(mvc.perform(get("/api/price-location").principal(bobPrincipal))
            .andExpect(status().isOk()).andReturn());
        assertThat(bobInitial.get("countryCode").isNull()).isTrue();
        assertThat(bobInitial.get("postalCode").isNull()).isTrue();

        mvc.perform(patch("/api/price-location").principal(bobPrincipal)
                .contentType("application/json")
                .content("{\"countryCode\":\"US\",\"postalCode\":\"94043\"}"))
            .andExpect(status().isOk());
        JsonNode aliceAfterBob = body(mvc.perform(get("/api/price-location").principal(alicePrincipal))
            .andExpect(status().isOk()).andReturn());
        assertThat(aliceAfterBob).isEqualTo(saved);

        mvc.perform(patch("/api/price-location").principal(alicePrincipal)
                .contentType("application/json")
                .content("{\"countryCode\":\"IN\",\"postalCode\":\"110001\"}"))
            .andExpect(status().isOk());
        JsonNode updated = body(mvc.perform(get("/api/price-location").principal(alicePrincipal))
            .andExpect(status().isOk()).andReturn());
        assertThat(updated.get("postalCode").asText()).isEqualTo("110001");
    }

    @Test
    void validatesCountryPostalCombinations() {
        PantryService.validatePriceLocation("IN", "134109");
        PantryService.validatePriceLocation("US", "94043-1234");
        PantryService.validatePriceLocation("GB", "SW1A 1AA");
        assertThatThrownBy(() -> PantryService.validatePriceLocation("IN", "12345"))
            .hasMessageContaining("postalCode is not valid for IN");
        assertThatThrownBy(() -> PantryService.validatePriceLocation("XX", "12345"))
            .hasMessageContaining("Unsupported country code");
    }

    @Test
    void deletingAccountCascadesSavedPriceLocation() throws Exception {
        long owner = account("price-location-cascade");
        var principal = new TestingAuthenticationToken(Long.toString(owner), null);
        mvc.perform(patch("/api/price-location").principal(principal)
                .contentType("application/json")
                .content("{\"countryCode\":\"IN\",\"postalCode\":\"134109\"}"))
            .andExpect(status().isOk());

        assertThat(repository.query(
            "SELECT account_id FROM account_price_locations WHERE account_id=?",
            owner)).hasSize(1);

        accountDeletionService.delete(owner);

        assertThat(repository.query(
            "SELECT account_id FROM account_price_locations WHERE account_id=?",
            owner)).isEmpty();
    }

    private long account(String prefix) {
        return repository.insert("accounts", Map.of(
            "email", prefix + "-" + System.nanoTime() + "@example.com",
            "display_name", prefix));
    }

    private JsonNode body(MvcResult result) throws Exception {
        return objectMapper.readTree(result.getResponse().getContentAsString());
    }

    private void assertFields(JsonNode node, String... fields) {
        Set<String> actual = new HashSet<>();
        node.fieldNames().forEachRemaining(actual::add);
        assertThat(actual).containsExactlyInAnyOrder(fields);
    }
}
