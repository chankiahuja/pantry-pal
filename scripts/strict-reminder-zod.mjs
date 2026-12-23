import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const apiPath = resolve(process.cwd(), "../../lib/api-zod/src/generated/api.ts");
const source = await readFile(apiPath, "utf8");
const marker = "export const UpdateReminderPreferencesBody = zod.object({";
const start = source.indexOf(marker);
if (start < 0) throw new Error("Reminder preferences Zod body not found");

const objectEnd = source.indexOf("\n})", start);
if (objectEnd < 0) throw new Error("Reminder preferences Zod body terminator not found");

let body = source.slice(start, objectEnd + 3);
body = body.replace(/\.strict\(\).*$/, "\n})");
body = body.replace(
  /\n\}\)$/,
  "\n}).strict()"
    + "\n  .refine((value) => Object.keys(value).length > 0, \"At least one reminder preference field is required\")"
    + "\n  .superRefine((value, context) => {"
    + "\n    if (value.emailEnabled === true"
    + "\n      && value.lowStockEnabled === false"
    + "\n      && value.expiryEnabled === false) {"
    + "\n      context.addIssue({ code: zod.ZodIssueCode.custom, message: \"emailEnabled requires lowStockEnabled or expiryEnabled\" });"
    + "\n    }"
    + "\n  })"
);

const helper = [
  "",
  "export const reminderPreferencesUpdateIsValidAgainst = (",
  "  body: unknown,",
  "  current?: { emailEnabled?: boolean; lowStockEnabled?: boolean; expiryEnabled?: boolean }",
  ") => {",
  "  const parsed = UpdateReminderPreferencesBody.safeParse(body);",
  "  if (!parsed.success) return false;",
  "  const merged = {",
  "    emailEnabled: current?.emailEnabled,",
  "    lowStockEnabled: current?.lowStockEnabled,",
  "    expiryEnabled: current?.expiryEnabled,",
  "    ...parsed.data",
  "  };",
  "  return !(merged.emailEnabled === true",
  "    && merged.lowStockEnabled === false",
  "    && merged.expiryEnabled === false);",
  "};",
  ""
].join("\n");

const rest = source.slice(objectEnd + 3);
const nextExportOffset = rest.indexOf("\nexport const ");
if (nextExportOffset < 0) throw new Error("Reminder preferences Zod response not found");

await writeFile(
  apiPath,
  source.slice(0, start)
    + body
    + rest.slice(0, nextExportOffset)
    + helper
    + rest.slice(nextExportOffset)
);
