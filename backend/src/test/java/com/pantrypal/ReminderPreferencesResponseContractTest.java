package com.pantrypal;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Map;
import java.util.HashSet;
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
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc(addFilters = false)
@Transactional
class ReminderPreferencesResponseContractTest {
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper objectMapper;
    @Autowired PantryRepository repository;

    @Test
    void defaultsArePersistedAndAccountScoped() throws Exception {
        long alice = account("reminder-alice");
        long bob = account("reminder-bob");
        var alicePrincipal = new TestingAuthenticationToken(Long.toString(alice), null);
        var bobPrincipal = new TestingAuthenticationToken(Long.toString(bob), null);

        JsonNode initial = body(mvc.perform(get("/api/reminder-preferences").principal(alicePrincipal))
            .andExpect(status().isOk()).andReturn());
        assertThat(repository.query(
            "SELECT account_id FROM account_reminder_preferences WHERE account_id=?",
            alice)).hasSize(1);
        assertFields(initial, "version", "emailEnabled", "lowStockEnabled", "expiryEnabled",
            "cadence", "deliveryTime", "timezone", "expiryLeadTimeDays");
        assertThat(initial.get("version").asInt()).isEqualTo(1);
        assertThat(initial.get("emailEnabled").asBoolean()).isFalse();
        assertThat(initial.get("lowStockEnabled").asBoolean()).isTrue();
        assertThat(initial.get("expiryEnabled").asBoolean()).isTrue();
        assertThat(initial.get("cadence").asText()).isEqualTo("EVERY_3_DAYS");
        assertThat(initial.get("deliveryTime").asText()).isEqualTo("09:00");
        assertThat(initial.get("timezone").asText()).isEqualTo("UTC");
        assertThat(initial.get("expiryLeadTimeDays").asInt()).isEqualTo(1);

        JsonNode bobInitial = body(mvc.perform(get("/api/reminder-preferences").principal(bobPrincipal))
            .andExpect(status().isOk()).andReturn());
        assertThat(bobInitial).isEqualTo(initial);

        mvc.perform(patch("/api/reminder-preferences").principal(alicePrincipal)
                .contentType("application/json")
                .content("{\"cadence\":\"WEEKLY\",\"deliveryTime\":\"18:30\",\"timezone\":\"Asia/Kolkata\",\"expiryLeadTimeDays\":7}"))
            .andExpect(status().isOk());
        JsonNode aliceUpdated = body(mvc.perform(get("/api/reminder-preferences").principal(alicePrincipal))
            .andExpect(status().isOk()).andReturn());
        assertThat(aliceUpdated.get("cadence").asText()).isEqualTo("WEEKLY");
        assertThat(aliceUpdated.get("timezone").asText()).isEqualTo("Asia/Kolkata");

        JsonNode bobAfterAlice = body(mvc.perform(get("/api/reminder-preferences").principal(bobPrincipal))
            .andExpect(status().isOk()).andReturn());
        assertThat(bobAfterAlice).isEqualTo(initial);
    }

    @Test
    void validatesPartialUpdatesAndUnknownFields() throws Exception {
        long account = account("reminder-validation");
        var principal = new TestingAuthenticationToken(Long.toString(account), null);

        mvc.perform(patch("/api/reminder-preferences").principal(principal)
                .contentType("application/json")
                .content("{\"deliveryTime\":\"25:00\"}"))
            .andExpect(status().isBadRequest());
        mvc.perform(patch("/api/reminder-preferences").principal(principal)
                .contentType("application/json")
                .content("{\"timezone\":\"Not/AZone\"}"))
            .andExpect(status().isBadRequest());
        mvc.perform(patch("/api/reminder-preferences").principal(principal)
                .contentType("application/json")
                .content("{\"unknown\":true}"))
            .andExpect(status().isBadRequest());
        mvc.perform(patch("/api/reminder-preferences").principal(principal)
                .contentType("application/json")
                .content("{\"emailEnabled\":true,\"lowStockEnabled\":false,\"expiryEnabled\":false}"))
            .andExpect(status().isBadRequest());
        mvc.perform(patch("/api/reminder-preferences").principal(principal)
                .contentType("application/json")
                .content("{\"emailEnabled\":null}"))
            .andExpect(status().isBadRequest());
        mvc.perform(patch("/api/reminder-preferences").principal(principal)
                .contentType("application/json")
                .content("{}"))
            .andExpect(status().isBadRequest());
    }

    @Test
    void unauthenticatedReadIsUnauthorized() throws Exception {
        mvc.perform(get("/api/reminder-preferences"))
            .andExpect(status().isUnauthorized());
    }

