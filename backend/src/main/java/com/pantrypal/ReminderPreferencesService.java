package com.pantrypal;

import java.time.ZoneId;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
public class ReminderPreferencesService {
    private static final Set<String> CADENCES = Set.of("EVERY_3_DAYS", "WEEKLY");
    private static final Set<Integer> EXPIRY_LEAD_TIMES = Set.of(1, 3, 7, 14, 30);

    private final PantryRepository repository;

    public ReminderPreferencesService(PantryRepository repository) {
        this.repository = repository;
    }

    @Transactional
    public ReminderPreferencesResponse get(Long accountId) {
        requireAccount(accountId);
        ensurePreferences(accountId);
        return read(accountId);
    }

    @Transactional
    public ReminderPreferencesResponse update(Long accountId, ReminderPreferencesUpdateRequest request) {
        requireAccount(accountId);
        ensurePreferences(accountId);

        ReminderPreferencesResponse current = read(accountId);
        ReminderPreferencesResponse combined = new ReminderPreferencesResponse(
            current.version(),
            request.presentFields().contains("emailEnabled") ? request.getEmailEnabled() : current.emailEnabled(),
            request.presentFields().contains("lowStockEnabled") ? request.getLowStockEnabled() : current.lowStockEnabled(),
            request.presentFields().contains("expiryEnabled") ? request.getExpiryEnabled() : current.expiryEnabled(),
            request.presentFields().contains("cadence") ? request.getCadence() : current.cadence(),
            request.presentFields().contains("deliveryTime") ? request.getDeliveryTime() : current.deliveryTime(),
            request.presentFields().contains("timezone") ? request.getTimezone() : current.timezone(),
            request.presentFields().contains("expiryLeadTimeDays") ? request.getExpiryLeadTimeDays() : current.expiryLeadTimeDays());
        validate(combined);

        repository.execute("""
            UPDATE account_reminder_preferences
            SET email_enabled=?, low_stock_enabled=?, expiry_enabled=?, cadence=?,
                delivery_time=?, timezone=?, expiry_lead_time_days=?, updated_at=CURRENT_TIMESTAMP
            WHERE account_id=?
            """,
            combined.emailEnabled(), combined.lowStockEnabled(), combined.expiryEnabled(),
            combined.cadence(), combined.deliveryTime(), combined.timezone(),
            combined.expiryLeadTimeDays(), accountId);
        return read(accountId);
    }

    private void ensurePreferences(Long accountId) {
        var existing = repository.query(
            "SELECT account_id FROM account_reminder_preferences WHERE account_id=? FOR UPDATE", accountId);
        if (!existing.isEmpty()) return;
        repository.execute("""
            INSERT INTO account_reminder_preferences (
                account_id, preference_version, email_enabled, low_stock_enabled, expiry_enabled,
                cadence, delivery_time, timezone, expiry_lead_time_days
            ) VALUES (?, 1, FALSE, TRUE, TRUE, 'EVERY_3_DAYS', '09:00', 'UTC', 1)
            """, accountId);
        repository.query(
            "SELECT account_id FROM account_reminder_preferences WHERE account_id=? FOR UPDATE", accountId);
    }

    private ReminderPreferencesResponse read(Long accountId) {
        Map<String, Object> row = repository.one("""
            SELECT preference_version, email_enabled, low_stock_enabled, expiry_enabled,
                   cadence, delivery_time, timezone, expiry_lead_time_days
            FROM account_reminder_preferences
            WHERE account_id=? FOR UPDATE
            """, accountId);
        return new ReminderPreferencesResponse(
            number(row, "preferenceVersion"),
            Boolean.TRUE.equals(row.get("emailEnabled")),
            Boolean.TRUE.equals(row.get("lowStockEnabled")),
            Boolean.TRUE.equals(row.get("expiryEnabled")),
            (String) row.get("cadence"),
            (String) row.get("deliveryTime"),
            (String) row.get("timezone"),
            number(row, "expiryLeadTimeDays"));
    }

    private int number(Map<String, Object> row, String key) {
        return ((Number) row.get(key)).intValue();
    }

    private void requireAccount(Long accountId) {
        if (accountId == null || repository.query("SELECT id FROM accounts WHERE id=? FOR UPDATE", accountId).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Sign in to continue");
        }
    }

    private void validate(ReminderPreferencesResponse values) {
        if (!CADENCES.contains(values.cadence())) bad("cadence must be EVERY_3_DAYS or WEEKLY");
        if (values.deliveryTime() == null || !values.deliveryTime().matches("(?:[01][0-9]|2[0-3]):[0-5][0-9]")) {
            bad("deliveryTime must be HH:mm");
        }
        if (values.timezone() == null || !validTimezone(values.timezone())) {
            bad("timezone must be a valid IANA timezone identifier");
        }
        if (!EXPIRY_LEAD_TIMES.contains(values.expiryLeadTimeDays())) {
            bad("expiryLeadTimeDays must be 1, 3, 7, 14 or 30");
        }
        if (values.emailEnabled() && !values.lowStockEnabled() && !values.expiryEnabled()) {
            bad("emailEnabled requires lowStockEnabled or expiryEnabled");
        }
    }

    private boolean validTimezone(String timezone) {
        if (timezone.isBlank() || timezone.startsWith("+") || timezone.startsWith("-")) return false;
        if (!timezone.equals("UTC") && !ZoneId.getAvailableZoneIds().contains(timezone)) return false;
        try {
            ZoneId.of(timezone);
            return true;
        } catch (RuntimeException exception) {
            return false;
        }
    }

    static void bad(String message) {
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }
}
