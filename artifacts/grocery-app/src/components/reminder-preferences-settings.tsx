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

function supportedTimezones(current: string): string[] {
  const intlWithZones = Intl as typeof Intl & {
    supportedValuesOf?: (key: "timeZone") => string[];
  };
  const zones = intlWithZones.supportedValuesOf?.("timeZone") ?? [];
  return Array.from(new Set(["UTC", ...zones, current])).sort();
}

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

  useEffect(() => {
    setDraft(null);
    setDirty(false);
    setSaveError("");
    setSaveNotice("");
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
  }

  const invalidCategoryCombination =
    draft?.emailEnabled === true &&
    draft.lowStockEnabled === false &&
    draft.expiryEnabled === false;

  async function save() {
    if (!draft || !preferences.data || update.isPending || invalidCategoryCombination) return;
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
    } catch {
      setSaveError("We couldn't save your reminder preferences. Your changes are still here; please try again.");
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
            />
          </div>

          <fieldset className="space-y-3">
            <legend className="font-medium">Reminder categories</legend>
            <div className="flex items-center justify-between gap-4 rounded-lg border p-4">
              <Label htmlFor="low-stock-reminders">Low-stock reminders</Label>
              <Switch
                id="low-stock-reminders"
                checked={draft.lowStockEnabled}
                onCheckedChange={lowStockEnabled => edit({ lowStockEnabled })}
              />
            </div>
            <div className="flex items-center justify-between gap-4 rounded-lg border p-4">
              <Label htmlFor="expiry-reminders">Expiry reminders</Label>
              <Switch
                id="expiry-reminders"
                checked={draft.expiryEnabled}
                onCheckedChange={expiryEnabled => edit({ expiryEnabled })}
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
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={draft.deliveryTime}
                onChange={event => edit({ deliveryTime: event.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="reminder-timezone">IANA timezone</Label>
              <select
                id="reminder-timezone"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={draft.timezone}
                onChange={event => edit({ timezone: event.target.value })}
              >
                {timezones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
              </select>
            </div>
          </div>

          {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
          {saveNotice && <p role="status" className="text-sm text-muted-foreground">{saveNotice}</p>}
          {dirty && <p role="status" className="text-sm text-muted-foreground">Unsaved changes</p>}
          <Button type="submit" disabled={!dirty || update.isPending || invalidCategoryCombination}>
            {update.isPending ? "Saving…" : "Save reminder preferences"}
          </Button>
        </form>
      )}
    </section>
  );
}