    @Test
    void rejectsInvalidScalarTypesWithoutModifyingPreferences() throws Exception {
        long account = account("reminder-invalid-scalars");
        var principal = new TestingAuthenticationToken(Long.toString(account), null);
        JsonNode before = body(mvc.perform(get("/api/reminder-preferences").principal(principal))
            .andExpect(status().isOk()).andReturn());

        for (String invalid : new String[]{
            "{\"expiryLeadTimeDays\":1.9}",
            "{\"emailEnabled\":\"true\"}",
            "{\"emailEnabled\":1}",
            "{\"lowStockEnabled\":\"false\"}",
            "{\"expiryEnabled\":0}"
        }) {
            mvc.perform(patch("/api/reminder-preferences").principal(principal)
                    .contentType("application/json")
                    .content(invalid))
                .andExpect(status().isBadRequest());
            JsonNode after = body(mvc.perform(get("/api/reminder-preferences").principal(principal))
                .andExpect(status().isOk()).andReturn());
            assertThat(after).isEqualTo(before);
        }

        mvc.perform(patch("/api/reminder-preferences").principal(principal)
                .contentType("application/json")
                .content("{\"expiryLeadTimeDays\":7,\"emailEnabled\":false,\"lowStockEnabled\":true,\"expiryEnabled\":true}"))
            .andExpect(status().isOk());
    }

    @Test
    void validatesMergedEmailCategoryCombinations() throws Exception {
        long account = account("reminder-category-combinations");
        var principal = new TestingAuthenticationToken(Long.toString(account), null);

        mvc.perform(patch("/api/reminder-preferences").principal(principal)
                .contentType("application/json")
                .content("{\"emailEnabled\":true}"))
            .andExpect(status().isOk());

        mvc.perform(patch("/api/reminder-preferences").principal(principal)
                .contentType("application/json")
                .content("{\"lowStockEnabled\":false}"))
            .andExpect(status().isOk());
        mvc.perform(patch("/api/reminder-preferences").principal(principal)
                .contentType("application/json")
                .content("{\"expiryEnabled\":false}"))
            .andExpect(status().isBadRequest());

        JsonNode persisted = body(mvc.perform(get("/api/reminder-preferences").principal(principal))
            .andExpect(status().isOk()).andReturn());
        assertThat(persisted.get("emailEnabled").asBoolean()).isTrue();
        assertThat(persisted.get("lowStockEnabled").asBoolean()).isFalse();
        assertThat(persisted.get("expiryEnabled").asBoolean()).isTrue();

        mvc.perform(patch("/api/reminder-preferences").principal(principal)
                .contentType("application/json")
                .content("{\"emailEnabled\":false,\"lowStockEnabled\":false,\"expiryEnabled\":false}"))
            .andExpect(status().isOk());

        JsonNode disabled = body(mvc.perform(get("/api/reminder-preferences").principal(principal))
            .andExpect(status().isOk()).andReturn());
        assertThat(disabled.get("emailEnabled").asBoolean()).isFalse();
        assertThat(disabled.get("lowStockEnabled").asBoolean()).isFalse();
        assertThat(disabled.get("expiryEnabled").asBoolean()).isFalse();

        mvc.perform(patch("/api/reminder-preferences").principal(principal)
                .contentType("application/json")
                .content("{\"expiryEnabled\":true,\"emailEnabled\":true}"))
            .andExpect(status().isOk());
    }

    @Test
    void authenticatedAliceCannotModifyBobPreferences() throws Exception {
        long alice = account("reminder-isolation-alice");
        long bob = account("reminder-isolation-bob");
        var alicePrincipal = new TestingAuthenticationToken(Long.toString(alice), null);
        var bobPrincipal = new TestingAuthenticationToken(Long.toString(bob), null);

        JsonNode bobBefore = body(mvc.perform(get("/api/reminder-preferences").principal(bobPrincipal))
            .andExpect(status().isOk()).andReturn());

        mvc.perform(patch("/api/reminder-preferences").principal(alicePrincipal)
                .contentType("application/json")
                .content("{\"cadence\":\"WEEKLY\",\"timezone\":\"Asia/Kolkata\",\"expiryLeadTimeDays\":30}"))
            .andExpect(status().isOk());

        JsonNode aliceAfter = body(mvc.perform(get("/api/reminder-preferences").principal(alicePrincipal))
            .andExpect(status().isOk()).andReturn());
        assertThat(aliceAfter.get("cadence").asText()).isEqualTo("WEEKLY");

        JsonNode bobAfter = body(mvc.perform(get("/api/reminder-preferences").principal(bobPrincipal))
            .andExpect(status().isOk()).andReturn());
        assertThat(bobAfter).isEqualTo(bobBefore);
        assertThat(repository.query(
            "SELECT account_id FROM account_reminder_preferences WHERE account_id=?",
            bob)).hasSize(1);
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
