import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetReminderPreferencesQueryKey,
  ReminderPreferencesCadence,
  useGetReminderPreferences,
  useUpdateReminderPreferences,
  type ReminderPreferences,
  type ReminderPreferencesInput,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";

type Props = {
  accountId: number;
};

/** Sensible fallback when {@link Intl.supportedValuesOf} is unavailable. */
const FALLBACK_TIMEZONES: readonly string[] = [
  "Africa/Cairo",
  "Africa/Johannesburg",
  "America/Chicago",
  "America/Los_Angeles",
  "America/New_York",
  "America/Sao_Paulo",
  "America/Toronto",
  "Asia/Calcutta",
  "Asia/Dubai",
  "Asia/Hong_Kong",
  "Asia/Jakarta",
  "Asia/Karachi",
  "Asia/Seoul",
  "Asia/Shanghai",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Europe/Amsterdam",
  "Europe/Berlin",
  "Europe/London",
  "Europe/Moscow",
  "Europe/Paris",
  "Pacific/Auckland",
  "UTC",
];

function supportedTimezones(current: string): string[] {
  const intlWithZones = Intl as typeof Intl & {
    supportedValuesOf?: (key: "timeZone") => string[];
  };
  let zones: string[];
  try {
    zones = intlWithZones.supportedValuesOf?.("timeZone") ?? FALLBACK_TIMEZONES.slice();
  } catch {
    zones = FALLBACK_TIMEZONES.slice();
  }
  return Array.from(new Set(["UTC", ...zones, current])).sort();
}

const DELIVERY_TIME_PATTERN = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

