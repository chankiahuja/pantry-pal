import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { authFeatures } from "../lib/auth-features";
import React from "react";
import { JSDOM } from "jsdom";
import { MockPantryApi } from "../mocks/pantry-api";
import type { ReminderPreferences } from "@workspace/api-client-react";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/login" });
for (const key of ["window", "document", "navigator", "location", "history", "HTMLElement", "HTMLInputElement", "HTMLButtonElement", "HTMLSelectElement", "HTMLTextAreaElement", "HTMLFormElement", "Element", "Node", "Event", "MouseEvent", "CustomEvent", "KeyboardEvent", "NodeFilter", "MutationObserver", "getComputedStyle", "localStorage"] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? dom.window : dom.window[key] });
}
Object.defineProperty(globalThis, "React", { configurable: true, value: React });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
Object.defineProperty(globalThis, "ResizeObserver", {
  configurable: true,
  value: class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
});
// Wouter's external-store shim chooses its browser implementation at import time.
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { Router } = await import("wouter");
const { memoryLocation } = await import("wouter/memory-location");
const { getInventoryStats, getGetInventoryStatsQueryKey, setCsrfToken } = await import("@workspace/api-client-react");
const { act, cleanup, fireEvent, render, screen, waitFor, within } = await import("@testing-library/react");
const { AppRoutes } = await import("../App");
const { LoginGate, useSessionAccess } = await import("../lib/preview-access");
const { RouteLoadingBoundary } = await import("../components/route-loading-boundary");
const originalFetch = globalThis.fetch;
const clients = new Set<InstanceType<typeof QueryClient>>();
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.clear();
  setCsrfToken(null);
  globalThis.fetch = originalFetch;
  localStorage.clear();
  dom.window.sessionStorage.clear();
  mock.restoreAll();
});

class AuthApi {
  authenticated = false;
  csrf = "anonymous-token";
  requests: { path: string; method: string; csrf: string | null; body: Record<string, unknown> }[] = [];
  pantry = new MockPantryApi();
  codeFailure = 0;
  codeFailureMessage = "Too many requests. Please wait before trying again.";
  verifyFailure = "";
  codeGate: Promise<void> | null = null;
  loseVerifyResponse = false;
  account = { id: 1, email: "user@example.com", name: "User" as string | null };
  logoutFailure = false;
  logoutGate: Promise<void> | null = null;
  recentAuthentication = true;
  deletionFailure = false;
  deletionGate: Promise<void> | null = null;
  reminderPreferences: ReminderPreferences = {
    version: 1 as const,
    emailEnabled: false,
    lowStockEnabled: true,
    expiryEnabled: true,
    cadence: "EVERY_3_DAYS" as const,
    deliveryTime: "09:00",
    timezone: "UTC",
    expiryLeadTimeDays: 1 as const,
  };
  reminderPreferencesFailure = false;
  reminderPreferencesSaveFailure = false;
  reminderPreferencesLoadGate: Promise<void> | null = null;
  reminderPreferencesSaveResponse: ((json: (v: unknown, s?: number) => Response) => Response | Promise<Response>) | null = null;
  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(input), "http://localhost").pathname;
    const method = (init?.method || "GET").toUpperCase();
    const csrf = new Headers(init?.headers).get("X-CSRF-TOKEN");
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    this.requests.push({ path, method, csrf, body });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
    if (path === "/api/auth/session" && method === "GET")
      return json({ authenticated: this.authenticated, account: this.authenticated ? this.account : null, csrfToken: this.csrf });
    if (path === "/api/feedback/config") return json({ supportEmail: null, responseTime: null });
    if (path.startsWith("/api/auth/") && csrf !== this.csrf) return json({ error: "CSRF missing" }, 403);
    if (path === "/api/auth/code") {
      if (this.codeGate) await this.codeGate;
      if (this.codeFailure) return json({ error: this.codeFailureMessage }, this.codeFailure);
      return json({ challengeId: "challenge-1", expiresAt: new Date(Date.now() + 300_000).toISOString(), resendAt: new Date(Date.now() + 30_000).toISOString() });
    }
    if (path === "/api/auth/verify") {
      if (this.verifyFailure) return json({ error: this.verifyFailure }, 400);
      if (body.code !== "654321") return json({ error: "Invalid code" }, 400);
      this.authenticated = true; this.csrf = "signed-in-token";
      if (this.loseVerifyResponse) throw new TypeError("Verification response lost after commit");
      return json({ authenticated: true, account: this.account, csrfToken: this.csrf });
    }
    if (path === "/api/auth/logout") {
      if (this.logoutGate) await this.logoutGate;
      if (this.logoutFailure) return json({ error: "Logout unavailable" }, 500);
      this.authenticated = false; this.csrf = "new-anonymous-token";
      return json({ authenticated: false, account: null, csrfToken: this.csrf });
    }
    if (!this.authenticated) return json({ error: "Sign in" }, 401);
    if (path === "/api/account/deletion-status") return json({ recentAuthentication: this.recentAuthentication });
    if (path === "/api/reminder-preferences" && method === "GET") {
      if (this.reminderPreferencesLoadGate) await this.reminderPreferencesLoadGate;
      return this.reminderPreferencesFailure
        ? json({ error: "Temporary reminder failure" }, 500)
        : json(this.reminderPreferences);
    }
    if (path === "/api/reminder-preferences" && method === "PATCH") {
      if (csrf !== this.csrf) return json({ error: "CSRF missing" }, 403);
      if (this.reminderPreferencesSaveResponse) return this.reminderPreferencesSaveResponse(json);
      if (this.reminderPreferencesSaveFailure) return json({ error: "Temporary save failure" }, 500);
      this.reminderPreferences = { ...this.reminderPreferences, ...body } as typeof this.reminderPreferences;
      return json(this.reminderPreferences);
    }
    if (path === "/api/account" && method === "DELETE") {
      if (csrf !== this.csrf) return json({ error: "CSRF missing" }, 403);
      if (this.deletionGate) await this.deletionGate;
      if (this.deletionFailure) return json({ error: "Temporary failure" }, 500);
      this.authenticated = false;
      return new Response(null, { status: 204 });
    }
    return this.pantry.fetch(input, init);
  };
}

async function mount(path: string, api: AuthApi, preview = false) {
  globalThis.fetch = api.fetch;
  const location = memoryLocation({ path });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } } });
  clients.add(client);
  let view!: ReturnType<typeof render>;
  // Settle the initial async session check and route effects before entering input.
  await act(async () => {
    view = render(<QueryClientProvider client={client}><Router hook={location.hook}><AppRoutes preview={preview} /></Router></QueryClientProvider>);
  });
  return { ...view, client, location };
}

