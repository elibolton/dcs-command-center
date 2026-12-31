-- Use psql -X -qAt -v ON_ERROR_STOP=1 -f ... -o ... with a read-only source account.
-- One statement gives all three tables the same snapshot. Exclude live slots.
WITH totals AS (
 SELECT player_ucid, sum(greatest(0,extract(epoch FROM hop_off-hop_on)))::bigint AS flight_sec,
        sum(coalesce(kills_planes,0)+coalesce(kills_helicopters,0)) AS kills_air,
        sum(kills_ships) AS kills_ship, sum(kills_sams) AS kills_sam, sum(kills_ground) AS kills_ground,
        sum(deaths) AS deaths, sum(ejections) AS ejections, sum(takeoffs) AS takeoffs, sum(landings) AS landings
 FROM statistics WHERE hop_off IS NOT NULL GROUP BY player_ucid
), pilots AS (
 SELECT p.ucid, p.name, CASE WHEN p.manual AND p.discord_id > 0 THEN p.discord_id::text END AS discord_id,
   (extract(epoch FROM p.first_seen)*1000)::bigint AS first_seen,
   (extract(epoch FROM coalesce(p.last_seen,p.first_seen))*1000)::bigint AS last_seen,
   t.flight_sec,t.kills_air,t.kills_ship,t.kills_sam,t.kills_ground,t.deaths,t.ejections,t.takeoffs,t.landings
 FROM players p LEFT JOIN totals t ON p.ucid=t.player_ucid
), restrictions AS (
 SELECT b.ucid,b.banned_by,b.reason,b.server_name,
   (extract(epoch FROM b.banned_at)*1000)::bigint AS created_at,
   CASE WHEN b.banned_until < timestamp '9999-12-31' THEN (extract(epoch FROM b.banned_until)*1000)::bigint END AS expires_at
 FROM bans b
)
SELECT json_build_object('format','dcsserverbot-1',
 'players',coalesce((SELECT json_agg(pilots ORDER BY ucid) FROM pilots),'[]'::json),
 'bans',coalesce((SELECT json_agg(restrictions ORDER BY ucid,server_name) FROM restrictions),'[]'::json),
 'settings','{}'::json,
 'excluded',json_build_object(
   'unverifiedLinks',(SELECT count(*) FROM players WHERE NOT manual AND discord_id>0),
   'openSlots',(SELECT count(*) FROM statistics WHERE hop_off IS NULL),
   'vip',(SELECT count(*) FROM players WHERE vip),
   'muted',(SELECT count(*) FROM players WHERE muted)
 ));
