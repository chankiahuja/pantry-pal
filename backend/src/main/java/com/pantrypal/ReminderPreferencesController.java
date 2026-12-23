package com.pantrypal;

import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/reminder-preferences")
public class ReminderPreferencesController {
    private final ReminderPreferencesService service;

    public ReminderPreferencesController(ReminderPreferencesService service) {
        this.service = service;
    }

    @GetMapping
    public ReminderPreferencesResponse get(Authentication authentication) {
        return service.get(account(authentication));
    }

    @PatchMapping
    public ReminderPreferencesResponse update(@RequestBody ReminderPreferencesUpdateRequest body, Authentication authentication) {
        if (body == null || body.isEmpty()) {
            throw new org.springframework.web.server.ResponseStatusException(
                org.springframework.http.HttpStatus.BAD_REQUEST, "At least one reminder preference field is required");
        }
        return service.update(account(authentication), body);
    }

    private Long account(Authentication authentication) {
        if (authentication == null) return null;
        try {
            return Long.parseLong(authentication.getName());
        } catch (NumberFormatException exception) {
            return null;
        }
    }
}