describe("privacy and account deletion", { concurrency: false }, () => {
  it("loads persisted reminder preferences and saves valid changes", async () => {
    const api = new AuthApi(); api.authenticated = true;
    await mount("/account", api);

    await screen.findByRole("heading", { name: "Reminder preferences" });
    await waitFor(() => assert.equal((screen.getByRole("switch", { name: "Email reminders" }) as HTMLButtonElement).getAttribute("aria-checked"), "false"));
    assert.equal((screen.getByRole("switch", { name: "Low-stock reminders" }) as HTMLButtonElement).getAttribute("aria-checked"), "true");
    assert.equal((screen.getByRole("combobox", { name: "Cadence" }) as HTMLSelectElement).value, "EVERY_3_DAYS");

    fireEvent.change(screen.getByRole("combobox", { name: "Cadence" }), { target: { value: "WEEKLY" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder preferences" }));
    await screen.findByText("Reminder preferences saved");
    assert.equal(api.reminderPreferences.cadence, "WEEKLY");
  });

  it("preserves reminder draft edits after save failure and supports retry", async () => {
    const api = new AuthApi(); api.authenticated = true; api.reminderPreferencesSaveFailure = true;
    await mount("/account", api);

    await screen.findByRole("heading", { name: "Reminder preferences" });
    fireEvent.change(await screen.findByRole("combobox", { name: "Cadence" }), { target: { value: "WEEKLY" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder preferences" }));
    await screen.findByText(/couldn't save your reminder preferences/i);
    assert.equal((screen.getByRole("combobox", { name: "Cadence" }) as HTMLSelectElement).value, "WEEKLY");

    api.reminderPreferencesSaveFailure = false;
    fireEvent.click(screen.getByRole("button", { name: "Save reminder preferences" }));
    await screen.findByText("Reminder preferences saved");
    assert.equal(api.reminderPreferences.cadence, "WEEKLY");
  });

  it("shows a recoverable reminder preference load error", async () => {
    const api = new AuthApi(); api.authenticated = true; api.reminderPreferencesFailure = true;
    await mount("/account", api);
    await screen.findByText("We couldn't load your reminder preferences.");
    assert.ok(screen.getByRole("button", { name: "Try loading again" }));
  });

  it("clears signed-in queries and only this account's read markers after confirmed deletion", async () => {
    const api = new AuthApi(); api.authenticated = true;
    localStorage.setItem("pantrypal-seen-notifications:1", "[]");
    localStorage.setItem("pantrypal-seen-notifications:2", "[\"other account\"]");
    const view = await mount("/account", api);
    view.client.setQueryData(["private-pantry"], { name: "Private stock" });
    fireEvent.click(await screen.findByRole("button", { name: "Delete account" }));
    const dialog = await screen.findByRole("dialog");
    const remove = within(dialog).getByRole("button", { name: "Delete account" });
    await waitFor(() => assert.equal((remove as HTMLButtonElement).disabled, false));
    fireEvent.click(remove);
    await screen.findByRole("heading", { name: "Welcome home." });
    assert.equal(api.authenticated, false);
    assert.equal(localStorage.getItem("pantrypal-seen-notifications:1"), null);
    assert.equal(localStorage.getItem("pantrypal-seen-notifications:2"), "[\"other account\"]");
    assert.equal(view.client.getQueryData(["private-pantry"]), undefined);
    assert.equal(screen.queryByRole("button", { name: /Account menu/ }), null);
  });
  it("opens the privacy notice without a session and labels provider details as draft", async () => {
    await mount("/privacy", new AuthApi());
    await screen.findByRole("heading", { name: "Privacy at PantryPal" });
    assert.ok(screen.getByText("Draft — deployment review pending."));
    assert.ok(screen.getByRole("heading", { name: "Deleting your account" }));
  });

  it("keeps deletion separate, cancels without a request and restores trigger focus", async () => {
    const api = new AuthApi(); api.authenticated = true;
    await mount("/account", api);
    const trigger = await screen.findByRole("button", { name: "Delete account" });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Delete your PantryPal account?" });
    await waitFor(() => assert.equal((within(dialog).getByRole("button", { name: "Keep my account" }) as HTMLButtonElement).disabled, false));
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep my account" }));
    await waitFor(() => assert.equal(screen.queryByRole("dialog"), null));
    await waitFor(() => assert.equal(document.activeElement, trigger));
    assert.equal(api.requests.filter(r => r.method === "DELETE").length, 0);
  });

  it("requires fresh OTP for an old session and uses the rotated CSRF token", async () => {
    const api = new AuthApi(); api.authenticated = true; api.recentAuthentication = false; api.deletionFailure = true;
    await mount("/account", api);
    fireEvent.click(await screen.findByRole("button", { name: "Delete account" }));
    const dialog = await screen.findByRole("dialog");
    await screen.findByRole("button", { name: "Request verification code" });
    assert.equal((within(dialog).getByRole("button", { name: "Delete account" }) as HTMLButtonElement).disabled, true);
    fireEvent.click(screen.getByRole("button", { name: "Request verification code" }));
    fireEvent.change(await screen.findByLabelText("Verification code"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify email" }));
    await screen.findByText("Email verified. Review the confirmation before deleting your account.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete account" }));
    await screen.findByText(/Deletion could not be confirmed/);
    assert.equal(api.requests.find(r => r.method === "DELETE")?.csrf, "signed-in-token");
    assert.equal(api.authenticated, true);
    assert.equal((within(dialog).getByRole("button", { name: "Delete account" }) as HTMLButtonElement).disabled, false);
  });

  it("prevents duplicate deletion and preserves account markers on failure for a retry", async () => {
    const api = new AuthApi(); api.authenticated = true; api.deletionFailure = true;
    let release!: () => void;
    api.deletionGate = new Promise<void>(resolve => { release = resolve; });
    localStorage.setItem("pantrypal-seen-notifications:1", "[]");
    await mount("/account", api);
    fireEvent.click(await screen.findByRole("button", { name: "Delete account" }));
    const dialog = await screen.findByRole("dialog");
    const remove = within(dialog).getByRole("button", { name: "Delete account" });
    await waitFor(() => assert.equal((remove as HTMLButtonElement).disabled, false));
    fireEvent.click(remove); fireEvent.click(remove);
    await screen.findByRole("button", { name: "Deleting your account…" });
    assert.equal(api.requests.filter(r => r.method === "DELETE").length, 1);
    await act(async () => { release(); });
    await screen.findByText(/Deletion could not be confirmed/);
    assert.equal(localStorage.getItem("pantrypal-seen-notifications:1"), "[]");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete account" }));
    await waitFor(() => assert.equal(api.requests.filter(r => r.method === "DELETE").length, 2));
  });
});

describe("route loading", { concurrency: false }, () => {
  it("shows a loading status until a deferred page is ready", async () => {
    let complete!: (page: { default: () => React.JSX.Element }) => void;
    const DeferredPage = React.lazy(() => new Promise<{ default: () => React.JSX.Element }>(resolve => { complete = resolve; }));
    const location = memoryLocation({ path: "/inventory" });
    render(<Router hook={location.hook}><RouteLoadingBoundary><DeferredPage /></RouteLoadingBoundary></Router>);
    assert.equal(screen.getByRole("status").textContent, "Loading page…");
    await act(async () => { complete({ default: () => <h1>Inventory ready</h1> }); });
    await screen.findByRole("heading", { name: "Inventory ready" });
    assert.equal(screen.queryByRole("status"), null);
  });

  it("offers reload after a failed page load and allows navigation to another page", async () => {
    const originalError = console.error;
    console.error = () => {}; // React reports the intentionally rejected import to the console.
    try {
      const FailedPage = React.lazy(() => Promise.reject(new Error("Chunk unavailable")));
      const location = memoryLocation({ path: "/inventory" });
      const view = render(<Router hook={location.hook}><RouteLoadingBoundary><FailedPage /></RouteLoadingBoundary></Router>);
      await screen.findByRole("alert");
      assert.ok(screen.getByRole("button", { name: "Reload page" }));
      view.rerender(<Router hook={location.hook}><RouteLoadingBoundary><h1>Shopping lists ready</h1></RouteLoadingBoundary></Router>);
      act(() => location.navigate("/shopping-lists"));
      await screen.findByRole("heading", { name: "Shopping lists ready" });
      assert.equal(screen.queryByRole("alert"), null);
    } finally {
      console.error = originalError;
    }
  });
});

describe("email-only launch", { concurrency: false }, () => {
  for (const scenario of [
    { path: "/login", error: "Unable to request a code. Please try again shortly." },
    { path: "/signup", error: "Email could not be sent. Please try again shortly." },
  ]) {
    it(`keeps ${scenario.path} on email entry after a 503 and permits recovery`, async () => {
      const api = new AuthApi();
      api.codeFailure = 503;
      api.codeFailureMessage = scenario.error;
      await mount(scenario.path, api);
      if (scenario.path === "/signup") fireEvent.change(await screen.findByLabelText(/Your name/), { target: { value: "New Person" } });
      fireEvent.change(await screen.findByLabelText("Email address"), { target: { value: "user@example.com" } });
      fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
      const error = await screen.findByText(scenario.error);
      assert.equal(error.getAttribute("aria-live"), "polite");
      assert.equal(screen.queryByLabelText("Verification code"), null);
      assert.equal((screen.getByLabelText("Email address") as HTMLInputElement).value, "user@example.com");
      assert.equal(api.authenticated, false);
      assert.equal(api.requests.filter(request => request.path === "/api/auth/verify").length, 0);
      api.codeFailure = 0;
      fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
      await screen.findByLabelText("Verification code");
      assert.equal(screen.queryByText(scenario.error), null);
    });
  }

  it("shows neutral guidance for accepted login and enables retry only after cooldown", async () => {
    const api = new AuthApi();
    await mount("/login", api);
    fireEvent.change(await screen.findByLabelText("Email address"), { target: { value: "user@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
    await screen.findByLabelText("Verification code");
    await screen.findByText("If an account exists for this email, we'll send a verification code.");
    assert.ok(screen.getByText(/Delivery may be delayed or unavailable.*resend countdown/));
    assert.equal(screen.queryByText("Code sent. Check your email inbox."), null);
    const resend = screen.getByRole("button", { name: /Resend in/ }) as HTMLButtonElement;
    assert.equal(resend.disabled, true);
    fireEvent.click(resend);
    assert.equal(api.requests.filter(request => request.path === "/api/auth/code").length, 1);
    const later = Date.now() + 31_000;
    mock.method(Date, "now", () => later);
    await waitFor(() => assert.equal(resend.disabled, false), { timeout: 2500 });
    fireEvent.click(screen.getByRole("button", { name: "Resend code" }));
    await waitFor(() => assert.equal(api.requests.filter(request => request.path === "/api/auth/code").length, 2));
    await waitFor(() => assert.equal((screen.getByRole("button", { name: /Resend in/ }) as HTMLButtonElement).disabled, true));
    assert.equal(api.authenticated, false);
  });

  it("uses conditional login copy and offers signup after a generic verification failure", async () => {
    const api = new AuthApi();
    api.verifyFailure = "We couldn't verify this code. Check your email and code, or request another. If you haven't registered, create an account first.";
    await mount("/login", api);
    fireEvent.change(await screen.findByLabelText("Email address"), { target: { value: "unknown@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
    await screen.findByLabelText("Verification code");
    await screen.findByText("If an account exists for this email, we'll send a verification code.");
    assert.equal(screen.queryByText("Code sent. Check your email inbox."), null);
    assert.match(document.body.textContent ?? "", /Check your spam folder or email address/);
    fireEvent.change(screen.getByLabelText("Verification code"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify & continue" }));
    await screen.findByText(api.verifyFailure);
    assert.equal(api.authenticated, false);
    fireEvent.click(screen.getByRole("link", { name: "Create an account" }));
    const name = await screen.findByLabelText(/Your name/);
    fireEvent.change(name, { target: { value: "New Person" } });
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "unknown@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
    await screen.findByText("Code sent. Check your email inbox.");
    assert.equal(api.requests.filter(request => request.path === "/api/auth/code").at(-1)?.body.intent, "signup");
  });

  for (const preview of [false, true]) {
    for (const path of ["/login", "/signup"]) {
      it(`offers only email on ${path} in ${preview ? "demo" : "normal"} mode`, async () => {
        const api = new AuthApi();
        await mount(path, api, preview);
        const email = await screen.findByLabelText("Email address");
        assert.equal(email.getAttribute("type"), "email");
        assert.equal(screen.queryByRole("button", { name: "Mobile number" }), null);
        assert.equal(screen.queryByRole("group", { name: "Choose mobile number or email" }), null);
        assert.equal(screen.queryByRole("combobox", { name: "Country code" }), null);
        assert.doesNotMatch(document.body.textContent ?? "", /SMS|email or mobile/);
        if (path === "/signup") fireEvent.change(screen.getByLabelText(/Your name/), { target: { value: "New User" } });
        fireEvent.change(email, { target: { value: "user@example.com" } });
        // Keyboard/form submission uses the same email-only path.
        fireEvent.submit(email.closest("form")!);
        await screen.findByLabelText("Verification code");
        if (!preview) {
          const request = api.requests.find(request => request.path === "/api/auth/code")!;
          assert.equal(request.body.intent, path === "/signup" ? "signup" : "login");
          if (path === "/signup") assert.equal(request.body.name, "New User");
        }
        fireEvent.change(screen.getByLabelText("Verification code"), { target: { value: preview ? "123456" : "654321" } });
        fireEvent.click(screen.getByRole("button", { name: "Verify & continue" }));
        // The first sign-in loads the dashboard chunk lazily.
        await screen.findByRole("heading", { name: "Dashboard" }, { timeout: 10_000 });
        assert.equal(api.authenticated, !preview);
        if (preview) assert.equal(api.requests.filter(request => request.path.startsWith("/api/auth/")).length, 0);
      });
    }
  }

  it("advertises email without SMS on the landing page", async () => {
    await mount("/", new AuthApi());
    await screen.findByText("Sign in with a one-time code by email.");
    assert.doesNotMatch(document.body.textContent ?? "", /email or mobile|SMS/);
  });

  it("does not request a mobile code when the email input is modified in developer tools", async () => {
    const api = new AuthApi();
    await mount("/login", api);
    const input = await screen.findByLabelText("Email address") as HTMLInputElement;
    input.type = "tel";
    fireEvent.change(input, { target: { value: "9876543210" } });
    fireEvent.submit(input.closest("form")!);
    await screen.findByText("Enter a valid email address, such as you@example.com.");
    assert.equal(screen.queryByLabelText("Verification code"), null);
    assert.equal(api.requests.filter(request => request.path === "/api/auth/code").length, 0);
  });

  for (const action of ["request", "resend", "verify"]) {
    it(`blocks a stale mobile ${action} handler when the flag is disabled`, async () => {
      let enabled = true;
      mock.method(authFeatures, "mobilePreviewEnabled", () => enabled);
      const api = new AuthApi();
      await mount("/login", api);
      fireEvent.click(screen.getByRole("button", { name: "Mobile number" }));
      fireEvent.change(screen.getByLabelText("Mobile number"), { target: { value: "9876543210" } });
      if (action !== "request") {
        fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
        await screen.findByLabelText("Verification code");
        if (action === "verify") fireEvent.change(screen.getByLabelText("Verification code"), { target: { value: "123456" } });
      }
      enabled = false;
      if (action === "resend") {
        const resend = screen.getByRole("button", { name: /Resend/ }) as HTMLButtonElement;
        // Simulate removing the disabled attribute in developer tools.
        resend.disabled = false;
        fireEvent.click(resend);
      } else {
        const input = screen.getByLabelText(action === "request" ? "Mobile number" : "Verification code");
        fireEvent.submit(input.closest("form")!);
      }
      // React may suppress a click on a disabled resend button even after DOM
      // tampering. The next one-second OTP timer tick also resets stale state.
      await screen.findByLabelText("Email address", {}, { timeout: 3_000 });
      assert.ok(screen.getByText("Mobile sign-in is currently unavailable. Use email."));
      assert.equal(api.authenticated, false);
      assert.equal(api.requests.filter(request => ["/api/auth/code", "/api/auth/verify"].includes(request.path)).length, 0);
    });
  }
});

describe("mobile country selector", { concurrency: false }, () => {
  beforeEach(() => { mock.method(authFeatures, "mobilePreviewEnabled", () => true); });
  for (const path of ["/login", "/signup"]) {
    it(`defaults to India and previews a selected international number on ${path}`, async () => {
      const api = new AuthApi();
      await mount(path, api);
      await screen.findByRole("button", { name: "Mobile number" });
      if (path === "/signup") fireEvent.change(screen.getByLabelText(/Your name/), { target: { value: "Riya" } });
      fireEvent.click(screen.getByRole("button", { name: "Mobile number" }));
      const selector = screen.getByRole("combobox", { name: "Country code" }) as HTMLSelectElement;
      assert.equal(selector.value, "IN");
      assert.ok(within(selector).getByRole("option", { name: "India (+91)" }));
      assert.ok(within(selector).getByRole("option", { name: "Canada (+1)" }));
      assert.ok(within(selector).getByRole("option", { name: "United States (+1)" }));
      fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
      await screen.findByText("Enter your mobile number.");
      fireEvent.change(screen.getByLabelText("Mobile number"), { target: { value: "1234567" } });
      fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
      await screen.findByText("Enter a 10-digit Indian mobile number.");
      fireEvent.change(selector, { target: { value: "CA" } });
      fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
      await screen.findByLabelText("Verification code");
      assert.ok(screen.getByText("+1 1234567"));
      assert.ok(screen.getByText(/Mobile preview only/));
      fireEvent.click(screen.getByRole("button", { name: "Change number" }));
      assert.equal((screen.getByRole("combobox", { name: "Country code" }) as HTMLSelectElement).value, "CA");
      fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
      fireEvent.change(await screen.findByLabelText("Verification code"), { target: { value: "123456" } });
      fireEvent.click(screen.getByRole("button", { name: "Verify & continue" }));
      await screen.findByText(/You are not signed in/);
      assert.equal(api.authenticated, false);
      assert.equal(api.requests.filter(request => ["/api/auth/code", "/api/auth/verify"].includes(request.path)).length, 0);
    });
  }

  it("keeps distinct shared-code selections through login/signup navigation and email switching", async () => {
    const api = new AuthApi();
    await mount("/login", api);
    fireEvent.click(await screen.findByRole("button", { name: "Mobile number" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Country code" }), { target: { value: "CA" } });
    fireEvent.click(screen.getByRole("link", { name: "Create account" }));
    await screen.findByRole("heading", { name: "A little more together." });
    assert.equal((screen.getByRole("combobox", { name: "Country code" }) as HTMLSelectElement).value, "CA");
    fireEvent.change(screen.getByRole("combobox", { name: "Country code" }), { target: { value: "US" } });
    fireEvent.click(screen.getByRole("button", { name: "Email address" }));
    assert.equal(screen.queryByRole("combobox", { name: "Country code" }), null);
    fireEvent.click(screen.getByRole("button", { name: "Mobile number" }));
    assert.equal((screen.getByRole("combobox", { name: "Country code" }) as HTMLSelectElement).value, "US");
    fireEvent.click(screen.getByRole("link", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "Welcome home." });
    assert.equal((screen.getByRole("combobox", { name: "Country code" }) as HTMLSelectElement).value, "US");
  });

  it("reports non-India format errors without truncating an overlong pasted number", async () => {
    await mount("/login", new AuthApi());
    fireEvent.click(await screen.findByRole("button", { name: "Mobile number" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Country code" }), { target: { value: "GB" } });
    for (const [number, message] of [
      ["+447123456789", /digits only/],
      ["07123 456789", /digits only/],
      ["123", /4 to 14 digits/],
      ["123456789012345", /4 to 14 digits/],
    ] as const) {
      fireEvent.change(screen.getByLabelText("Mobile number"), { target: { value: number } });
      fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
      await screen.findByText(message);
      assert.equal(screen.queryByLabelText("Verification code"), null);
      assert.equal(screen.getByLabelText("Mobile number").getAttribute("aria-invalid"), "true");
    }
  });
});

describe("real email authentication", { concurrency: false }, () => {
  it("restores the account name, opens account details and supports keyboard dismissal", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    api.account.name = "Riya Sharma";
    await mount("/dashboard", api);
    const trigger = await screen.findByRole("button", { name: "Account menu for Riya Sharma" });
    assert.ok(trigger.textContent?.includes("RS"));
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const menu = await screen.findByRole("menu");
    assert.ok(within(menu).getByText("user@example.com"));
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => assert.ok(screen.queryByRole("menu") === null));
    await waitFor(() => assert.ok(document.activeElement === trigger));
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Account details" }));
    const dialog = await screen.findByRole("dialog", { name: "Account details" });
    assert.ok(within(dialog).getByText("Riya Sharma"));
    assert.ok(within(dialog).getByText("user@example.com"));
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => assert.ok(screen.queryByRole("dialog") === null));
    await waitFor(() => assert.ok(document.activeElement === trigger));
  });

  it("uses the email as a name fallback and removes account controls on session expiry", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    api.account.name = null;
    const app = await mount("/inventory", api);
    await screen.findByRole("button", { name: "Account menu for user" });
    api.authenticated = false;
    await act(async () => { await app.client.refetchQueries(); });
    await screen.findByRole("heading", { name: "Welcome home." });
    assert.ok(screen.queryByRole("button", { name: /Account menu for/ }) === null);
    assert.ok(screen.queryByText("user@example.com") === null);
  });

  it("retains the confirmed scope and cache after rejected logout", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    api.csrf = "signed-in-token";
    const failure = new TypeError("Logout connection failed");
    let failLogout = true;
    globalThis.fetch = async (input, init) => {
      if (String(input).endsWith("/api/auth/logout") && failLogout) throw failure;
      return api.fetch(input, init);
    };
    let access!: ReturnType<typeof useSessionAccess>;
    function ProtectedContent() {
      access = useSessionAccess();
      return <p>Protected content for {access.account?.email}</p>;
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    clients.add(client);
    const location = memoryLocation({ path: "/dashboard" });
    await act(async () => {
      render(<QueryClientProvider client={client}><Router hook={location.hook}><LoginGate preview={false}><ProtectedContent /></LoginGate></Router></QueryClientProvider>);
    });
    assert.ok(screen.getByText("Protected content for user@example.com"));
    const account = access.account;
    const oldScope = access.isCurrentScope;
    assert.equal(oldScope(), true);
    const cached = { stock: "Private stock" };
    client.setQueryData(["private-pantry"], cached);
    const cacheEvents: string[] = [];
    const unsubscribe = client.getQueryCache().subscribe(event => { cacheEvents.push(event.type); });
    await act(async () => {
      const pending = access.logout();
      assert.equal(oldScope(), true);
      await assert.rejects(pending, error => error === failure);
    });
    assert.deepEqual(cacheEvents, []);
    unsubscribe();
    assert.equal(api.authenticated, true);
    assert.equal(access.account, account);
    assert.ok(screen.getByText("Protected content for user@example.com"));
    assert.equal(client.getQueryData(["private-pantry"]), cached);
    assert.equal(access.isCurrentScope(), true);
    assert.equal(oldScope(), true);
    // Successful retry also proves the failed attempt preserved the CSRF token.
    failLogout = false;
    const recoveredScope = access.isCurrentScope;
    await act(async () => { await access.logout(); });
    assert.equal(api.requests.find(request => request.path === "/api/auth/logout")?.csrf, "signed-in-token");
    assert.equal(api.authenticated, false);
    assert.equal(recoveredScope(), false);
    assert.equal(client.getQueryData(["private-pantry"]), undefined);
    assert.equal(screen.queryByText("Protected content for user@example.com"), null);
  });

  for (const transition of ["sign-in", "account switch", "unauthorized", "unmount"]) {
    it(`keeps previous-account operations invalid after ${transition} and logout rejection`, async () => {
      const api = new AuthApi();
      api.authenticated = true;
      const failure = new TypeError("First logout failed");
      const rejectLogouts: ((error: Error) => void)[] = [];
      globalThis.fetch = async (input, init) => {
        if (String(input).endsWith("/api/auth/logout")) return new Promise<Response>((_resolve, reject) => { rejectLogouts.push(reject); });
        return api.fetch(input, init);
      };
      let access!: ReturnType<typeof useSessionAccess>;
      function ProtectedContent() {
        access = useSessionAccess();
        return <p>Protected content for {access.account?.email}</p>;
      }
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
      clients.add(client);
      const location = memoryLocation({ path: "/dashboard" });
      let view!: ReturnType<typeof render>;
      await act(async () => {
        view = render(<QueryClientProvider client={client}><Router hook={location.hook}><LoginGate preview={false}><ProtectedContent /></LoginGate></Router></QueryClientProvider>);
      });
      const previousScope = access.isCurrentScope;
      let firstResult!: Promise<void>;
      await act(async () => {
        firstResult = assert.rejects(access.logout(), error => error === failure);
      });
      assert.equal(previousScope(), true);
      await act(async () => {
        if (transition === "sign-in" || transition === "account switch") {
          access.signedIn({ authenticated: true, account: { ...api.account, id: transition === "account switch" ? 2 : 1 }, csrfToken: "new-session-token" });
        } else if (transition === "unauthorized") {
          api.authenticated = false;
          await assert.rejects(getInventoryStats());
        } else if (transition === "unmount") {
          view.unmount();
        }
      });
      const interveningScope = access.isCurrentScope;
      const wasCurrent = interveningScope();
      const cached = { owner: transition };
      client.setQueryData(["transition-cache"], cached);
      client.setQueryData(getGetInventoryStatsQueryKey(), cached);
      const cacheEvents: string[] = [];
      const unsubscribe = client.getQueryCache().subscribe(event => { cacheEvents.push(event.type); });
      await act(async () => { rejectLogouts[0]!(failure); await firstResult; });
      assert.equal(previousScope(), false);
      assert.equal(interveningScope(), wasCurrent);
      assert.equal(client.getQueryData(["transition-cache"]), cached);
      assert.deepEqual(cacheEvents, []);
      unsubscribe();
      if (transition === "account switch") assert.equal(access.account?.id, 2);
    });
  }

  it("keeps the session after a failed logout and prevents duplicate pending logout", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    api.logoutFailure = true;
    await mount("/dashboard", api);
    fireEvent.keyDown(screen.getByRole("button", { name: /Account menu for/ }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Log out" }));
    await screen.findByRole("alert");
    assert.equal(api.authenticated, true);
    assert.ok(screen.getByRole("button", { name: "Account menu for User" }));
    api.logoutFailure = false;
    let release!: () => void;
    api.logoutGate = new Promise(resolve => { release = resolve; });
    try {
      fireEvent.keyDown(screen.getByRole("button", { name: /Account menu for/ }), { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Log out" }));
      const trigger = screen.getByRole("button", { name: /Account menu for/ }) as HTMLButtonElement;
      assert.ok(trigger.disabled);
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      assert.equal(api.requests.filter(request => request.path === "/api/auth/logout").length, 2);
      release();
      await screen.findByRole("heading", { name: "Welcome home." });
      assert.equal(api.authenticated, false);
      assert.ok(screen.queryByRole("button", { name: /Account menu for/ }) === null);
    } finally { release(); }
  });

  it("recovers a session when verification succeeds but its response is lost", async () => {
    const api = new AuthApi(); api.loseVerifyResponse = true;
    await mount("/login", api);
    await screen.findByRole("heading", { name: "Welcome home." });
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "user@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
    fireEvent.change(await screen.findByLabelText("Verification code"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify & continue" }));
    await screen.findByRole("heading", { name: "Dashboard" });
    assert.ok(screen.getByRole("button", { name: "Account menu for User" }));
    assert.equal(api.requests.filter(request => request.path === "/api/auth/verify").length, 1);
    assert.equal(api.requests.filter(request => request.path === "/api/auth/session").length, 2);
  });
  it("prevents duplicate submissions and shows server rate limits before a successful retry", async () => {
    const api = new AuthApi();
    let release!: () => void;
    api.codeGate = new Promise<void>(resolve => { release = resolve; });
    api.codeFailure = 429;
    await mount("/login", api);
    try {
      await screen.findByRole("heading", { name: "Welcome home." });
      fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "user@example.com" } });
      assert.equal((screen.getByLabelText("Email address") as HTMLInputElement).value, "user@example.com");
      fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
      const pendingButton = await screen.findByRole("button", { name: "Sending code…" });
      fireEvent.submit(pendingButton.closest("form")!);
      await waitFor(() => assert.equal(api.requests.filter(request => request.path === "/api/auth/code").length, 1));
      assert.ok((pendingButton as HTMLButtonElement).disabled);
      release();
      await screen.findByText("Too many requests. Please wait before trying again.");
      api.codeGate = null; api.codeFailure = 0;
      fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
      await screen.findByLabelText("Verification code");
      assert.equal(api.requests.filter(request => request.path === "/api/auth/code").length, 2);
    } finally { release(); }
  });
  it("requires an emailed code, rejects the demo code, restores a session and logs out", async () => {
    const api = new AuthApi();
    const first = await mount("/inventory", api);
    try {
      await screen.findByRole("heading", { name: "Welcome home." });
      assert.equal(api.requests[0]?.path, "/api/auth/session");
      fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "user@example.com" } });
      fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
      await screen.findByLabelText("Verification code");
      assert.equal(api.requests.find(request => request.path === "/api/auth/code")?.csrf, "anonymous-token");
      assert.equal(screen.queryByText(/Use demo code/), null);
      fireEvent.change(screen.getByLabelText("Verification code"), { target: { value: "123456" } });
      fireEvent.click(screen.getByRole("button", { name: "Verify & continue" }));
      await screen.findByText("Invalid code");
      assert.equal(api.authenticated, false);
      fireEvent.change(screen.getByLabelText("Verification code"), { target: { value: "654321" } });
      fireEvent.click(screen.getByRole("button", { name: "Verify & continue" }));
      await screen.findByRole("heading", { name: "Dashboard" });
      assert.equal(api.requests.filter(request => request.path === "/api/auth/verify").length, 2);
    } finally { first.unmount(); }
    const refreshed = await mount("/inventory", api);
    await screen.findByRole("heading", { name: "Inventory" });
    fireEvent.keyDown(screen.getByRole("button", { name: /Account menu for/ }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Log out" }));
    await screen.findByRole("heading", { name: "Welcome home." });
    assert.equal(api.requests.find(request => request.path === "/api/auth/logout")?.csrf, "signed-in-token");
    assert.equal(api.authenticated, false);
    await waitFor(() => assert.equal(refreshed.client.getQueryCache().getAll().length, 0));
  });

  it("keeps mobile verification an unauthenticated preview", async () => {
    mock.method(authFeatures, "mobilePreviewEnabled", () => true);
    const api = new AuthApi(); await mount("/login", api);
    await screen.findByRole("heading", { name: "Welcome home." });
    fireEvent.click(screen.getByRole("button", { name: "Mobile number" }));
    fireEvent.change(screen.getByLabelText("Mobile number"), { target: { value: "9876543210" } });
    fireEvent.click(screen.getByRole("button", { name: "Get verification code" }));
    fireEvent.change(await screen.findByLabelText("Verification code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify & continue" }));
    await screen.findByText(/You are not signed in/);
    assert.equal(api.authenticated, false);
    assert.equal(api.requests.filter(request => request.path === "/api/auth/verify").length, 0);
    assert.equal(screen.queryByRole("heading", { name: "Dashboard" }), null);
  });
});

describe("reminder preferences settings", { concurrency: false }, () => {
  it("shows a loading state before preferences arrive", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    let release!: () => void;
    api.reminderPreferencesLoadGate = new Promise<void>(resolve => { release = resolve; });
    await mount("/account", api);
    await screen.findByRole("heading", { name: "Reminder preferences" });
    assert.ok(screen.queryByText("Loading reminder preferences…"));
    release();
    await waitFor(() => assert.equal(screen.queryByText("Loading reminder preferences…"), null));
  });

  it("renders non-default server values and does not implicitly opt in to email", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    // Use non-default values so the test cannot pass by displaying hardcoded defaults.
    api.reminderPreferences = {
      version: 1,
      emailEnabled: false,         // must remain false
      lowStockEnabled: false,      // non-default (default is true)
      expiryEnabled: true,
      cadence: "WEEKLY",           // non-default (default is EVERY_3_DAYS)
      deliveryTime: "18:30",       // non-default (default is 09:00)
      timezone: "Asia/Tokyo",      // non-default (default is UTC)
      expiryLeadTimeDays: 7,       // non-default (default is 1)
    };
    await mount("/account", api);
    await screen.findByRole("heading", { name: "Reminder preferences" });
    // Email must not be implicitly enabled
    await waitFor(() =>
      assert.equal(
        (screen.getByRole("switch", { name: "Email reminders" }) as HTMLButtonElement).getAttribute("aria-checked"),
        "false",
      ),
    );
    assert.equal(
      (screen.getByRole("switch", { name: "Low-stock reminders" }) as HTMLButtonElement).getAttribute("aria-checked"),
      "false",
    );
    assert.equal(
      (screen.getByRole("combobox", { name: "Cadence" }) as HTMLSelectElement).value,
      "WEEKLY",
    );
    assert.equal(
      (screen.getByRole("combobox", { name: "Expiry lead time" }) as HTMLSelectElement).value,
      "7",
    );
    assert.equal(
      (screen.getByLabelText("Preferred local delivery time") as HTMLInputElement).value,
      "18:30",
    );
    assert.equal(
      (screen.getByRole("combobox", { name: "IANA timezone" }) as HTMLSelectElement).value,
      "Asia/Tokyo",
    );
  });

  it("saves email opt-out, cadence, timezone, expiry lead time and delivery time", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    api.reminderPreferences = {
      version: 1,
      emailEnabled: true,
      lowStockEnabled: true,
      expiryEnabled: true,
      cadence: "EVERY_3_DAYS",
      deliveryTime: "09:00",
      timezone: "UTC",
      expiryLeadTimeDays: 1,
    };
    await mount("/account", api);
    await screen.findByRole("heading", { name: "Reminder preferences" });
    // Wait for form to load
    await waitFor(() =>
      assert.equal(
        (screen.getByRole("switch", { name: "Email reminders" }) as HTMLButtonElement).getAttribute("aria-checked"),
        "true",
      ),
    );

    // Opt out of email
    fireEvent.click(screen.getByRole("switch", { name: "Email reminders" }));
    // Change cadence
    fireEvent.change(screen.getByRole("combobox", { name: "Cadence" }), { target: { value: "WEEKLY" } });
    // Change expiry lead time
    fireEvent.change(screen.getByRole("combobox", { name: "Expiry lead time" }), { target: { value: "14" } });
    // Change delivery time
    fireEvent.change(screen.getByLabelText("Preferred local delivery time"), { target: { value: "20:00" } });
    // Change timezone
    fireEvent.change(screen.getByRole("combobox", { name: "IANA timezone" }), { target: { value: "Europe/London" } });

    fireEvent.click(screen.getByRole("button", { name: "Save reminder preferences" }));
    await screen.findByText("Reminder preferences saved");

    // Verify PATCH body contained the changed fields
    const patchRequest = api.requests.find(r => r.path === "/api/reminder-preferences" && r.method === "PATCH");
    assert.ok(patchRequest, "PATCH request should have been sent");
    assert.equal(patchRequest!.body.emailEnabled, false);
    assert.equal(patchRequest!.body.cadence, "WEEKLY");
    assert.equal(patchRequest!.body.expiryLeadTimeDays, 14);
    assert.equal(patchRequest!.body.deliveryTime, "20:00");
    assert.equal(patchRequest!.body.timezone, "Europe/London");
    // Server state updated
    assert.equal(api.reminderPreferences.emailEnabled, false);
    assert.equal(api.reminderPreferences.cadence, "WEEKLY");
  });

  it("blocks save when email is enabled but both categories are disabled", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    api.reminderPreferences = {
      version: 1,
      emailEnabled: false,
      lowStockEnabled: true,
      expiryEnabled: false,
      cadence: "EVERY_3_DAYS",
      deliveryTime: "09:00",
      timezone: "UTC",
      expiryLeadTimeDays: 1,
    };
    await mount("/account", api);
    await screen.findByRole("heading", { name: "Reminder preferences" });
    await waitFor(() =>
      assert.equal(
        (screen.getByRole("switch", { name: "Low-stock reminders" }) as HTMLButtonElement).getAttribute("aria-checked"),
        "true",
      ),
    );
    // Enable email, then disable low-stock (the only enabled category)
    fireEvent.click(screen.getByRole("switch", { name: "Email reminders" }));
    fireEvent.click(screen.getByRole("switch", { name: "Low-stock reminders" }));
    await screen.findByRole("alert");
    assert.ok(screen.getByText(/at least one reminder category/));
    assert.ok((screen.getByRole("button", { name: "Save reminder preferences" }) as HTMLButtonElement).disabled);
    assert.equal(api.requests.filter(r => r.path === "/api/reminder-preferences" && r.method === "PATCH").length, 0);
  });

  it("blocks save when delivery time is empty and preserves draft", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    await mount("/account", api);
    await screen.findByRole("heading", { name: "Reminder preferences" });
    // Wait for form to be ready
    await waitFor(() => assert.ok(!screen.queryByText("Loading reminder preferences…")));
    await waitFor(() => assert.ok(screen.queryByLabelText("Preferred local delivery time")));
    // Change cadence to make the form dirty (enables Save button)
    fireEvent.change(screen.getByRole("combobox", { name: "Cadence" }), { target: { value: "WEEKLY" } });
    // Clear delivery time
    fireEvent.change(screen.getByLabelText("Preferred local delivery time"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder preferences" }));
    // Field-level error should appear
    await screen.findByText(/valid delivery time/i);
    // aria-invalid set on the field
    assert.equal(screen.getByLabelText("Preferred local delivery time").getAttribute("aria-invalid"), "true");
    // Draft cadence change is preserved
    assert.equal((screen.getByRole("combobox", { name: "Cadence" }) as HTMLSelectElement).value, "WEEKLY");
    // No PATCH sent
    assert.equal(api.requests.filter(r => r.path === "/api/reminder-preferences" && r.method === "PATCH").length, 0);
  });

  it("clears delivery time error when the field is corrected", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    await mount("/account", api);
    await screen.findByRole("heading", { name: "Reminder preferences" });
    await waitFor(() => assert.ok(!screen.queryByText("Loading reminder preferences…")));
    await waitFor(() => assert.ok(screen.queryByLabelText("Preferred local delivery time")));
    fireEvent.change(screen.getByRole("combobox", { name: "Cadence" }), { target: { value: "WEEKLY" } });
    fireEvent.change(screen.getByLabelText("Preferred local delivery time"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder preferences" }));
    // Error appears
    await screen.findByText(/valid delivery time/i);
    // Fix the value
    fireEvent.change(screen.getByLabelText("Preferred local delivery time"), { target: { value: "14:00" } });
    await waitFor(() => assert.equal(screen.queryByText(/valid delivery time/i), null));
    assert.equal(screen.getByLabelText("Preferred local delivery time").getAttribute("aria-invalid"), null);
  });

  it("disables preference controls while PATCH is in flight and re-enables them after", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    let release!: () => void;
    api.reminderPreferencesLoadGate = new Promise<void>(resolve => { release = resolve; });
    await mount("/account", api);
    await screen.findByRole("heading", { name: "Reminder preferences" });
    // Loading indicator is shown while gate is held
    assert.ok(screen.queryByText("Loading reminder preferences…"));
    // Release so form renders
    release();
    await waitFor(() => assert.ok(screen.queryByLabelText("Preferred local delivery time")));

    // Now set up the PATCH gate
    let releasePatch!: () => void;
    const patchDone = new Promise<void>(resolve => { releasePatch = resolve; });
    api.reminderPreferencesSaveResponse = async (json) => {
      await patchDone;
      api.reminderPreferences = { ...api.reminderPreferences, cadence: "WEEKLY" as const };
      return json(api.reminderPreferences);
    };

    fireEvent.change(screen.getByRole("combobox", { name: "Cadence" }), { target: { value: "WEEKLY" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder preferences" }));

    // While pending: button shows saving indicator and is disabled
    await screen.findByRole("button", { name: "Saving…" });
    assert.ok((screen.getByRole("button", { name: "Saving…" }) as HTMLButtonElement).disabled);
    // Email switch is disabled during save
    assert.ok((screen.getByRole("switch", { name: "Email reminders" }) as HTMLButtonElement).disabled);
    // Duplicate submit has no effect
    fireEvent.click(screen.getByRole("button", { name: "Saving…" }));
    assert.equal(api.requests.filter(r => r.path === "/api/reminder-preferences" && r.method === "PATCH").length, 1);

    releasePatch();
    // After completion: Save button re-appears and controls are re-enabled
    await screen.findByText("Reminder preferences saved");
    assert.ok(!(screen.getByRole("switch", { name: "Email reminders" }) as HTMLButtonElement).disabled);
  });

  it("preserves draft after failed PATCH and shows retry guidance", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    api.reminderPreferencesSaveFailure = true;
    await mount("/account", api);
    await screen.findByRole("heading", { name: "Reminder preferences" });
    fireEvent.change(await screen.findByRole("combobox", { name: "Cadence" }), { target: { value: "WEEKLY" } });
    fireEvent.change(screen.getByLabelText("Preferred local delivery time"), { target: { value: "21:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder preferences" }));
    await screen.findByText(/couldn't save your reminder preferences/i);
    // Draft is preserved
    assert.equal((screen.getByRole("combobox", { name: "Cadence" }) as HTMLSelectElement).value, "WEEKLY");
    assert.equal((screen.getByLabelText("Preferred local delivery time") as HTMLInputElement).value, "21:00");
    // Retry succeeds
    api.reminderPreferencesSaveFailure = false;
    fireEvent.click(screen.getByRole("button", { name: "Save reminder preferences" }));
    await screen.findByText("Reminder preferences saved");
    assert.equal(api.reminderPreferences.cadence, "WEEKLY");
    assert.equal(api.reminderPreferences.deliveryTime, "21:00");
  });

  it("distinguishes a 400 validation error from a generic server failure", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    api.reminderPreferencesSaveResponse = (json) =>
      json({ error: "deliveryTime format is invalid" }, 400);
    await mount("/account", api);
    await screen.findByRole("heading", { name: "Reminder preferences" });
    await waitFor(() => assert.ok(!screen.queryByText("Loading reminder preferences…")));
    await waitFor(() => assert.ok(screen.queryByLabelText("Preferred local delivery time")));
    fireEvent.change(screen.getByRole("combobox", { name: "Cadence" }), { target: { value: "WEEKLY" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder preferences" }));
    // Server delivery-time error should be associated with the field
    await screen.findByText("deliveryTime format is invalid");
    // Should appear as a field-level error (aria-invalid on the time input)
    assert.equal(screen.getByLabelText("Preferred local delivery time").getAttribute("aria-invalid"), "true");
  });

  it("shows a load error with a working retry button", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    api.reminderPreferencesFailure = true;
    await mount("/account", api);
    await screen.findByText("We couldn't load your reminder preferences.");
    const retryButton = screen.getByRole("button", { name: "Try loading again" });
    assert.ok(retryButton);
    // Fix the failure and actually click retry
    api.reminderPreferencesFailure = false;
    fireEvent.click(retryButton);
    // Preferences should now load successfully
    await waitFor(() =>
      assert.equal(
        (screen.getByRole("switch", { name: "Email reminders" }) as HTMLButtonElement).getAttribute("aria-checked"),
        "false",
      ),
    );
    assert.equal(screen.queryByText("We couldn't load your reminder preferences."), null);
  });

  it("matches the GET/PATCH contract from the generated API client", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    api.reminderPreferences = {
      version: 1,
      emailEnabled: false,
      lowStockEnabled: true,
      expiryEnabled: true,
      cadence: "EVERY_3_DAYS",
      deliveryTime: "09:00",
      timezone: "UTC",
      expiryLeadTimeDays: 1,
    };
    await mount("/account", api);
    await screen.findByRole("heading", { name: "Reminder preferences" });
    // GET was issued to the correct path
    const getRequest = api.requests.find(r => r.path === "/api/reminder-preferences" && r.method === "GET");
    assert.ok(getRequest, "GET /api/reminder-preferences should have been issued");
    // Make a change and save
    fireEvent.change(await screen.findByRole("combobox", { name: "Cadence" }), { target: { value: "WEEKLY" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder preferences" }));
    await screen.findByText("Reminder preferences saved");
    const patchRequest = api.requests.find(r => r.path === "/api/reminder-preferences" && r.method === "PATCH");
    assert.ok(patchRequest, "PATCH /api/reminder-preferences should have been issued");
    // Only changed fields are sent
    assert.equal(patchRequest!.body.cadence, "WEEKLY");
    assert.equal(patchRequest!.body.emailEnabled, undefined);
    assert.equal(patchRequest!.body.timezone, undefined);
    // Response is reflected in the UI
    assert.equal(
      (screen.getByRole("combobox", { name: "Cadence" }) as HTMLSelectElement).value,
      "WEEKLY",
    );
  });

  it("email preference changes do not affect in-app alert behavior", async () => {
    const api = new AuthApi();
    api.authenticated = true;
    await mount("/account", api);
    await screen.findByRole("heading", { name: "Reminder preferences" });
    await waitFor(() => assert.ok(!screen.queryByText("Loading reminder preferences…")));
    // Enable email reminders
    fireEvent.click(screen.getByRole("switch", { name: "Email reminders" }));
    fireEvent.click(screen.getByRole("button", { name: "Save reminder preferences" }));
    await screen.findByText("Reminder preferences saved");
    // The notification bell (in-app alerts) must still be present and unchanged
    assert.ok(screen.queryByTestId("notification-bell"), "Notification bell must remain visible after email preference change");
    // The page copy confirms in-app alerts are independent
    assert.ok(
      Array.from(document.querySelectorAll("p")).some(p =>
        p.textContent?.includes("Existing in-app alerts are not controlled here"),
      ),
      "Component must state in-app alerts are independent",
    );
  });
});
