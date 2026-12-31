# Crew access and flight planning

## Assign crew

Use the owner's Admin → Activity → Staff access form. A Discord account can have one assignment per server. Use a different flight code for each crew on that server. Everyone with that code can read its plan. Reusing a code gives access to its existing plan for the current mission. Leave it empty for no plan access. Revoke assignments to remove access and invalidate staff sessions.

| Role | Capabilities on the assigned server |
| --- | --- |
| Server administrator | Moderate, veto, see health and edit assigned flight |
| Mission administrator | Veto, see health and edit assigned flight |
| Moderator | Moderate and see health |
| Campaign commander, GCI, squadron leader | Edit assigned flight |
| Pilot or guest | Read assigned flight when explicitly given a code |

All assigned roles can see server status. Owner authentication is separate. The existing Discord admin role remains fleet-wide. Delegated moderators or server administrators need the separate Discord kick checkbox and an explicit server ID and unique callsign. Staff access does not unlock unrestricted replay, live telemetry or system commands.

## Plan and fly

Configure staff OAuth and open /?staff. File a plan during a mission with a session ID. Use decimal degrees, cruise speed in knots and cruise consumption in pounds per hour. Estimates use great-circle legs excluding threats. Add reserves and maneuver fuel separately. Edits use revisions. If someone else saves, reopen the current plan before editing again.

Print the kneeboard to paper or PDF. Use the map link to draw the route and enable trails in replay to compare against the actual flight. The map rechecks access every ten seconds and the portal refreshes every fifteen. Overlays require a matching active mission. Previous missions are not retained as a plan archive. Downloaded or printed copies cannot be recalled.

In the configured guild, use /flightplan with the server ID for an ephemeral briefing. Assignment, mission and server are checked at request time. The bot never posts the route to a channel.

## Coalition restrictions

These start off. Install the updated hook and restart DCS before using Admin → Slots → Coalition membership. With the instance empty, select distinct blue and red Discord roles and confirm the server ID. A linked pilot needs exactly one of the roles. Discord admins assign roles in Discord. Command Center reads them. The first valid grant starts the cooldown. A switch during cooldown blocks both sides until the waiting period ends. Relinking the Discord or pilot identity does not bypass it.

Role checks run on sync. Missing or conflicting roles and failed lookups provide no side grant. Regular aircraft reservations also apply. Spectating remains available. Restrictions affect future slot selections after the hook receives the complete sync. Existing seats remain occupied. Before the first sync, or on an older hook, protection is absent. The hook retains its last complete list during relay outages. Use a private server during setup and verify both sides after restart.

Coalition assignments do not change map or replay visibility. All non-owner viewers get the configured public fog policy. Team chat stays inside DCS. A server whose public map reveals one team's positions should not expose that map to opponents.
