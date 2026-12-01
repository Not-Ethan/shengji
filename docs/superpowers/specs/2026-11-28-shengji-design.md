# 升级 (找朋友) web app — design

Date: 2026-11-28
Status: approved to build by the organiser ("you're cleared to build it"); they
will review the result afterwards, and deployment happens with them.

Throughout, **organiser** means the person who asked for this app, and items
marked **(builder's call)** are choices the organiser did not make and should
get a chance to overturn at review. They are listed again in section 12.

## 1. Intent

A group of friends spread across the country plays 升级 in its 找朋友
("finding friends") form. Today they have nothing to play it on when apart.
This app lets one of them open a link, create a room, send a code to the
others, and play a full game in the browser, on a phone or a laptop.

The organiser's Mandarin "isn't crazy good" and the group is mixed, so the
whole interface must work in English and in Mandarin.

The group plays its own variant (no fixed teams, levels per player, a kitty
multiplier based on the last trick's size, specific forcing rules with three
or more decks). Getting **their** rules exactly right is the point of the
project. The rules are written out in full in [`docs/rules.md`](../../rules.md),
which is the source of truth for the rules engine and must stay accurate: the
organiser plans a later project that builds AI players from it.

## 2. Goals, non-goals, anti-goals

**Goals**

- Create a room, share a code or link, join with just a name. No accounts.
- Play complete games of the house variant with every rule enforced by the
  app: dealing, setting trump, burying, calling friends, legal plays, throws,
  scoring, level changes, next dealer, winning.
- 4 or more players and a configurable number of decks.
- English and Mandarin interface, switchable per device at any time.
- Comfortable on a phone held sideways and on a laptop.
- A room survives being closed and reopened days later, half-played round
  included, as long as the same players come back.
- Free, or as close to free as possible, to host. Served from the organiser's
  own domain.

**Non-goals for v1** (builder's calls unless noted)

- Swapping, adding or removing players once a game has started (organiser:
  "I wouldn't worry about continuity too much for v1").
- Chat, voice, spectators, turn timers, computer players, sound.
- Accounts, statistics, match history across games.
- An upright (portrait) phone layout.
- Undo, or taking back a play.
- AI players. Only the rules document is kept ready for that later project.

**Anti-goals** (things that make it a failure even if it runs)

- A rule that quietly differs from `docs/rules.md`.
- A client being sent anything its player should not know (other hands, the
  kitty, buried cards).
- Needing sign-up, payment, or an install to play.
- A 26-card hand that cannot be read or tapped accurately on a phone.

## 3. People and devices

- Players are friends in different places, each on their own phone or laptop,
  playing at the same time. Assume they are also talking on a call.
- Games are long. They are often stopped and picked up another day.
- Typical tables are 4 to 8 players. Larger tables (the organiser mentioned 15)
  must work, with the app capping at 16 (builder's call).
- Phone target: a sideways phone browser, about 740 × 340 CSS pixels, and still
  usable at 667 × 320. Laptop: the same layout with more room.

## 4. What the organiser decided

Rules (all captured in `docs/rules.md`):

- 找朋友 with individual levels; friend count balances the sides with the odd
  player on the attackers' side.
- Calls can be any card, any occurrence, singles or multi-card; the dealer's
  own copies never count; one player cannot answer two calls; a friend's
  earlier points are thrown out.
- Kitty size is the smallest number that is at least the player count and
  deals evenly.
- Kitty points are multiplied by the number of cards in the last trick.
- 40 points per deck threshold; no bonus for winning alone; everyone on the
  winning side levels up; next dealer rotates within the winning side.
- Tractors skip only the level rank. Wider sets force narrower ones out but
  never the reverse. Longer tractors beat shorter ones.
- A throw fails if anyone holds something higher in that group; being
  trumpable does not make it fail; the thrower then plays the beaten part.
- First round: whoever's declaration stands deals.
- The first player past A wins.

Interface:

- English and Mandarin.
- Rooms with codes, no accounts.
- Room settings: number of decks, dealing speed, and seating order. Seating is
  arranged before the game and cannot change after it starts.
- Sideways (landscape) table with the whole hand in one sorted row, as in
  [`mockups/table-playing.png`](mockups/table-playing.png).
- In the hand, **only tractors** (and their wider versions) are outlined.
  Pairs and triples are not. Outlines may overlap.
- The points being buried are never shown to anyone but the dealer.
- The flows shown in the dealing, burying, calling and round-end mockups were
  shown to the organiser, who asked only for the two changes above (private
  buried points, adjustable dealing speed).

## 5. Walkthrough

Mockups are in [`mockups/`](mockups/). They show intent and layout, not final
pixels. `round-flow.html` and `hand-ideas.html` are the HTML they were
rendered from and can be opened directly for exact sizes and colours.

### 5.1 Home

One screen: the game's name, a language switch, a name field, a **Create
room** button, and a **Join** field for a code. Opening an invite link goes
straight to that room's join step. The name is remembered on the device.

### 5.2 Lobby

See [`mockups/lobby-portrait-draft.png`](mockups/lobby-portrait-draft.png)
for content (it was drawn upright before the sideways layout was chosen; lay
the same content out sideways).

- Room code, and a button that copies the invite link.
- Settings, editable by the room creator (the **host**) only:
  - **Decks:** "Auto" (follows `floor(N/2)` as players join) or a fixed number.
    Only deck counts that keep hands at 33 cards or fewer are offered (rules
    section 2). If a fixed number stops being allowed because the player count
    changed, the setting falls back to Auto (builder's call).
  - **Dealing speed:** four presets (section 7.3).
  - Shown next to them, updating live: players, cards each, cards buried,
    friends called, points to take over.
- **Seating / play order:** the list of players. The host drags to reorder.
  The host can remove a player from the lobby (builder's call).
- **Start game**, enabled for the host with 4 or more players. Starting locks
  seating (the organiser's rule) and the deck count (builder's call: the
  threshold depends on it) for the whole game. Dealing speed stays adjustable
  by the host between rounds (builder's call).

### 5.3 Table: common parts

See [`mockups/table-playing.png`](mockups/table-playing.png).

- **Top bar:** room code; trump badge (level rank and suit, or "no trump");
  the friend calls with their status (waiting, or the friend's name); the
  attackers' points so far against the threshold; language switch. A way to
  open a levels table for all players (builder's call on where).
- **Seats** around the table in play order, with the viewer at the bottom.
  Each shows name, level, cards left, their own point pile, a 庄 badge for the
  dealer, a friend badge once revealed, whose turn it is, and an offline mark.
- **Centre:** the current trick, each play next to its seat, with who led and
  who is winning, and the points in the trick.
- **Hint line** above the hand (builder's addition, shown to the organiser):
  one sentence saying what the viewer must do, for example "Wei led a pair of
  ♦. You have a ♦ pair, so you must play it."
- **Hand:** one row, sorted trump first then by suit, full-size cards
  overlapping. Trump cards are tinted. Tapped cards lift. Tractors are
  outlined (section 6.3).
- **Action buttons** at the right of the hint line.

With many players the seats and trick display must shrink or change form to
stay legible; how is left to the builder (section 11).

### 5.4 Dealing and setting trump

See [`mockups/dealing.png`](mockups/dealing.png).

Cards arrive one at a time and are sorted into the hand as they come. A row of
buttons (one per suit, plus no-trump) sits above the hand. A button lights up
when the viewer holds enough to make, override or reinforce a declaration
right now (rules 6.1–6.2). The top bar shows the standing declaration and who
made it. After the last card there is a short window with a visible countdown
and a **Pass** button (rules 6.3).

What a tap declares matters, because a declarer can later only reinforce:

- If the viewer can make exactly one declaration with that button, tapping
  makes it.
- If they can make more than one (a single or a pair of the level card; small
  or big jokers), tapping offers the choices, strongest first.
- While the viewer is the standing declarer and holds more copies of the card
  they declared with, that button stays lit and tapping it reinforces.

The message to the server always names the exact cards.

### 5.5 Burying

See [`mockups/burying.png`](mockups/burying.png).

Dealer only. The kitty cards join the hand, marked so they can be told apart.
Tapping cards moves them into `K` slots on the table. A running count of
points being buried is shown **to the dealer only**. Everyone else sees only
that the dealer is burying.

### 5.6 Calling friends

See [`mockups/calling.png`](mockups/calling.png).

Dealer only. For each of the `F` calls: pick rank and suit (or a joker), which
occurrence, and how many played together. The panel shows exactly what
everyone will see, including "dealer holds at least one / none", which the app
states automatically and truthfully (builder's call). Everyone else sees that
the dealer is calling, then the calls.

### 5.7 Playing

- On the viewer's turn the play button is enabled only when the selected
  cards are a legal play. When they are not, the hint line says why.
- The button names what will happen ("Play pair", "Play tractor"). When the
  selection is a throw, the button says so and the hint warns that a failed
  throw is forced down to its smallest beaten part.
- A failed throw is shown to everyone: the cards attempted, who could beat it,
  and the forced play.
- When a friend is revealed, everyone sees an announcement, the seat gets its
  badge, and the points display updates.
- A finished trick stays visible briefly, and the previous trick can be looked
  at again.

### 5.8 End of round and end of game

See [`mockups/round-end.png`](mockups/round-end.png).

The buried cards are revealed with the multiplier arithmetic, then each
player's side, points and level change, and who deals next at which level. The
host starts the next round (builder's call).

When someone passes A, a final screen names the winner or winners and shows
everyone's levels. The host can start a new game in the same room with the
same players, which reopens the lobby with levels reset (builder's call).

## 6. Interface rules

### 6.1 Language

Every piece of interface text exists in English and Simplified Chinese. The
switch is per device, remembered, and defaults from the browser's language.
The rules engine and server never produce display text; they produce codes and
data that the client turns into text. In English, game terms use the words in
the glossary of `docs/rules.md` (dealer, friend, tractor, throw), with the 庄
badge kept as a symbol in both languages. The one exception is 底牌: the
interface says "bottom cards" (the organiser's choice), while the rules
document and the code keep "kitty".

### 6.2 Orientation and size

The layout is sideways-first. A phone held upright sees a prompt to rotate
(builder's call). Nothing may require scrolling during play at the phone
target size.

### 6.3 Tractor outlines

In the viewer's own hand, outline every maximal tractor they hold, as the
rules engine recognises tractors (rules section 8), for each width `w ≥ 2`.
An outline covers exactly the cards of that tractor: `w` copies at each of its
positions, never a card held in fewer than `w` copies. Where several suits'
level cards share a position, each suit's set gives a separate tractor and a
separate outline. Two tractors that cover exactly the same cards are drawn
once. Tractors that differ are all drawn, overlapping. Nothing else is
outlined: not pairs, not triples. If the sort order puts other cards between a
tractor's sets, how the outline skips them is the builder's call.

### 6.4 Sorting

Trump group first, highest to lowest (big joker, small joker, trump-suit level
card, off-suit level cards grouped by suit, then the trump suit from A down),
then each plain suit from A down. Plain suits alternate colour where possible.

## 7. Rooms and sessions

### 7.1 Identity and joining

- A room is addressed by a short code (builder's call: 4 characters from an
  alphabet without look-alikes). The invite link contains the code.
- A player is a name plus a secret token the browser generates and keeps. The
  token maps the browser back to its seat. Names must be unique in a room.
- Reopening the link on the same browser returns the player to their seat.
- On a different device the player picks their name from the room's list. This
  is allowed only for a seat that is offline (builder's call). There is no
  password; the room code is the only secret, which is acceptable for a group
  of friends.
- Claiming a seat from a new device **adds** that device's token to the seat,
  so the original device can always come back. A seat remembers at most eight
  devices: its first, and the newest seven (builder's call; a device dropped
  from the list is simply asked to pick its name again). Every such claim is
  announced to the table, so a mistaken claim is noticed.
- A seat may have several connections at once (two tabs, phone and laptop);
  each gets the same view.
- **Online** means at least one of the seat's connections has shown life
  recently. Clients send a heartbeat; a connection silent for about 30 seconds
  counts as dead even if no close was seen. This is checked whenever a claim
  is attempted and whenever the room does anything. A device that has no seat
  asks the room to check every ten seconds for its first five minutes there,
  so a seat whose phone died is offered to it without anyone else acting.
- The host is a **seat**, not a device. Host powers follow the player.
- Tokens never appear in any view, event or URL.
- After the game starts nobody new can take a seat.

### 7.2 Disconnects and persistence

- If a player is offline, their seat shows it and the game waits for them. The
  deal continues on its timer regardless; their cards are waiting when they
  return (builder's call).
- All room state is saved on the server after every change, so a room resumes
  exactly where it stopped, mid-trick if need be, hours or days later.
- A room with no activity for 30 days is deleted (builder's call).

### 7.3 Dealing speed

Four presets (builder's call on the numbers):

| Preset | Time per card | Declaration window after the deal |
|---|---|---|
| Fast | 250 ms | 6 s |
| Normal (default) | 500 ms | 10 s |
| Slow | 900 ms | 15 s |
| Very slow | 1500 ms | 20 s |

## 8. How it is built (builder's calls)

The organiser has no stack preference and asked for free hosting on their own
domain.

- **Language:** TypeScript for everything, in one repository and one package.
- **Rules engine** (`src/engine`): pure functions and data, no I/O, no clock,
  randomness passed in. It implements `docs/rules.md` and nothing else. The
  client imports it too, for instant feedback on what is legal and for the
  hint line and tractor outlines.
- **Room logic** (`src/room`): a pure state machine over the engine: players,
  seats, settings, phases, the deal schedule, the declaration window, and the
  per-player **view** of the state. Time is passed in; it reports when it next
  needs to be woken. No I/O.
- **Server** (`src/worker`): a Cloudflare Worker with one Durable Object per
  room. It is a thin shell: WebSockets (hibernation API), saving state,
  alarms for the deal ticks and timers, and room creation. Durable Objects are
  on Cloudflare's free plan when SQLite-backed, with 100,000 requests a day.
- **Client** (`src/client`): a React single-page app built with Vite, served
  as static assets by the same Worker, so there is one thing to deploy.
- **Authority:** the server decides everything. Clients send intents ("play
  these cards"); the server validates them with the engine and sends each
  player a fresh view. A view contains only what that player may know
  (rules section 13).
- **Views are complete.** Everything public about the round lives in the view:
  the declarations so far, any kitty cards turned up, the calls with their
  "holds at least one" flags (fixed when the calls are made), the units the
  current lead is played as, and any failed throw in the current or previous
  trick. Events (friend revealed, throw failed, trick won) only animate what
  the view already holds, so a player whose phone was asleep misses nothing.
- **Timers** are deadlines saved in the room state and driven by the Durable
  Object's alarm. Each tick is safe to run twice. Clients are sent absolute
  deadlines and draw their own countdowns.
- **Versions:** saved room state carries a schema version and is migrated on
  load; a room that cannot be migrated says so instead of crashing. Client and
  server exchange a build id on connect, and a client on an old build reloads.
- **Cards** have unique ids so that a client can name the exact cards it
  plays. Cards that are shown but stay in a hand (a declaration, a kitty card
  turned up, a failed throw's attempt) are sent as kinds, never ids, so that
  nobody can tell one copy from another (`docs/rules.md` sections 3 and 13).
- **Limits:** the address is public, so the server bounds what one connection
  can do: frames per socket, frames before a hello, sockets per room, rooms
  created per address, devices per seat. A room nobody sits in is dropped
  after an hour. None of this is felt in normal play.
- **Connection:** the client reconnects on its own and re-identifies with its
  token.

## 9. Proving it works

The builder is expected to show, not assert:

- Unit tests for every rule in `docs/rules.md`, including every worked example
  in it, written before the code they test.
- Randomised whole-game simulations over many table sizes and deck counts that
  check invariants: cards are conserved, points total `100·D`, every player
  always has at least one legal play, the legal-play check agrees with the
  owed-structure rules, rounds and games end.
- Tests that no view leaks hidden information.
- A scripted client that plays complete games against the real server locally
  through the real protocol, including a disconnect and reconnect and a server
  restart mid-round.
- A browser test in which several browser windows play through at least one
  full round using the real interface.
- A look at the real interface at the phone target size, in both languages,
  including the largest hand the lobby allows (33 cards) and the largest
  burying hand at default settings (48 cards with 13 players and 6 decks). The
  burying view may use tighter overlap or a second row to stay tappable.

## 10. Deployment

Out of scope for the build itself; done afterwards with the organiser.

- Needs a free Cloudflare account. To serve from the organiser's domain, the
  domain's DNS must be managed by Cloudflare (the registration can stay where
  it is). The organiser has been told this.
- The repository should be ready for it: one command to run locally, one to
  deploy, and a short README saying how.

## 11. Left to the builder

- Visual polish beyond the mockups, card drawing (HTML/CSS, no image assets
  needed), animation, and how the table adapts above 8 players.
- Exact wording of interface text in both languages.
- How selection works beyond tap-to-toggle.
- Where secondary things live (levels table, previous trick, leave room).
- Message formats, storage layout, and project tooling.

## 12. Builder's calls for the organiser to review

1. Rules defaults: everything in section 14 of `docs/rules.md`.
2. English wording: 庄 is "dealer". (底牌 was "kitty"; the organiser chose
   "bottom cards" for the interface.)
3. The hint line and the "points in this trick" readout exist.
4. "Dealer holds at least one / none" is stated by the app automatically.
5. The host alone starts the game, starts each next round, and can remove
   players in the lobby.
6. Rejoining from another device by picking your name, only for an offline
   seat.
7. The game waits for offline players; the deal does not.
8. Rooms expire after 30 days idle. Player cap 16.
9. Dealing-speed preset numbers.
10. A phone held upright is asked to rotate.
11. After a win, the host can start a new game in the same room.
12. Stack and hosting choices in section 8.
13. The deck count is locked once the game starts; dealing speed can be changed
    by the host between rounds.
14. Only deck counts that keep hands at 33 cards or fewer are offered.
15. Declaring: when a tap could mean more than one declaration, the app asks.
16. A second device claiming a seat adds to the seat's devices and is
    announced; "online" is decided by a heartbeat. A seat remembers eight
    devices at most.
17. The dealer can look again at what they buried (a Buried button), and a
    failed throw is shown with its trick only.
18. Announcements sit over the top bar on the table, two at most, so they
    never cover a seat.
19. Server limits against misuse of the public address (section 8), and a
    room nobody sits in is dropped after an hour. They stop accidents and
    careless floods, not a determined visitor; whoever has a room's code can
    still fill it with connections.
20. Not built: a way for the host to end a game early or return to the lobby,
    substitutes for a missing player (someone else can take over an offline
    seat from another browser), sound, chat, spectators.
