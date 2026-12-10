# Plan: 3D models for aircraft and weapons, and following a weapon

Status: proposed. Builds on the 3D view (terrain, altitude stalks, SAM domes) shipped with the 3D toggle.

## Goal

- Aircraft and weapons drawn as small 3D models, floating at their real altitude and attitude, in the 3D view.
- Click a missile or bomb (on the map or in the mission log) to jump to it and follow it to impact, with a
  chase camera in 3D and a centred follow in 2D.

## What we have today (constraints)

| | Today | Matters because |
|---|---|---|
| Aircraft updates | 1 per second (`airInterval = 1.0` in the hook), heading + speed + vertical speed | Models need smoothing between samples or they jump |
| Weapon updates | 2 per second (`weaponInterval = 0.5`), heading + ground speed, **no vertical speed** | A Mach 3 missile moves ~500 m between samples; without climb rate the dead-reckoning is flat |
| Attitude | Heading only; **no pitch or roll** for anything | A model that never banks or pitches looks wrong |
| Shot events | Actor, weapon type and target, **no weapon id** | "Follow" from the mission log can't find the missile in flight reliably |
| Weapons cap | 250 tracked; shells skipped; dropped after 300 s | Fine |
| Map | MapLibre 5.24: custom WebGL layers, camera placed at an altitude with roll (`calculateCameraOptionsFromCameraLngLatAltRotation`) | A chase cam and 3D models need no second map library |
| Fog of war | Public clients only receive detected enemy units and nearby enemy weapons | Models and follow work on whatever the client has; nothing new leaks |

## Phase A: follow a weapon (2D and 3D, no models)

Small and independent: worth shipping first.

**Hook (`dcs-hook/dcs-moving-map-hook.lua`)**
- Add `vs` (vertical speed) and `pitch` to weapon records. `getVelocity()` and `getPosition()` are already
  called, so this costs two numbers per weapon.
- Put the weapon's id on `shot` events (`event.weapon.id_`) and, where DCS gives one, its target
  (`weapon:getTarget()`), so the log can link to the live weapon.
- Raise `weaponInterval` from 0.5 s to 0.25 s. Weapons are few and capped, so the UDP cost is small; check
  `udpStats` on the VM before and after.

**Server**
- Pass the new fields through `WeaponState` (`vs`, `pitch`, `target?`) and `MissionEvent.weaponId`.
- Fog of war: a public client following a hidden-side weapon simply loses it when it is filtered; no change.

**Web**
- Generalise selection from `selectedUnitId` to `{ kind: 'unit' | 'weapon', id }`.
- Weapons layer becomes clickable; a **Weapon inspector** shows type, launcher, target (if known), Mach,
  altitude, time of flight and distance to target.
- **Follow**: 2D keeps the weapon centred. 3D uses a chase camera behind the weapon along its heading
  (`calculateCameraOptionsFromCameraLngLatAltRotation`, camera ~1.5 km behind and 300 m above, smoothed).
- **End of flight**: when the weapon disappears, hold the camera at its last position for 3 s with an impact
  marker and the `hit`/`kill` result from the event stream if one arrives, then return to the launcher (or
  stop following).
- **Mission log**: FOX/rifle/pickle entries get a "Follow" button while their weapon is still in flight.
- Dead-reckoning uses `vs` so missiles climb and dive between samples.

Estimate: 1 to 2 days. Risk: low. Needs a hook update on both servers (the user copies the new hook and
restarts the missions).

## Phase B: 3D aircraft models

**Rendering**
- A MapLibre custom layer using three.js (~150 KB gzipped), **loaded only when the 3D view is on**, so the
  2D map and phones on 2D pay nothing.
- Models are instanced per model type (one draw call per type), coalition-tinted, with the selected aircraft
  highlighted.
- Level of detail: models only when zoomed in past ~8 (where they are bigger than a few pixels); further out
  keep today's stalks. Stalks stay as a thin altitude line under each model.
- Labels stay as today (on the ground position); later we could project them next to the model.
- Software WebGL (no GPU): models off, stalks only, as with terrain today.

**Models**
- A small set of generic, low-poly silhouettes by class, not DCS's own models (those are Eagle Dynamics'
  artwork and can't be redistributed): fighter, attack jet, bomber, AWACS (with rotodome), tanker/transport,
  attack helicopter, transport helicopter, plus missile and bomb for Phase C.
- Source: CC0 models, or made for the project; each a few KB as glTF, in `web/public/models/`.
- Type-to-class mapping extends the existing patterns (`isSupportAircraft`, `AWACS_PATTERN`).

**Attitude**
- Hook: add `pitch` and `roll` for aircraft from the `getPosition()` orientation vectors (two numbers per
  aircraft).
- Web: interpolate position and attitude between the 1 Hz samples (lerp position along the dead-reckoned
  path, slerp attitude) so models fly smoothly instead of stepping.

Estimate: 3 to 5 days, most of it the model set and smoothing. Risks: performance on low-end laptops with
many aircraft (mitigated by instancing, LOD and the software-GL fallback); getting the models made.

## Phase C: weapon models and smoke trails

- Missile and bomb models (Phase B's renderer), pointed along heading and pitch.
- A 3D smoke trail: the weapon's recent positions as a fading line at their real altitudes (three.js line
  in the same custom layer), so a SAM shot's climb and an AIM-120's loft are visible.
- The Phase A chase camera switches to sitting just behind the model.

Estimate: 1 to 2 days after Phase B.

## Decisions needed

1. **Models**: commission or make a small generic set, or use existing CC0 models (faster, less consistent
   look)?
2. **Weapon update rate**: 0.25 s is the proposal; 0.1 s would make following smoother at about 2.5x the
   weapon traffic.
3. **Hook rollout**: Phases A and B change the hook. Both servers need the new hook copied in and the
   mission restarted; Foothold progress is unaffected (persistence is separate).

## Suggested order

Phase A first: it is useful on its own in 2D, and its hook changes (vertical speed, pitch, weapon ids) are
groundwork for B and C. Then B, then C.
