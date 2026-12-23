package com.pantrypal;

import com.fasterxml.jackson.annotation.JsonAnySetter;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonSetter;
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
    public void setEmailEnabled(Boolean value) { requireNotNull("emailEnabled", value); emailEnabled = value; presentFields.add("emailEnabled"); }
    @JsonSetter("lowStockEnabled")
    public void setLowStockEnabled(Boolean value) { requireNotNull("lowStockEnabled", value); lowStockEnabled = value; presentFields.add("lowStockEnabled"); }
    @JsonSetter("expiryEnabled")
    public void setExpiryEnabled(Boolean value) { requireNotNull("expiryEnabled", value); expiryEnabled = value; presentFields.add("expiryEnabled"); }
    @JsonSetter("cadence")
    public void setCadence(String value) { requireNotNull("cadence", value); cadence = value; presentFields.add("cadence"); }
    @JsonSetter("deliveryTime")
    public void setDeliveryTime(String value) { requireNotNull("deliveryTime", value); deliveryTime = value; presentFields.add("deliveryTime"); }
    @JsonSetter("timezone")
    public void setTimezone(String value) { requireNotNull("timezone", value); timezone = value; presentFields.add("timezone"); }
    @JsonSetter("expiryLeadTimeDays")
    public void setExpiryLeadTimeDays(Integer value) { requireNotNull("expiryLeadTimeDays", value); expiryLeadTimeDays = value; presentFields.add("expiryLeadTimeDays"); }

    @JsonAnySetter
    public void unknown(String field, Object value) {
        throw new IllegalArgumentException("Unknown reminder preference field: " + field);
    }

    private void requireNotNull(String field, Object value) {
        if (value == null) throw new IllegalArgumentException(field + " must not be null");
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
