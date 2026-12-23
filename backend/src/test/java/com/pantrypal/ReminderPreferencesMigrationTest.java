package com.pantrypal;

import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import static org.assertj.core.api.Assertions.assertThat;

class ReminderPreferencesMigrationTest {
    private String databaseUrl() {
        return "jdbc:h2:mem:reminder_migration_" + UUID.randomUUID().toString().replace("-", "")
            + ";MODE=PostgreSQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE";
    }

    private Flyway flyway(String url, MigrationVersion target) {
        var configuration = Flyway.configure().dataSource(url, "sa", "");
        if (target != null) configuration.target(target);
        return configuration.load();
    }

    @Test
    void freshMigrationCreatesDefaultsTable() {
        String url = databaseUrl();
        flyway(url, null).migrate();
        JdbcTemplate jdbc = new JdbcTemplate(new DriverManagerDataSource(url, "sa", ""));

        assertThat(jdbc.queryForObject(
            "SELECT COUNT(*) FROM information_schema.tables WHERE LOWER(table_name)= 'account_reminder_preferences'",
            Integer.class)).isEqualTo(1);
    }

    @Test
    void upgradeFromV9BackfillsEveryExistingAccountWithDefaults() {
        String url = databaseUrl();
        flyway(url, MigrationVersion.fromVersion("9")).migrate();
        JdbcTemplate jdbc = new JdbcTemplate(new DriverManagerDataSource(url, "sa", ""));
        jdbc.update("INSERT INTO accounts (id,email,display_name) VALUES (41,'existing-one@example.com','Existing One')");
        jdbc.update("INSERT INTO accounts (id,email,display_name) VALUES (42,'existing-two@example.com','Existing Two')");
        jdbc.update("INSERT INTO accounts (id,email,display_name) VALUES (43,'existing-three@example.com','Existing Three')");

        flyway(url, null).migrate();

        assertThat(jdbc.queryForObject(
            "SELECT COUNT(*) FROM account_reminder_preferences",
            Integer.class)).isEqualTo(3);
        assertThat(jdbc.queryForObject(
            "SELECT COUNT(*) FROM account_reminder_preferences p JOIN accounts a ON a.id=p.account_id",
            Integer.class)).isEqualTo(3);
        for (long accountId : new long[]{41L, 42L, 43L}) {
            assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM account_reminder_preferences WHERE account_id=?",
                Integer.class, accountId)).isEqualTo(1);
            assertThat(jdbc.queryForMap(
                "SELECT email_enabled, low_stock_enabled, expiry_enabled, cadence, delivery_time, timezone, expiry_lead_time_days " +
                    "FROM account_reminder_preferences WHERE account_id=?",
                accountId)).containsEntry("email_enabled", false)
                .containsEntry("low_stock_enabled", true)
                .containsEntry("expiry_enabled", true)
                .containsEntry("cadence", "EVERY_3_DAYS")
                .containsEntry("delivery_time", "09:00")
                .containsEntry("timezone", "UTC")
                .containsEntry("expiry_lead_time_days", 1);
        }
    }
}
