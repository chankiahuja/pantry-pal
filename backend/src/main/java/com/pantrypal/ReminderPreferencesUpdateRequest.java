package com.pantrypal;

import com.fasterxml.jackson.annotation.JsonAnySetter;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonSetter;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.HashSet;
import java.util.Set;

@JsonIgnoreProperties(ignoreUnknown = false)
public class ReminderPreferencesUpdateRequest {
    private Boolean emailEnabled;
    private Boolean lowStockEnabled;
    private Boolean expiryEnabled;
    private String cadence;
    private String deliveryTime;
    private String timezone;
    private Integer expiryLeadTimeDays;
    private final Set<String> presentFields = new HashSet<>();

    @JsonSetter("emailEnabled")
    public void setEmailEnabled(JsonNode value) {
        requireBoolean("emailEnabled", value);
        emailEnabled = value.booleanValue();
        presentFields.add("emailEnabled");
    }
    @JsonSetter("lowStockEnabled")
    public void setLowStockEnabled(JsonNode value) {
        requireBoolean("lowStockEnabled", value);
        lowStockEnabled = value.booleanValue();
        presentFields.add("lowStockEnabled");
    }
    @JsonSetter("expiryEnabled")
    public void setExpiryEnabled(JsonNode value) {
        requireBoolean("expiryEnabled", value);
        expiryEnabled = value.booleanValue();
        presentFields.add("expiryEnabled");
    }
    @JsonSetter("cadence")
    public void setCadence(JsonNode value) {
        requireText("cadence", value);
        cadence = value.textValue();
        presentFields.add("cadence");
    }
    @JsonSetter("deliveryTime")
    public void setDeliveryTime(JsonNode value) {
        requireText("deliveryTime", value);
        deliveryTime = value.textValue();
        presentFields.add("deliveryTime");
    }
    @JsonSetter("timezone")
    public void setTimezone(JsonNode value) {
        requireText("timezone", value);
        timezone = value.textValue();
        presentFields.add("timezone");
    }
    @JsonSetter("expiryLeadTimeDays")
    public void setExpiryLeadTimeDays(JsonNode value) {
        requireInteger("expiryLeadTimeDays", value);
        expiryLeadTimeDays = value.intValue();
        presentFields.add("expiryLeadTimeDays");
    }

    @JsonAnySetter
    public void unknown(String field, Object value) {
        throw new IllegalArgumentException("Unknown reminder preference field: " + field);
    }

    private void requireBoolean(String field, JsonNode value) {
        if (value == null || value.isNull() || !value.isBoolean()) {
            throw new IllegalArgumentException(field + " must be a JSON boolean");
        }
    }

    private void requireText(String field, JsonNode value) {
        if (value == null || value.isNull() || !value.isTextual()) {
            throw new IllegalArgumentException(field + " must be JSON text");
        }
    }

    private void requireInteger(String field, JsonNode value) {
        if (value == null || value.isNull() || !value.isIntegralNumber()
            || value.canConvertToInt() == false) {
            throw new IllegalArgumentException(field + " must be a JSON integer");
        }
    }

    public Boolean getEmailEnabled() { return emailEnabled; }
    public Boolean getLowStockEnabled() { return lowStockEnabled; }
    public Boolean getExpiryEnabled() { return expiryEnabled; }
    public String getCadence() { return cadence; }
    public String getDeliveryTime() { return deliveryTime; }
    public String getTimezone() { return timezone; }
    public Integer getExpiryLeadTimeDays() { return expiryLeadTimeDays; }
    public Set<String> presentFields() { return presentFields; }
    public boolean isEmpty() { return presentFields.isEmpty(); }
}
