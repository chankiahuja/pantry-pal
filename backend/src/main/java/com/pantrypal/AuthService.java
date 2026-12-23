package com.pantrypal;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.beans.factory.annotation.Qualifier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.mail.MailException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

@Service
public class AuthService {
    private static final Logger log = LoggerFactory.getLogger(AuthService.class);
    public record Account(long id, String email, String name) {}
    public record Challenge(String challengeId, String expiresAt, String resendAt) {}
    private final JdbcTemplate jdbc;
    private final AuthRateLimiter limits;
    private final OtpMailSender mail;
    private final Executor loginMailExecutor;
    private final Clock clock;
    private final TransactionTemplate tx;
    private final SecureRandom random = new SecureRandom();
    private final byte[] secret;
    private final long lifetimeSeconds, cooldownSeconds;
    private final int maxAttempts;
    public AuthService(JdbcTemplate jdbc, AuthRateLimiter limits, OtpMailSender mail, Clock clock, PlatformTransactionManager manager,
        @Qualifier("loginMailExecutor") Executor loginMailExecutor,
        @Value("${pantrypal.auth.otp-secret:}") String secret,
        @Value("${pantrypal.auth.otp-lifetime-seconds:300}") long lifetimeSeconds,
        @Value("${pantrypal.auth.resend-cooldown-seconds:30}") long cooldownSeconds,
        @Value("${pantrypal.auth.max-attempts:5}") int maxAttempts) {
        this.jdbc = jdbc; this.limits = limits; this.mail = mail; this.clock = clock;
        this.loginMailExecutor = loginMailExecutor;
        this.tx = new TransactionTemplate(manager);
        this.secret = secret.isBlank() ? random.generateSeed(32) : secret.getBytes(StandardCharsets.UTF_8);
        if (this.secret.length < 32 || lifetimeSeconds <= 0 || cooldownSeconds <= 0 || maxAttempts <= 0) {
            throw new IllegalArgumentException("Auth secret must have at least 32 bytes and limits must be positive");
        }
        this.lifetimeSeconds = lifetimeSeconds; this.cooldownSeconds = cooldownSeconds; this.maxAttempts = maxAttempts;
    }
    static String email(String raw) {
        if (raw == null || raw.length() > 254 || !raw.trim().matches("[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\\.[A-Za-z]{2,}")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a valid email address");
        }
        return raw.trim().toLowerCase(Locale.ROOT);
    }
    private String hash(String challenge, String code) {
        try {
            var mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret, "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal((challenge + ":" + code).getBytes(StandardCharsets.UTF_8)));
        } catch (Exception error) { throw new IllegalStateException(error); }
    }

    public Challenge requestCode(String rawEmail, String intent, String name, String ip) {
        String email = email(rawEmail);
        if (!List.of("login", "signup").contains(intent == null ? "" : intent)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose login or signup");
        }
        String displayName = name == null ? null : name.trim();
        if ("signup".equals(intent) && (displayName == null || displayName.isEmpty() || displayName.length() > 100)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a name of at most 100 characters");
        }
        limits.claim("request-ip", ip, 20, 0);
        limits.claim("request-email", email, 5, cooldownSeconds * 1000);
        limits.ensureChallenge(email);
        String id = UUID.randomUUID().toString(), code;
        do { code = String.format(Locale.ROOT, "%06d", random.nextInt(1_000_000)); } while (code.equals("123456"));
        long now = clock.millis(), expires = now + lifetimeSeconds * 1000;
        String codeHash = hash(id, code);
        // Reserve an unusable challenge, then release the connection before SMTP.
        tx.executeWithoutResult(status -> {
            jdbc.queryForMap("SELECT email FROM email_challenges WHERE email=? FOR UPDATE", email);
            jdbc.update("UPDATE email_challenges SET challenge_id=?,code_hash=?,intent=?,display_name=?,expires_at=?,attempts=0,used=TRUE WHERE email=?",
                id, codeHash, intent, "signup".equals(intent) ? displayName : null, expires, email);
        });
        if ("login".equals(intent)) {
            // Every login takes the same reservation/enqueue path. Account lookup
            // and SMTP run off-thread, so delivery latency/failure cannot reveal membership.
            final String loginCode = code;
            try { loginMailExecutor.execute(() -> deliverLogin(email, id, loginCode, codeHash)); }
            catch (RejectedExecutionException unavailable) {
                invalidate(email, id);
                throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Unable to request a code. Please try again shortly.");
            }
        } else {
            deliver(email, id, code, codeHash);
        }
        return new Challenge(id, Instant.ofEpochMilli(expires).toString(), Instant.ofEpochMilli(now + cooldownSeconds * 1000).toString());
    }

    private void deliverLogin(String email, String id, String code, String codeHash) {
        try {
            // Skip stale/expired queued work before sending anything.
            var current = jdbc.queryForList("SELECT challenge_id, expires_at FROM email_challenges WHERE email=?", email);
            if (current.isEmpty() || !id.equals(current.get(0).get("challenge_id"))
                || clock.millis() >= ((Number) current.get(0).get("expires_at")).longValue()) return;
            if (jdbc.queryForObject("SELECT COUNT(*) FROM accounts WHERE email=?", Integer.class, email) == 0) {
                invalidate(email, id);
                return;
            }
            deliver(email, id, code, codeHash);
        } catch (RuntimeException failure) {
            // No email address, code, SMTP diagnostics or exception text in logs.
            log.warn("Login code delivery failed; request another code after the cooldown");
        }
    }

