import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const apiPath = resolve(process.cwd(), "../../lib/api-zod/src/generated/api.ts");
const source = await readFile(apiPath, "utf8");
const marker = "export const UpdateReminderPreferencesBody = zod.object({";
const start = source.indexOf(marker);
if (start < 0) throw new Error("Reminder preferences Zod body not found");
const close = source.indexOf("\n})", start);
if (close < 0) throw new Error("Reminder preferences Zod body terminator not found");
const body = source.slice(start, close + 3);
if (body.includes(".strict()")) {
  process.exit(0);
}
const strictBody = body.replace(/\n\}\)$/, "\n}).strict()");
await writeFile(apiPath, source.slice(0, start) + strictBody + source.slice(close + 3));
