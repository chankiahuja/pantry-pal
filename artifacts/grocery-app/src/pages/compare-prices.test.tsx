import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import React from "react";
import { JSDOM } from "jsdom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { MockPantryApi } from "../mocks/pantry-api";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
});
for (const key of [
  "window",
  "document",
  "navigator",
  "location",
  "history",
  "localStorage",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLButtonElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "CustomEvent",
  "KeyboardEvent",
  "NodeFilter",
  "MutationObserver",
  "getComputedStyle",
] as const) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? dom.window : dom.window[key],
  });
}
Object.defineProperty(globalThis, "React", {
  configurable: true,
  value: React,
});
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  writable: true,
  value: true,
});
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

const { cleanup, fireEvent, render, screen, waitFor, within } =
  await import("@testing-library/react");
const { default: ComparePrices } = await import("./compare-prices");
const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  localStorage.clear();
  globalThis.fetch = originalFetch;
});

function renderCompare(
  path: string,
  api = new MockPantryApi(),
  fetchImpl: typeof fetch = api.fetch,
) {
  globalThis.fetch = fetchImpl;
  const location = memoryLocation({ path, record: true });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <Router hook={location.hook}>
        <ComparePrices />
      </Router>
    </QueryClientProvider>,
  );
  return { api, location, queryClient };
}