export function ReminderPreferencesSettings({ accountId }: Props) {
  const client = useQueryClient();
  const { toast } = useToast();
  const queryKey = useMemo(() => [...getGetReminderPreferencesQueryKey(), accountId] as const, [accountId]);
  const preferences = useGetReminderPreferences({
    query: { enabled: true, queryKey },
  });
  const update = useUpdateReminderPreferences();
  const [draft, setDraft] = useState<ReminderPreferences | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saveNotice, setSaveNotice] = useState("");
  const [deliveryTimeError, setDeliveryTimeError] = useState("");

  useEffect(() => {
    setDraft(null);
    setDirty(false);
    setSaveError("");
    setSaveNotice("");
    setDeliveryTimeError("");
  }, [accountId]);

  useEffect(() => {
    if (preferences.data && !dirty) {
      setDraft(preferences.data);
    }
  }, [preferences.data, dirty]);

  const timezones = useMemo(
    () => supportedTimezones(draft?.timezone ?? "UTC"),
    [draft?.timezone],
  );

  function edit(patch: Partial<ReminderPreferences>) {
    setDraft(current => current ? { ...current, ...patch } : current);
    setDirty(true);
    setSaveError("");
    setSaveNotice("");
    if ("deliveryTime" in patch) setDeliveryTimeError("");
  }

  const invalidCategoryCombination =
    draft?.emailEnabled === true &&
    draft.lowStockEnabled === false &&
    draft.expiryEnabled === false;

  const controlsDisabled = update.isPending;

  async function save() {
    if (!draft || !preferences.data || update.isPending || invalidCategoryCombination) return;

    // Delivery time validation
    const deliveryTime = draft.deliveryTime;
    if (!deliveryTime || !DELIVERY_TIME_PATTERN.test(deliveryTime)) {
      setDeliveryTimeError("Enter a valid delivery time in HH:mm format (for example, 09:00).");
      return;
    }

    const persisted = preferences.data;
    const changes: ReminderPreferencesInput = {};
    if (draft.emailEnabled !== persisted.emailEnabled) changes.emailEnabled = draft.emailEnabled;
    if (draft.lowStockEnabled !== persisted.lowStockEnabled) changes.lowStockEnabled = draft.lowStockEnabled;
    if (draft.expiryEnabled !== persisted.expiryEnabled) changes.expiryEnabled = draft.expiryEnabled;
    if (draft.cadence !== persisted.cadence) changes.cadence = draft.cadence;
    if (draft.deliveryTime !== persisted.deliveryTime) changes.deliveryTime = draft.deliveryTime;
    if (draft.timezone !== persisted.timezone) changes.timezone = draft.timezone;
    if (draft.expiryLeadTimeDays !== persisted.expiryLeadTimeDays) changes.expiryLeadTimeDays = draft.expiryLeadTimeDays;
    if (Object.keys(changes).length === 0) {
      setDirty(false);
      return;
    }

    setSaveError("");
    setSaveNotice("");
    try {
      const saved = await update.mutateAsync({ data: changes });
      client.setQueryData(queryKey, saved);
      setDraft(saved);
      setDirty(false);
      setSaveNotice("Reminder preferences saved");
      toast({ title: "Reminder preferences saved" });
    } catch (error) {
      let message = "We couldn't save your reminder preferences. Your changes are still here; please try again.";
      const isHttpError = error !== null && typeof error === "object" && "status" in error && "data" in error;
      if (isHttpError && (error as { status: number }).status === 400) {
        const data = (error as { data: unknown }).data;
        const serverMessage =
          typeof (data as Record<string, unknown>)?.error === "string"
            ? String((data as Record<string, unknown>).error)
            : typeof (data as Record<string, unknown>)?.message === "string"
              ? String((data as Record<string, unknown>).message)
              : null;
        // Try to associate a deliveryTime-specific server error with the field.
        if (serverMessage && /delivery.?time|deliverytime/i.test(serverMessage)) {
          setDeliveryTimeError(serverMessage);
          return;
        }
        message = serverMessage
          ? `Couldn't save: ${serverMessage}`
          : "Some preference values weren't accepted. Check your selections and try again.";
      }
      setSaveError(message);
      toast({
        title: "Could not save reminder preferences",
        description: "Your changes were kept so you can retry.",
        variant: "destructive",
      });
    }
  }

  return (
    <section className="rounded-2xl border bg-card p-6" aria-labelledby="reminder-preferences-heading">
      <h2 id="reminder-preferences-heading" className="text-xl font-semibold">Reminder preferences</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Choose which pantry reminders are enabled and how preference-based email reminders should be configured.
        Email delivery is not scheduled or sent by this Settings page.
      </p>

      {preferences.isPending && <p className="mt-5" role="status">Loading reminder preferences…</p>}
      {preferences.isError && (
        <div className="mt-5 space-y-3" role="alert">
          <p>We couldn't load your reminder preferences.</p>
          <Button variant="outline" type="button" onClick={() => void preferences.refetch()}>
            Try loading again
          </Button>
        </div>
      )}

      {draft && (
        <form className="mt-5 space-y-6" onSubmit={event => { event.preventDefault(); void save(); }}>
          <div className="flex items-start justify-between gap-4 rounded-lg border p-4">
            <div>
              <Label htmlFor="email-reminders">Email reminders</Label>
              <p id="email-reminders-description" className="mt-1 text-sm text-muted-foreground">
                Email reminders are off unless you explicitly opt in. Existing in-app alerts are not controlled here.
              </p>
            </div>
            <Switch
              id="email-reminders"
              aria-describedby="email-reminders-description"
              checked={draft.emailEnabled}
              onCheckedChange={emailEnabled => edit({ emailEnabled })}
              disabled={controlsDisabled}
            />
          </div>

          <fieldset className="space-y-3" disabled={controlsDisabled}>
            <legend className="font-medium">Reminder categories</legend>
            <div className="flex items-center justify-between gap-4 rounded-lg border p-4">
              <Label htmlFor="low-stock-reminders">Low-stock reminders</Label>
              <Switch
                id="low-stock-reminders"
                checked={draft.lowStockEnabled}
                onCheckedChange={lowStockEnabled => edit({ lowStockEnabled })}
                disabled={controlsDisabled}
              />
            </div>
            <div className="flex items-center justify-between gap-4 rounded-lg border p-4">
              <Label htmlFor="expiry-reminders">Expiry reminders</Label>
              <Switch
                id="expiry-reminders"
                checked={draft.expiryEnabled}
                onCheckedChange={expiryEnabled => edit({ expiryEnabled })}
                disabled={controlsDisabled}
              />
            </div>
          </fieldset>

          {invalidCategoryCombination && (
            <p role="alert" className="text-sm text-destructive">
              Email reminders require at least one reminder category to remain enabled.
            </p>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="reminder-cadence">Cadence</Label>
              <select
                id="reminder-cadence"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={draft.cadence}
                disabled={controlsDisabled}
                onChange={event => edit({ cadence: event.target.value as ReminderPreferences["cadence"] })}
              >
                <option value={ReminderPreferencesCadence.EVERY_3_DAYS}>Every three days</option>
                <option value={ReminderPreferencesCadence.WEEKLY}>Weekly</option>
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="expiry-lead-time">Expiry lead time</Label>
              <select
                id="expiry-lead-time"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={draft.expiryLeadTimeDays}
                disabled={controlsDisabled}
                onChange={event => edit({ expiryLeadTimeDays: Number(event.target.value) as ReminderPreferences["expiryLeadTimeDays"] })}
              >
                {[1, 3, 7, 14, 30].map(days => (
                  <option key={days} value={days}>{days} day{days === 1 ? "" : "s"}</option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="delivery-time">Preferred local delivery time</Label>
              <input
                id="delivery-time"
                type="time"
                required
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={draft.deliveryTime}
                disabled={controlsDisabled}
                aria-describedby={deliveryTimeError ? "delivery-time-error" : undefined}
                aria-invalid={deliveryTimeError ? true : undefined}
                onChange={event => edit({ deliveryTime: event.target.value })}
              />
              {deliveryTimeError && (
                <p id="delivery-time-error" role="alert" className="text-sm text-destructive">
                  {deliveryTimeError}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="reminder-timezone">IANA timezone</Label>
              <select
                id="reminder-timezone"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={draft.timezone}
                disabled={controlsDisabled}
                onChange={event => edit({ timezone: event.target.value })}
              >
                {timezones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
              </select>
            </div>
          </div>

          {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
          {saveNotice && <p role="status" className="text-sm text-muted-foreground">{saveNotice}</p>}
          {dirty && !update.isPending && <p role="status" className="text-sm text-muted-foreground">Unsaved changes</p>}
          <Button type="submit" disabled={!dirty || update.isPending || invalidCategoryCombination}>
            {update.isPending ? "Saving…" : "Save reminder preferences"}
          </Button>
        </form>
      )}
    </section>
  );
}