    private void invalidate(String email, String id) {
        tx.executeWithoutResult(status -> jdbc.update(
            "UPDATE email_challenges SET code_hash=NULL,used=TRUE WHERE email=? AND challenge_id=?", email, id));
    }

    private void deliver(String email, String id, String code, String codeHash) {
        try { mail.send(email, code, lifetimeSeconds); }
        catch (MailException error) {
            // A delayed failure must not invalidate a newer resend.
            invalidate(email, id);
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Email could not be sent. Please try again shortly.");
        }
        tx.executeWithoutResult(status -> jdbc.update(
            "UPDATE email_challenges SET used=FALSE WHERE email=? AND challenge_id=? AND code_hash=?", email, id, codeHash));
    }

    public Account verify(String rawEmail, String challengeId, String code, String ip) {
        String email = email(rawEmail);
        limits.claim("verify-ip", ip, 60, 0);
        limits.claim("verify-email", email, 20, 0);
        if (challengeId == null || challengeId.length() != 36 || code == null || !code.matches("[0-9]{6}")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a valid six-digit verification code");
        }
        // Expected rejections must commit attempt counts and consumed challenges.
        // Throw them after commit; unexpected database failures still roll back.
        var result = tx.execute(status -> {
            try { return new VerificationResult(verifyChallenge(email, challengeId, code), null); }
            catch (ResponseStatusException rejection) { return new VerificationResult(null, rejection); }
        });
        if (result.rejection() != null) throw result.rejection();
        return result.account();
    }
    private record VerificationResult(Account account, ResponseStatusException rejection) {}
    private Account verifyChallenge(String email, String challengeId, String code) {
        var rows = jdbc.queryForList("SELECT * FROM email_challenges WHERE email=? FOR UPDATE", email);
        if (rows.isEmpty()) throw invalid();
        var row = rows.get(0);
        try { return verifyReservedChallenge(email, challengeId, code, row); }
        catch (ResponseStatusException rejection) {
            // An undelivered login must behave like a wrong/expired/used login
            // code, including after the attempt cap. Global rate limits still apply.
            if ("login".equals(row.get("intent"))) throw invalid();
            throw rejection;
        }
    }
    private Account verifyReservedChallenge(String email, String challengeId, String code, Map<String, Object> row) {
        if (!challengeId.equals(row.get("challenge_id")) || Boolean.TRUE.equals(row.get("used")) || row.get("code_hash") == null) throw invalid();
        if (clock.millis() >= ((Number) row.get("expires_at")).longValue()) {
            throw new ResponseStatusException(HttpStatus.GONE, "This code has expired. Request another code.");
        }
        int attempts = ((Number) row.get("attempts")).intValue();
        if (attempts >= maxAttempts) throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Too many attempts. Request another code.");
        jdbc.update("UPDATE email_challenges SET attempts=attempts+1 WHERE email=?", email);
        if (!MessageDigest.isEqual(hash(challengeId, code).getBytes(StandardCharsets.US_ASCII), row.get("code_hash").toString().getBytes(StandardCharsets.US_ASCII))) throw invalid();
        var accounts = jdbc.queryForList("SELECT id FROM accounts WHERE email=?", email);
        jdbc.update("UPDATE email_challenges SET used=TRUE,code_hash=NULL WHERE email=?", email);
        if (accounts.isEmpty()) {
            if (!"signup".equals(row.get("intent"))) throw invalid();
            KeyHolder keys = new GeneratedKeyHolder();
            jdbc.update(connection -> {
                var statement = connection.prepareStatement(
                    "INSERT INTO accounts(email,display_name) VALUES (?,?)",
                    new String[]{"id"});
                statement.setString(1, email);
                statement.setString(2, (String) row.get("display_name"));
                return statement;
            }, keys);
            long accountId = Objects.requireNonNull(keys.getKey()).longValue();
            jdbc.update("""
                INSERT INTO account_reminder_preferences (
                    account_id, preference_version, email_enabled, low_stock_enabled, expiry_enabled,
                    cadence, delivery_time, timezone, expiry_lead_time_days
                ) VALUES (?, 1, FALSE, TRUE, TRUE, 'EVERY_3_DAYS', '09:00', 'UTC', 1)
                """, accountId);
        }
        // Populate the string FK before any authenticated Spring Session can be saved.
        // Existing accounts were backfilled by V7; new accounts obtain their ID here.
        jdbc.update("UPDATE accounts SET session_principal=CAST(id AS VARCHAR(100)) WHERE email=? AND session_principal IS NULL", email);
        return accountByEmail(email);
    }
    private ResponseStatusException invalid() { return new ResponseStatusException(HttpStatus.BAD_REQUEST, "We couldn't verify this code. Check your email and code, or request another. If you haven't registered, create an account first."); }
    public Account account(long id) {
        var row = jdbc.queryForMap("SELECT * FROM accounts WHERE id=?", id);
        return new Account(id, row.get("email").toString(), (String) row.get("display_name"));
    }
    private Account accountByEmail(String email) {
        return account(jdbc.queryForObject("SELECT id FROM accounts WHERE email=?", Long.class, email));
    }
}
