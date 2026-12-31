# Watching a crossing creature without replacing the journey

This optional attention/engagement path composes with the living-scene actor on
Mushfinger's `4d2f1aae3` integration stack. It requests a pace for a perceived crossing.
Movement owns committed steps, root motion, contact, and the existing destination.
The first comparison is Amber noticing Ochre crossing mid-step. Body bounds and
constant observed velocity supply a short geometric prediction; they do not
establish occlusion, contact forces, balance, or a collision-free trajectory.

`creatureInterests({selfId, peers, interest, noticeRadius})` in
`experiments/creature-motion/encounter-engagement.mjs` converts the room's
current peer sample into candidates for the existing `createCreatureAttention`
interest supplier. Each peer has a stable actor `id`, optional `label`, current
world `point: [x,y,z]` and positive horizontal body `radius`. Exclude an unmounted
actor with `mounted:false`. `sensed:false` explicitly breaks observation. The
observer itself is excluded. Generated source ids are `creature:<actor-id>`.
Use the existing same-step encounter observation; do not sample different actors
at different points in a physical solve.

These are live candidates, not sensory evidence. The existing head/range gate
owns perception. Only after that gate does `attention.read().perceived` carry
`kind:'creature'`, `peerId`, `radius` and the observed world point. Creature
candidates set `approach:false`; watching does not initiate curiosity approach.
They use the same gait-preserving head/neck modifier and observed-motion pursuit
as other interests. Hidden transforms cannot enter the engagement input through
this path.

The existing `createEngagement().update(...)` accepts optional
`route: {time: observationTime, velocity:[worldXPerSecond, worldZPerSecond], radius}`. Supplying route
opts into encounter engagement instead of curiosity approach. Omit it for the
established approach/inspection policy. Pass the creature's **intended unbraked
route velocity**, retained while yielding, and its actual current world position.
Using already slowed velocity as the intention would make braking erase the
crossing prediction. The physical room supplies the shared start-of-step
`observationTime` in seconds, equal to `route.time`. Pass it to
`attention.modify({..., time: poseTime, observationTime})`. Pose `time` controls
head animation; observation time controls source-motion sampling, peer impulse
and familiarity aging, focus-memory age and watch validity. These times can
diverge when one actor is held. If observationTime/route.time are omitted,
legacy callers use their existing time; the joined physical encounter supplies
both explicitly. A paused presentation supplies no new physical observation.

An update returns:

- `phase`: `watching`, `yielding`, `resuming`, or `wandering`.
- `speedScale`: requested route pace in [0,1]. Yielding can ask for zero; this is
  not permission to stop a gait clock or leave a swing paw in the air.
- `preserveDestination:true`, `destination:null`, `hold:false`: the existing
  movement destination survives. Do not run the curiosity branch's
  `setDestination(null)` when this flag is present.
- `watch`: source id, observed/predicted point, last observation time, expiresAt,
  `remembered` and confidence, or null. An active crossing and its pace recovery
  sustain this feedback. Once requested pace has resumed, `watch` becomes null
  even if the peer remains nearby; ordinary attention and familiarity own that
  peer again. Use `attention.setEngagement(intent.watch?.id ?? null, intent.watch)`. This
  sustains a perceived look; it does not confer sight of an unseen peer.
  Both observedAt and expiresAt are physical observation seconds. The head
  validates that lifetime before scoring its next fresh sighting, rather than
  waiting for the following engagement update to clear an old ID. Prediction
  does not renew observedAt. Expiry is inclusive at `time >= expiresAt` in both
  consumers, using the same added deadline rather than subtracting ages.
  A dated watch requires a nonempty string id. A creature ID alone cannot supply encounter drive;
  the legacy one-argument prop-interest call retains its existing behavior.
- `prediction`: observed relative-motion estimate, closest approach, time to
  enter the combined body/clearance envelope and whether velocity is known.
  This is diagnostic evidence of the decision, not another motion command.

