# Command Center extensions v1

Open Admin → System → Rules as owner. Extensions are declarative. The relay accepts only the trigger and action pairs below. Manifests cannot load code, call URLs, read arbitrary files or subscribe to raw player data. Staff and public sessions cannot install or inspect rules.

Use the same signed-in, same-origin owner session as the console. GET /api/admin/v1/extensions returns api, templates, servers and items. POST JSON to the same path. For example, preview a capture announcement with this body.

```json
{
  "action":"preview",
  "manifest":{
    "api":1, "name":"Hama alert", "server":"pg",
    "trigger":"capture", "zone":"Hama", "threshold":1,
    "action":"staff", "message":"{zone} changed hands on {server}.",
    "cooldown":600
  }
}
```

Replace pg with an ID from servers. Inspect sample and manifest. Send {"action":"install","token":"…"} within 60 seconds. Tokens are single use. Installation returns the list with a new disabled item. Send {"action":"enable","id":"…","revision":1} with the returned revision. For restart include confirm equal to the server ID. For edits include id and revision in both preview and install. Refresh after HTTP 409. Changes increment revision. Disable and rollback use the same id and revision fields. Rollback swaps the previous and current manifest and disables the item. Unsupported API versions and invalid action pairs return 400. Ignore additional response fields.

| Trigger | Condition | Allowed actions |
| --- | --- | --- |
| crashes | 1–20 crash events within 15 minutes | staff |
| welcome | pilot ready within an hour of first seen, once per pilot per server in this relay session | brief |
| capture | exact zone name, or empty for all | staff, broadcast |
| empty | positive human roster becomes zero | staff, restart |
| victory | blue control crosses 1–100 percent from below, sampled while active | staff, broadcast |
| sortie | completed flight of at least 1–1440 minutes | staff |

Use threshold 1 for welcome, capture and empty. Use an empty zone outside capture. Messages accept {server}, {zone} for captures and {report} for flights. Keep messages within 240 characters. Staff uses Discord alerts, brief sends private DCS chat, broadcast displays for 15 seconds, and restart queues through the empty-server scheduler. Accepted means handed to the dispatcher. Check the scheduler or destination for completion.

Up to 100 rules. Cooldown is 30–86400 seconds per rule, at least 900 for restart. Attempts consume cooldown before delivery. Welcome uses a separate one-hour pilot window in memory. A relay restart clears transition baselines, crash samples and welcome deduplication. Other cooldowns survive. Busy rules skip overlapping actions. Three consecutive dispatch failures disable that rule. Check result, errors and last attempt in items and review Rules in admin history. Re-enable after correcting the cause.