describe("Compare Prices demo", () => {
  it("loads and displays the saved location in live mode without a list", async () => {
    const api = new MockPantryApi();
    api.state.priceLocation = { countryCode: "IN", postalCode: "134109" };
    let locationRequests = 0;
    const fetchImpl: typeof fetch = (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      );
      if (url.pathname === "/api/price-location") locationRequests++;
      return api.fetch(input, init);
    };
    const { queryClient } = renderCompare(
      "/compare-prices?mode=live",
      api,
      fetchImpl,
    );
    assert.ok(await screen.findByText("PIN code: 134109"));
    assert.equal(locationRequests, 1);
    assert.equal(screen.queryByText("Choose a PIN code"), null);
    assert.equal(screen.queryByText("₹762"), null);
    fireEvent.click(screen.getByRole("button", { name: "Change PIN code" }));
    assert.equal(
      (screen.getByLabelText("PIN code") as HTMLInputElement).value,
      "134109",
    );
    queryClient.clear();
  });

  it("prompts without a list, validates an Indian PIN, and explicitly saves it as default", async () => {
    const api = new MockPantryApi();
    let savedLocation: unknown;
    const fetchImpl: typeof fetch = (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      );
      if (url.pathname === "/api/price-location" && init?.method === "PATCH") {
        savedLocation = JSON.parse(String(init.body));
      }
      return api.fetch(input, init);
    };
    const { queryClient } = renderCompare(
      "/compare-prices?mode=live",
      api,
      fetchImpl,
    );
    assert.ok(await screen.findByText("Choose a PIN code"));
    assert.equal(screen.queryByText("Gurugram · demo location"), null);
    const pinInput = screen.getByLabelText("PIN code");
    fireEvent.change(pinInput, {
      target: { value: "012345" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Compare at this PIN code only" }),
    );
    assert.ok(
      screen
        .getByRole("alert")
        .textContent?.includes("valid 6-digit Indian PIN code"),
    );
    fireEvent.change(pinInput, {
      target: { value: "134109" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save as my default PIN code" }),
    );
    await waitFor(() => {
      assert.equal(screen.queryByText("Choose a PIN code"), null);
      assert.ok(screen.getByText("PIN code: 134109"));
    });
    assert.deepEqual(savedLocation, {
      countryCode: "IN",
      postalCode: "134109",
    });
    queryClient.clear();
  });

  it("uses a temporary PIN without saving it and preserves it when editing is cancelled", async () => {
    const api = new MockPantryApi();
    api.state.priceLocation = { countryCode: "IN", postalCode: "134109" };
    let patchRequests = 0;
    const fetchImpl: typeof fetch = (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      );
      if (url.pathname === "/api/price-location" && init?.method === "PATCH") {
        patchRequests++;
      }
      return api.fetch(input, init);
    };
    const { queryClient } = renderCompare(
      "/compare-prices?mode=live&listId=20",
      api,
      fetchImpl,
    );
    assert.ok(await screen.findByText("PIN code: 134109"));
    fireEvent.click(screen.getByRole("button", { name: "Change PIN code" }));
    fireEvent.change(screen.getByLabelText("PIN code"), {
      target: { value: "110001" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Compare at this PIN code only" }),
    );
    assert.ok(await screen.findByText("PIN code: 110001 (temporary)"));
    assert.equal(screen.queryByText("₹762"), null);
    assert.deepEqual(api.state.priceLocation, {
      countryCode: "IN",
      postalCode: "134109",
    });
    assert.equal(patchRequests, 0);

    fireEvent.click(screen.getByRole("button", { name: "Change PIN code" }));
    fireEvent.change(screen.getByLabelText("PIN code"), {
      target: { value: "560001" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      assert.ok(screen.getByText("PIN code: 110001 (temporary)"));
      assert.equal(screen.queryByText("Change comparison PIN code"), null);
    });
    assert.deepEqual(api.state.priceLocation, {
      countryCode: "IN",
      postalCode: "134109",
    });
    assert.equal(patchRequests, 0);
    queryClient.clear();
  });

  it("updates the saved default only through the explicit action", async () => {
    const api = new MockPantryApi();
    api.state.priceLocation = { countryCode: "IN", postalCode: "134109" };
    let savedLocation: unknown;
    const fetchImpl: typeof fetch = (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      );
      if (url.pathname === "/api/price-location" && init?.method === "PATCH") {
        savedLocation = JSON.parse(String(init.body));
      }
      return api.fetch(input, init);
    };
    const { queryClient } = renderCompare(
      "/compare-prices?mode=live",
      api,
      fetchImpl,
    );
    assert.ok(await screen.findByText("PIN code: 134109"));
    fireEvent.click(screen.getByRole("button", { name: "Change PIN code" }));
    fireEvent.change(screen.getByLabelText("PIN code"), {
      target: { value: "110001" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Update my default PIN code" }),
    );
    await waitFor(() => {
      assert.ok(screen.getByText("PIN code: 110001"));
      assert.equal(screen.queryByText("PIN code: 110001 (temporary)"), null);
    });
    assert.deepEqual(savedLocation, {
      countryCode: "IN",
      postalCode: "110001",
    });
    assert.deepEqual(api.state.priceLocation, {
      countryCode: "IN",
      postalCode: "110001",
    });
    queryClient.clear();
  });

  it("starts a new comparison flow at the saved default after a temporary selection", async () => {
    const api = new MockPantryApi();
    api.state.priceLocation = { countryCode: "IN", postalCode: "134109" };
    const first = renderCompare("/compare-prices?mode=live", api);
    assert.ok(await screen.findByText("PIN code: 134109"));
    fireEvent.click(screen.getByRole("button", { name: "Change PIN code" }));
    fireEvent.change(screen.getByLabelText("PIN code"), {
      target: { value: "110001" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Compare at this PIN code only" }),
    );
    assert.ok(await screen.findByText("PIN code: 110001 (temporary)"));
    first.queryClient.clear();

    cleanup();
    const next = renderCompare("/compare-prices?mode=live", api);
    assert.ok(await screen.findByText("PIN code: 134109"));
    assert.equal(screen.queryByText("PIN code: 110001 (temporary)"), null);
    next.queryClient.clear();
  });

  it("cancels first-use location entry back to the sample comparison", async () => {
    const { location, queryClient } = renderCompare(
      "/compare-prices?mode=live",
    );
    assert.ok(await screen.findByText("Choose a PIN code"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      assert.equal(screen.queryByText("Choose a PIN code"), null);
      assert.ok(screen.getByText("Illustrative prices only."));
    });
    assert.equal(location.history?.at(-1), "/compare-prices");
    queryClient.clear();
  });

  it("cancels first-use setup with a list back to that list's sample comparison", async () => {
    const { location, queryClient } = renderCompare(
      "/compare-prices?mode=live&listId=20",
    );
    assert.ok(await screen.findByText("Choose a PIN code"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      assert.equal(screen.queryByText("Choose a PIN code"), null);
      assert.ok(screen.getByText("Illustrative prices only."));
      assert.ok(
        screen.getByRole("region", { name: "Items in Weekend groceries" }),
      );
    });
    assert.equal(location.history?.at(-1), "/compare-prices?listId=20");
    queryClient.clear();
  });

  it("cancels an edit without changing the saved PIN", async () => {
    const api = new MockPantryApi();
    api.state.priceLocation = { countryCode: "IN", postalCode: "134109" };
    const { queryClient } = renderCompare("/compare-prices?mode=live", api);
    assert.ok(await screen.findByText("PIN code: 134109"));
    fireEvent.click(screen.getByRole("button", { name: "Change PIN code" }));
    fireEvent.change(screen.getByLabelText("PIN code"), {
      target: { value: "110001" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      assert.equal(screen.queryByText("Change comparison PIN code"), null);
      assert.ok(screen.getByText("PIN code: 134109"));
    });
    assert.deepEqual(api.state.priceLocation, {
      countryCode: "IN",
      postalCode: "134109",
    });
    queryClient.clear();
  });

  it("offers retry and a cancel path when the location request fails", async () => {
    const api = new MockPantryApi();
    let locationRequests = 0;
    const fetchImpl: typeof fetch = (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      );
      if (url.pathname === "/api/price-location" && ++locationRequests === 1) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: "Unavailable" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return api.fetch(input, init);
    };
    const { location, queryClient } = renderCompare(
      "/compare-prices?mode=live",
      api,
      fetchImpl,
    );
    assert.ok(await screen.findByText("Could not load your location"));
    assert.ok(screen.getByRole("button", { name: "Try again" }));
    assert.ok(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    assert.ok(await screen.findByText("Choose a PIN code"));
    assert.equal(locationRequests, 2);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      assert.ok(screen.getByText("Illustrative prices only.")),
    );
    assert.equal(location.history?.at(-1), "/compare-prices");
    queryClient.clear();
  });

  it("can cancel directly from a location loading error", async () => {
    const api = new MockPantryApi();
    const fetchImpl: typeof fetch = (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      );
      if (url.pathname === "/api/price-location") {
        return Promise.resolve(
          new Response(JSON.stringify({ error: "Unavailable" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return api.fetch(input, init);
    };
    const { queryClient } = renderCompare(
      "/compare-prices?mode=live",
      api,
      fetchImpl,
    );
    assert.ok(await screen.findByText("Could not load your location"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      assert.equal(screen.queryByText("Could not load your location"), null);
      assert.ok(screen.getByText("Illustrative prices only."));
    });
    queryClient.clear();
  });

  it("shows fixed sample quotes and a route back to Shopping Lists without a list", () => {
    let locationRequests = 0;
    const api = new MockPantryApi();
    const fetchImpl: typeof fetch = (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      );
      if (url.pathname === "/api/price-location") locationRequests++;
      return api.fetch(input, init);
    };
    const { queryClient } = renderCompare("/compare-prices", api, fetchImpl);
    assert.ok(
      screen
        .getAllByRole("link", { name: "Back to Shopping Lists" })
        .every((link) => link.getAttribute("href") === "/shopping-lists"),
    );
    assert.equal(
      screen.getByTestId("nav-compare-prices").getAttribute("href"),
      "/compare-prices",
    );
    assert.ok(screen.getByText("Illustrative prices only."));
    assert.ok(screen.getByText("Local Store"));
    assert.equal(screen.queryByText("BigBasket"), null);
    assert.ok(screen.getByText("₹762"));
    assert.ok(screen.getByText("Lowest sample subtotal"));
    assert.equal(locationRequests, 0);
    assert.equal(
      within(
        screen.getByRole("region", { name: "Matched sample items" }),
      ).getAllByRole("listitem").length,
      3,
    );
    queryClient.clear();
  });

  it("shows the selected list from listId and returns to that list without changing sample quotes", async () => {
    const { queryClient } = renderCompare("/compare-prices?listId=20");
    const selected = await screen.findByRole("region", {
      name: "Items in Weekend groceries",
    });
    assert.equal(within(selected).getAllByRole("listitem").length, 2);
    assert.ok(within(selected).getByText("Milk"));
    assert.ok(within(selected).getByText("Rice"));
    assert.ok(
      screen
        .getAllByRole("link", { name: "Back to Weekend groceries" })
        .every((link) => link.getAttribute("href") === "/shopping-lists/20"),
    );
    assert.ok(screen.getByText("₹762"));
    assert.equal(
      within(
        screen.getByRole("region", { name: "Matched sample items" }),
      ).getAllByRole("listitem").length,
      3,
    );
    queryClient.clear();
  });

  it("keeps the sample view available and offers retry when list context cannot load", async () => {
    const api = new MockPantryApi();
    let requests = 0;
    let completedRequests = 0;
    let releaseRetry!: () => void;
    const retryGate = new Promise<void>((resolve) => {
      releaseRetry = resolve;
    });
    const fetchImpl: typeof fetch = async (input, init) => {
      const isListRequest =
        new URL(
          input instanceof Request ? input.url : String(input),
          "http://localhost",
        ).pathname === "/api/shopping-lists/999";
      if (isListRequest && ++requests === 2) await retryGate;
      const response = await api.fetch(input, init);
      if (isListRequest) completedRequests++;
      return response;
    };
    const { queryClient } = renderCompare(
      "/compare-prices?listId=999",
      api,
      fetchImpl,
    );
    await screen.findByText("List unavailable");
    assert.equal(requests, 1);
    assert.equal(completedRequests, 1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      assert.equal(requests, 2);
      assert.equal(completedRequests, 1);
    });
    releaseRetry();
    await waitFor(() => {
      assert.equal(completedRequests, 2);
      assert.equal(
        queryClient.getQueryState(["/api/shopping-lists/999"])?.fetchStatus,
        "idle",
      );
      assert.ok(screen.getByText("List unavailable"));
      assert.ok(screen.getByRole("button", { name: "Try again" }));
      assert.ok(screen.getByText("₹762"));
      assert.ok(
        screen
          .getAllByRole("link", { name: "Back to Shopping Lists" })
          .every((link) => link.getAttribute("href") === "/shopping-lists"),
      );
    });
    queryClient.clear();
  });
});