First sight can request space for close, closing proximity. Nearness alone does
not hold the animal when intended travel separates it from a stationary peer or
both travel in parallel; `proximity not closing` releases the pace request and
watch through normal recovery. Predicting a future crossing
needs consecutive observed positions. A gap breaks velocity estimation across
that gap. Reacquiring an established obstruction at the same place on the route
keeps its yield, marked `crossing motion unknown`, rather than accelerating
because the velocity estimate disappeared. Actual separation can release pace
with `motion unknown`; a new motion estimate requires consecutive observations.
A previously observed crossing may retain its last motion for 0.8
seconds, with declining confidence and explicit remembered status. Expiry says
`observation expired`, not that the way was observed clear. Fresh observed
separation says `observed route clear`; extrapolated separation says
`predicted route clear`. Missing observations are remembered even on a repeated
timestamp. Separation releases yielding and requested pace returns over 0.35
seconds. Recovery retains the causal crossing's id, evidence and watch; a
noncrossing bystander cannot supply the clearance reason or inherit its gaze
feedback. Expiry retains the crossing id during recovery with null prediction
and null watch. Old evidence expires before a fresh observation can replace its
timestamp: reacquisition after the deadline starts a new track and cannot
inherit obstruction privilege or the expired watch. Consecutive new observations
can establish a new crossing, and genuinely close first sight still requests
space. A genuinely crossing second peer can take over the commitment.
The policy's `watching` phase describes encounter monitoring, not actual gaze:
use the attention controller's focus and applied pose for a looking claim.
Creature motion novelty also requires consecutive actual observations;
hidden transform changes cannot prime a faster look on reacquisition. The
walker's `motionGap` marks a missed physical interval or an authored edit.
When actually perceived, it invalidates the old velocity and watch. An existing
look is re-anchored at the new stationary point while retaining its strength,
familiarity and unrelated focus. Re-anchoring preserves the old deadline and
caps the remaining memory at ordinary stationary memory; it cannot grant a new
pursuit interval. Brief sight loss without `motionGap` also invalidates the old
derivative and corrects an existing bearing at reacquisition. Relocation does not create a movement impulse.
A new current point replaces the old projected one, even for a familiar peer.
Unseen edits do not acquire this authority. Ordinary pursuit still remembers
brief, valid losses of sight; its lifetime ages on observationTime as well.
On leaving a preview with a different time basis, the walking owner calls
`attention.resumeObservations()` and resets its engagement controller. This
explicit boundary drops preview focus, pose aim, peer tracks and watch feedback
and permits a new observation-time origin, while retaining learned familiarity.
It is not a physical observation or a silent rewind. Without the boundary,
observationTime must remain finite and monotone. Pose time must also be finite;
invalid arguments are rejected before advancing either attention clock.
The movement owner keeps preview observation time separate from the physical
room. Any `seek` that presents a preview pose must finish before resetting the
live observation basis, so it cannot reseed that basis with preview time.
Existing startle/caution/interruption retains priority; `hold` from those older
responses keeps its existing meaning in that older consumer. These priority
responses retain their legacy shapes without social `speedScale` or
`preserveDestination`; the movement connection must distinguish them before
consuming social pace fields.

Typical movement connection, inside its existing observation/decision phase:

```js
const intent = engagement.update({
  time: poseTime,
  position: acceptedWorldPosition,
  route: {time: observationTime, velocity: intendedWorldVelocityXZ, radius: bodyRadius},
  observed: attention.read().perceived,
  focus: attention.read().focus,
  alarm: attention.read().startle,
  interrupted: Boolean(attention.read().interruption),
});
attention.setEngagement(intent.watch?.id ?? null, intent.watch);
// The movement owner consumes speedScale while completing committed feet,
// keeps the physical elapsed interval, and preserves its current destination.
```

Node regressions execute production perception, head pose and engagement on a
small rig. They cover crossing, divergence, parallel travel, resumption, hidden
motion, reacquisition, invalid observations and unchanged curiosity. The actual
Amber body, moving peer sample and final step/contact connection remain the
integrated scene owner's exercise; passing these tests is not a native or
operator-feel result. No courtyard control, editor hold, clock or main default is
changed by this contribution.
