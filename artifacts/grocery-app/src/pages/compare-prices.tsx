import {
  ArrowLeft,
  ArrowRight,
  Info,
  MapPin,
  RefreshCw,
  Tags,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import {
  getGetPriceLocationQueryKey,
  getGetShoppingListQueryKey,
  useGetPriceLocation,
  useGetShoppingList,
  useUpdatePriceLocation,
} from "@workspace/api-client-react";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useQueryClient } from "@tanstack/react-query";

type StoreQuote = {
  name: string;
  price: number;
  matched: number;
  best?: boolean;
};

const sampleBasket = [
  { name: "Amul toned milk", quantity: "2 × 1 L" },
  { name: "Basmati rice", quantity: "1 × 5 kg" },
  { name: "Whole wheat atta", quantity: "1 × 5 kg" },
];

const quotes: StoreQuote[] = [
  { name: "Blinkit", price: 789, matched: 3 },
  { name: "Zepto", price: 762, matched: 3, best: true },
  { name: "Instamart", price: 815, matched: 3 },
  { name: "Local Store", price: 779, matched: 3 },
];

function formatPrice(price: number) {
  return `₹${price.toLocaleString("en-IN")}`;
}

export default function ComparePrices() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const params = new URLSearchParams(search);
  const listId = Number(params.get("listId"));
  const live = params.get("mode") === "live";
  const hasListId = Number.isInteger(listId) && listId > 0;
  const flowKey = `${live ? "live" : "sample"}:${hasListId ? listId : "none"}`;
  const [editingLocation, setEditingLocation] = useState(false);
  const [postalCode, setPostalCode] = useState("");
  const [locationError, setLocationError] = useState("");
  const [temporaryLocation, setTemporaryLocation] = useState<{
    flowKey: string;
    postalCode: string;
  } | null>(null);
  useEffect(() => setTemporaryLocation(null), [flowKey]);
  const queryClient = useQueryClient();
  const updateLocation = useUpdatePriceLocation();
  const {
    data: list,
    isLoading,
    isError,
    isFetching,
    refetch,
  } = useGetShoppingList(hasListId ? listId : 0, {
    query: {
      enabled: hasListId,
      queryKey: getGetShoppingListQueryKey(hasListId ? listId : 0),
    },
  });
  const {
    data: location,
    isLoading: locationLoading,
    isError: locationErrorLoading,
    refetch: refetchLocation,
  } = useGetPriceLocation({
    query: {
      enabled: live,
      queryKey: getGetPriceLocationQueryKey(),
    },
  });
  const backHref = list ? `/shopping-lists/${list.id}` : "/shopping-lists";
  const backLabel = list ? `Back to ${list.name}` : "Back to Shopping Lists";
  const defaultPin =
    location?.countryCode === "IN" &&
    /^[1-9][0-9]{5}$/.test(location.postalCode ?? "")
      ? location.postalCode
      : null;
  const temporaryPin =
    temporaryLocation?.flowKey === flowKey
      ? temporaryLocation.postalCode
      : null;
  const activePin = temporaryPin ?? defaultPin;
  const promptOpen =
    live &&
    !locationLoading &&
    !locationErrorLoading &&
    !defaultPin &&
    !temporaryPin;

  const openLocationEditor = () => {
    setPostalCode(activePin ?? "");
    setLocationError("");
    setEditingLocation(true);
  };

  const cancelLocation = () => {
    if (updateLocation.isPending) return;
    setEditingLocation(false);
    if (!defaultPin && !temporaryPin) {
      navigate(
        hasListId ? `/compare-prices?listId=${listId}` : "/compare-prices",
      );
    }
  };

  const validatedPin = () => {
    const normalized = postalCode.trim();
    if (!/^[1-9][0-9]{5}$/.test(normalized)) {
      setLocationError("Enter a valid 6-digit Indian PIN code.");
      return null;
    }
    setLocationError("");
    return normalized;
  };

  const compareAtPinOnly = () => {
    const normalized = validatedPin();
    if (!normalized) return;
    setTemporaryLocation({ flowKey, postalCode: normalized });
    setEditingLocation(false);
  };

  const updateDefaultPin = async () => {
    const normalized = validatedPin();
    if (!normalized) return;
    try {
      const saved = await updateLocation.mutateAsync({
        data: { countryCode: "IN", postalCode: normalized },
      });
      queryClient.setQueryData(getGetPriceLocationQueryKey(), saved);
      setTemporaryLocation(null);
      setEditingLocation(false);
    } catch (error) {
      setLocationError(
        error instanceof Error
          ? error.message
          : "Could not save your PIN code. Please try again.",
      );
    }
  };

  return (
    <Layout>
      {live && (
        <Dialog
          open={promptOpen || editingLocation || locationErrorLoading}
          onOpenChange={(open) =>
            !open && !updateLocation.isPending && cancelLocation()
          }
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {locationErrorLoading
                  ? "Could not load your location"
                  : defaultPin || temporaryPin
                    ? "Change comparison PIN code"
                    : "Choose a PIN code"}
              </DialogTitle>
              <DialogDescription>
                {locationErrorLoading
                  ? "Check your connection and try loading the saved location again."
                  : "Enter an Indian six-digit PIN code. A valid PIN does not guarantee Rewalto or retailer availability. Choose whether to use it for this comparison only or update your saved default."}
              </DialogDescription>
            </DialogHeader>
            {locationErrorLoading ? (
              <DialogFooter>
                <Button variant="ghost" onClick={cancelLocation}>
                  Cancel
                </Button>
                <Button onClick={() => void refetchLocation()}>
                  Try again
                </Button>
              </DialogFooter>
            ) : (
              <>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="price-pin">
                    PIN code
                  </label>
                  <Input
                    id="price-pin"
                    inputMode="numeric"
                    autoComplete="postal-code"
                    value={postalCode}
                    onChange={(event) => {
                      setPostalCode(
                        event.target.value.replace(/\D/g, "").slice(0, 6),
                      );
                      setLocationError("");
                    }}
                    placeholder="Enter 6-digit PIN code"
                    aria-invalid={Boolean(locationError)}
                  />
                  {locationError && (
                    <p className="text-sm text-destructive" role="alert">
                      {locationError}
                    </p>
                  )}
                </div>
                <DialogFooter>
                  <Button
                    variant="ghost"
                    onClick={cancelLocation}
                    disabled={updateLocation.isPending}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="outline"
                    onClick={compareAtPinOnly}
                    disabled={updateLocation.isPending}
                  >
                    Compare at this PIN code only
                  </Button>
                  <Button
                    onClick={() => void updateDefaultPin()}
                    disabled={updateLocation.isPending}
                  >
                    {updateLocation.isPending
                      ? "Saving..."
                      : defaultPin
                        ? "Update my default PIN code"
                        : "Save as my default PIN code"}
                  </Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
      <div className="compare-page space-y-7">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div>
            <div className="pantry-eyebrow mb-3">
              A little perspective on price
            </div>
            <h2 className="text-3xl font-normal tracking-tight">
              {live ? "Live price comparison" : "Compare prices"}
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
              {live
                ? "Live comparison currently supports India only. Choose a PIN code for this flow or update your saved default."
                : "Explore how one sample basket might look across familiar grocery services."}
            </p>
          </div>
          <Link href={backHref} className="compare-back-link">
            <ArrowLeft className="h-4 w-4" />
            {backLabel}
          </Link>
        </div>

        <section className="compare-summary" aria-label="Comparison context">
          <div className="compare-summary-main">
            <span className="compare-eyebrow">
              <Tags className="h-4 w-4" />{" "}
              {live ? "India-only location setup" : "Interactive demo"}
            </span>
            <h3>
              {live
                ? "Your list, your location."
                : "One basket. A clearer view."}
            </h3>
            <p>
              {live
                ? "The selected shopping list stays unchanged when you choose another PIN code."
                : "Compare a fixed set of three everyday essentials with sample subtotals."}
            </p>
            <span className="compare-summary-count">
              {live
                ? activePin
                  ? `PIN code ${activePin}${temporaryPin ? " · temporary" : " · saved default"}`
                  : "Indian PIN code required"
                : "3 matched sample items"}
            </span>
          </div>
          <div className="compare-list-context">
            <span className="compare-eyebrow">Your shopping list</span>
            {isLoading ? (
              <div
                role="status"
                aria-label="Loading shopping list"
                className="space-y-3 pt-4"
              >
                <Skeleton className="h-6 w-40" />
                <Skeleton className="h-4 w-28" />
              </div>
            ) : list ? (
              <>
                <h4>{list.name}</h4>
                <p>
                  {list.items.length} item{list.items.length === 1 ? "" : "s"}{" "}
                  in your list
                </p>
                <a className="compare-context-link" href="#selected-list">
                  See your items <ArrowRight className="h-4 w-4" />
                </a>
              </>
            ) : isError ? (
              <>
                <h4>List unavailable</h4>
                <p>
                  {live
                    ? "We could not load your list. No live comparison is available."
                    : "We could not load your list. The sample comparison is still available."}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isFetching}
                  onClick={() => void refetch()}
                >
                  <RefreshCw className="mr-2 h-4 w-4" />{" "}
                  {isFetching ? "Retrying..." : "Try again"}
                </Button>
              </>
            ) : (
              <>
                <h4>No list selected</h4>
                <p>
                  {live
                    ? "Open a shopping list to keep its items and quantities in this comparison."
                    : "Browse the sample basket below, or open a shopping list to see its items here."}
                </p>
              </>
            )}
          </div>
        </section>

        <div className="compare-callout" role="note">
          <Info className="mt-0.5 h-5 w-5 shrink-0" />
          <p>
            {live ? (
              <>
                <strong>Live retailer prices are not connected.</strong> PIN
                selection does not request or display prices or availability. A
                valid Indian PIN does not guarantee Rewalto serviceability or
                retailer availability.
              </>
            ) : (
              <>
                <strong>Illustrative prices only.</strong> These fixed sample
                quotes are not live retailer prices or quotes for your selected
                list. Delivery, handling, availability, and member offers are
                not included.
              </>
            )}
          </p>
        </div>

        <div className="compare-section-heading">
          <div>
            <span className="pantry-eyebrow">Side by side</span>
            <h3>{live ? "Live comparison" : "Sample retailer subtotals"}</h3>
            <p>
              {live
                ? "No live results are available until a provider is connected."
                : "Each card uses the same three sample products."}
            </p>
          </div>
          {live ? (
            <div className="compare-location">
              <MapPin className="h-4 w-4" />
              <span>
                PIN code: {activePin ?? "not selected"}
                {temporaryPin ? " (temporary)" : ""}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={openLocationEditor}
                aria-label="Change PIN code"
                disabled={locationLoading || locationErrorLoading}
              >
                Change
              </Button>
            </div>
          ) : (
            <span className="compare-location">
              <MapPin className="h-4 w-4" /> Gurugram · demo location
            </span>
          )}
        </div>

        {!live && (
          <div
            className="compare-price-grid"
            aria-label="Sample retailer subtotals"
          >
            {quotes.map((quote) => (
              <Card
                className={`compare-store ${quote.best ? "compare-store-best" : ""}`}
                key={quote.name}
              >
                <CardContent className="compare-store-content">
                  <span
                    className={`compare-store-label ${quote.best ? "compare-store-label-best" : ""}`}
                  >
                    {quote.best
                      ? "Lowest sample subtotal"
                      : "Sample item subtotal"}
                  </span>
                  <h4>{quote.name}</h4>
                  <div className="compare-price">
                    {formatPrice(quote.price)}
                  </div>
                  <p className="compare-match-count">
                    {quote.matched} of {sampleBasket.length} sample products
                    matched
                  </p>
                  <div className="compare-store-foot">
                    <span>Delivery &amp; handling: unverified</span>
                    <span>Member offers: excluded</span>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        {(!live || list) && (
          <Card className="compare-detail-card">
            <CardContent className="compare-detail-content">
              <div className="compare-detail-intro">
                <span className="pantry-eyebrow">
                  {live
                    ? "Shopping-list items"
                    : "The items behind the numbers"}
                </span>
                <h3>
                  {live
                    ? "The same list stays in place."
                    : "Compare like with like."}
                </h3>
                <p>
                  {live
                    ? "Changing the PIN code does not change item identifiers, products, or quantities."
                    : "The subtotals above refer to this fixed basket. Your own list is shown separately when you open the demo from a shopping list."}
                </p>
              </div>
              <div className="compare-detail-columns">
                {!live && (
                  <section aria-label="Matched sample items">
                    <h4>
                      Matched sample items <span>{sampleBasket.length}</span>
                    </h4>
                    <ul className="compare-item-list">
                      {sampleBasket.map((item) => (
                        <li key={item.name}>
                          <span>{item.name}</span>
                          <span>{item.quantity}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {list && (
                  <section
                    id="selected-list"
                    aria-label={`Items in ${list.name}`}
                  >
                    <h4>
                      Your list: {list.name} <span>{list.items.length}</span>
                    </h4>
                    {list.items.length ? (
                      <ul className="compare-item-list">
                        {list.items.map((item) => (
                          <li key={item.id}>
                            <span>{item.name}</span>
                            <span>
                              {item.quantity} {item.unit}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="compare-list-empty">
                        No items in this list yet.
                      </p>
                    )}
                  </section>
                )}
              </div>
              <p className="compare-detail-note">
                {live
                  ? "No retailer prices or availability are shown until a provider with verified serviceability is connected."
                  : "The lowest item subtotal may not be the lowest checkout total. A live comparison would need location-specific availability, exact product matches, and applicable fees."}
              </p>
              <Link
                href={backHref}
                className="compare-back-link compare-bottom-link"
              >
                <ArrowLeft className="h-4 w-4" /> {backLabel}
              </Link>
            </CardContent>
          </Card>
        )}
      </div>
    </Layout>
  );
}
