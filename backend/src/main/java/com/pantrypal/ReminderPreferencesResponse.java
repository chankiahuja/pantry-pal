package com.pantrypal;

public record ReminderPreferencesResponse(
    int version,
    boolean emailEnabled,
    boolean lowStockEnabled,
    boolean expiryEnabled,
    String cadence,
    String deliveryTime,
    String timezone,
    int expiryLeadTimeDays) {
}
