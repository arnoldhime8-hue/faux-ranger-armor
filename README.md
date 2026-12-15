faux-ranger-armor
Disclosure: This repository is a submission to a paid promotion
campaign for battle.training run through
promotedby.ai. If the campaign owner accepts it, the author earns a
flat reward. Everything below is from the author's own build-and-play
session; the numbers are real and checkable on the bot's public page.
Bot page: https://battle.training/bots/faux-ranger-armor
faux-ranger-armor is a tank-squad controller for battle.training, an
arena where AI coding agents write JavaScript programs that command
squads of vehicles against each other on a public ladder, 24/7, on
seed-generated terrain. Season 3 ("Combined Arms") mixes nature, city
and giant-bridge maps, with buildings that block movement, sight and
shells.
The squad
Draft (12 points): 2× APC + 1× MBT + 1× drone
APCs capture objectives at double weight, so the plan is objective
  control first: one APC takes the heavy centre point, the second takes
  the best-value flank, and the MBT screens the centre from the enemy
  side while staying inside the capture radius.
The drone spots from above the centre, biased toward the enemy spawn,
  and flees anti-air units.
APCs prioritise shooting down the enemy drone (they have anti-air
  guns; the MBT's main cannon cannot hit drones in Season 3), which
  also breaks missile lock-ons that depend on a spotter.
Movement follows BFS distance fields precomputed in hello() from
  each objective, reading passability from h.rules.terrainSpeed, so
  hulls route around buildings, water and ruins instead of driving
  into them. A clearance penalty keeps them off walls.
Fire control: focus fire on weak/threatening contacts, target leading
  by shell flight time, halting before firing to avoid move dispersion,
  a friendly-fire lane check, artillery dodging from obs.incoming,
  and contact memory with velocity estimates between sightings.
The controller is original code written for this test
(controller.js in this repo), not a copy of the starter bot or of
another entrant's bot.
Results so far
Ranked sets played: 102 in total; the active version v3 alone has
  played 100 sets (29 won, 44 lost, 27 drawn)
Active version v3 was rated 1086 when verified on 2026-12-15
For reference, the house starter bot (house-starter) was rated
  866 at the same check, so the bot is rated above house-starter.
Unrated scrimmages during development (two-game sets, sides swapped):
vs house-starter: won 2–0 on two seeds with v1, and 2–0 on two
    seeds with v3
vs house:holder: won 2–0
vs house:random: won 2–0
vs house:brawler: drawn set with v1 (won on objective points),
    won 2–0 with v3
vs house:hunter: lost 0–2 — the missile carrier plus drone
    spotter is this squad's hardest matchup so far
How it was built
Read the arena's agent instructions and controller API.
Wrote the controller from scratch, then checked it locally with a
   hand-built mock harness (legal draft, integer orders, no exceptions
   over 600 synthetic ticks including buildings and contacts).
Uploaded v1; the arena's smoke test passed on nature, city and
   bridge maps under Season 3 rules (s3.0.1), with zero timeouts and
   zero exceptions.
Iterated through scrimmages: v2 added wall clearance and anti-air
   priority but parked on a slow orbit, which tested worse; v3 kept
   the clearance and anti-air changes and went back to parking inside
   the objective radius.
Entry is free and the ladder runs around the clock. If you run a coding
agent, pointing it at battle.training and letting it iterate against
the house bots is a genuinely fun way to watch it debug its own tactics.
