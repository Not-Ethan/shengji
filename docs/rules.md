# 升级 / 找朋友 — house rules reference

This is the complete rule set the app implements. It was agreed in conversation
with the group's organiser on 2026-11-28 and is the single source of truth for
the rules engine. It is also meant to be the starting point for a future
project that builds AI players for this game.

How to read it:

- Plain statements are the organiser's rules.
- Statements marked **(default)** were not specified by the organiser. They are
  the builder's choice of a standard or sensible rule, and are collected again
  in section 14 so they can be reviewed.
- Chinese terms are given once next to the English term the document uses.

## 1. The game in one paragraph

升级 ("level up") is a trick-taking game. This variant is 找朋友 ("finding
friends"): there are no fixed teams. Each round one player is the **dealer**
(庄). The dealer names some cards; whoever plays a named card becomes the
dealer's **friend** for that round. Everyone else is an **attacker**. Attackers
try to capture point cards. If they capture enough, they win the round;
otherwise the dealer's side does. The winning side can move up in **level**
(11.3). Every player has their own level, starting at 2. A player who moves
past A wins the game (12).

## 2. Table size and derived numbers

The game is played by `N` players (`N ≥ 4`, no fixed upper limit; the app caps
it at 16 **(default)**) with `D` decks of 54 cards (52 plus a small joker and a
big joker). Everything else follows from `N` and `D`:

| Quantity | Formula |
|---|---|
| Total cards | `54·D` |
| Kitty size `K` (底牌) | the smallest integer `K ≥ N` such that `(54·D − K)` is divisible by `N` |
| Hand size `H` | `(54·D − K) / N` |
| Friends called `F` | `floor(N / 2) − 1` |
| Total points in play | `100·D` |
| Threshold `T` | `40·D` |
| Level step `S` | `20·D` |

`F` balances the sides, with the odd player going to the attackers: the
dealer's side has at most `floor(N/2)` players.

`D` is a room setting. Its default is `floor(N / 2)` **(default)**, which
always gives `H ≤ 26`. The app offers only deck counts for which `H ≤ 33`, so
that a hand still fits in one row on a phone **(default)**. For example a 4-player table
may use 1 or 2 decks, and a 5-player table 1, 2 or 3.

Examples:

| N | D | K | H | F | T | S |
|---|---|---|---|---|---|---|
| 4 | 2 | 4 | 26 | 1 | 80 | 40 |
| 5 | 2 | 8 | 20 | 1 | 80 | 40 |
| 6 | 3 | 6 | 26 | 2 | 120 | 60 |
| 7 | 3 | 8 | 22 | 2 | 120 | 60 |
| 8 | 4 | 8 | 26 | 3 | 160 | 80 |
| 15 | 7 | 18 | 24 | 6 | 280 | 140 |

## 3. Cards and points

- Suits: ♠ ♥ ♣ ♦. Ranks, low to high: 2 3 4 5 6 7 8 9 10 J Q K A.
- Jokers: small joker (小王) and big joker (大王).
- Point cards: every **5** is worth 5, every **10** is worth 10, every **K** is
  worth 10. Nothing else scores.
- Two cards are **identical** when they have the same suit and rank, or are
  both small jokers, or both big jokers. With `D` decks there are `D` identical
  copies of every card.

Identical copies cannot be told apart by anyone, at any time. When a card is
shown but stays in a hand (a declaration, a kitty card turned up under 6.4, a
card taken back after a failed throw), nobody can later tell whether a card
played from that hand is the same copy or another one.

## 4. Levels

- Each player has a level: 2, 3, …, 10, J, Q, K, A (13 levels). Everyone starts
  at 2. Levels belong to players, not teams.
- The **level rank** of a round is the dealer's level. Cards of that rank are
  the **level cards** (级牌) for the round.
- A player who gains more levels than there are left up to A has **passed A**
  and wins the game (section 12). Example: a player at K who gains 2 levels
  passes A.

## 5. A round, step by step

1. Fix the dealer and the level rank (5.1).
2. Deal (5.2). While cards are dealt, players may set the trump (section 6).
3. The dealer takes the kitty and buries cards (5.3).
4. The dealer calls friends (section 10).
5. Tricks are played until all hands are empty (sections 7–9). The dealer leads
   the first trick. The winner of each trick leads the next.
6. Score the round, change levels, and pick the next dealer (section 11).

### 5.1 Dealer and level rank

- **First round of a game:** there is no dealer yet. Everyone is level 2, so
  the level rank is 2. The dealer is decided by the trump setting (section 6):
  whoever's declaration stands when the declaration window closes is the
  dealer. If nobody declared, the player in seat 1 is the dealer **(default)**.
- **Later rounds:** the dealer is known from the previous round's result
  (section 11.4) and the level rank is that dealer's current level. Setting the
  trump does not change who the dealer is.

### 5.2 The deal

- The decks are shuffled together. `K` cards are set aside face down as the
  kitty. The rest are dealt one card at a time until each player has `H` cards.
- In the app, every player receives their next card at the same moment, once
  per tick. The tick length is the room's dealing-speed setting.
- Players see only their own cards.

### 5.3 The kitty and burying

- After the trump is fixed, the dealer adds the `K` kitty cards to their hand
  and then **buries** exactly `K` cards face down. Any cards may be buried,
  including point cards, trump cards and jokers **(default)**.
- Nobody but the dealer is shown what was in the kitty or what was buried, or
  how many points are buried, until the round ends. (Exception: kitty cards
  turned face up to find a trump suit in section 6.4 are seen by everyone.)
  Players can still work some of it out from what is public. In particular
  the "holds at least one / holds none" mark on each call (10.1) describes
  the dealer's hand after burying: a dealer who showed two 10♥ when declaring
  and then calls the 10♥ with "holds none" has told the table that both are
  buried.
- The dealer may look at the buried cards again at any time during the round
  **(default)**.
- The buried cards are the kitty for scoring at the end of the round (11.1).

### 5.4 Seating and play order

Seats are numbered 1…N in the order arranged in the lobby. Play order is seat
order, wrapping from N back to 1. Seating is fixed for the whole game.

## 6. Setting the trump (亮主 / 反主)

### 6.1 What a declaration is

During the deal, and in the declaration window after it, a player may make a
**declaration** by showing identical cards from the cards they hold at that
moment:

- `n ≥ 1` identical **level cards** (for example one 7♥, or 7♥7♥): the trump
  suit becomes that suit.
- `n ≥ 2` identical **jokers** (two small, or two big; three with three decks,
  and so on): the round is **no-trump** (无主).

Shown cards stay in the player's hand. Everyone sees who declared and with
which cards.

### 6.2 Overriding

A new declaration replaces the current one only if it is **stronger**:

1. More cards beats fewer cards (a pair beats a single, a triple beats a pair).
2. With the same number of cards: jokers beat level cards, and big jokers beat
   small jokers **(default for big over small)**.
3. Level cards never beat the same number of level cards in another suit. The
   earlier declaration stands.

Who may declare:

- Any player may make the first declaration.
- Any player **other than the current declarer** may override with a stronger
  declaration.
- The current declarer may only **reinforce**: show more copies of the same
  card they already declared with, which makes their declaration stronger.
  They may not switch to a different suit or to jokers **(default)**. A
  reinforcement shows all the copies together (the earlier ones and the new
  ones) and counts as a new declaration for 6.3.
- A player who has been overridden may override back later with a stronger
  declaration.

### 6.3 When declarations close

- Declarations are open from the first card dealt.
- After the last card is dealt there is a **declaration window**. It closes
  when every player has passed, or when a timer runs out, whichever is first.
  The timer restarts whenever a new declaration is made, and a new declaration
  clears everyone's pass **(default)**. The timer length follows the dealing
  speed setting.
- A pass can only be made in the declaration window, not during the deal. A
  pass is not final: a player who has passed may still declare while the
  window is open **(default)**.
- When the window closes, the standing declaration fixes the trump for the
  round. In the first round of a game its declarer becomes the dealer.

### 6.4 Nobody declared

If no declaration was made, the kitty cards are turned face up one at a time,
in order:

- The first level card turned up fixes the trump suit as its suit, and no more
  cards are turned.
- If the whole kitty is turned and contains no level card, the trump suit is
  the suit of the highest-ranked non-joker card in the kitty (the earliest
  turned card wins ties). If the kitty is all jokers, the round is no-trump.

Every card turned up this way is seen by all players. The dealer then takes
the whole kitty as usual.

## 7. Card order for the round

Let the level rank be `L` and the trump suit be `X` (or none, in no-trump).

### 7.1 Groups

Every card belongs to exactly one **group** for the round:

- **TRUMP** (主): all jokers, all level cards of every suit, and every card of
  suit `X`.
- One **plain group** per other suit: that suit's cards except its level card.

"Following suit" always means following the group. A level card of a plain
suit is a trump card, not a card of its printed suit.

### 7.2 Positions

Inside a group, cards are ranked by **position**. Higher position beats lower.

Plain group, low to high: `2, 3, …, A` with `L` removed. Ranks on either side
of `L` are neighbours. Example with `L = 4`: `… 3, 5, 6 …`, so 3 and 5 are
neighbours.

TRUMP group, low to high:

1. Cards of suit `X`, by rank `2 … A` with `L` removed (absent in no-trump).
2. **Off-suit level cards**: the level cards of all suits other than `X`. They
   all share one position. In no-trump, all four suits' level cards share this
   position.
3. The level card of suit `X` (absent in no-trump).
4. Small joker.
5. Big joker.

Each line above is the next position after the last position of the line
before it. So with `L = 7` and trump ♠, the top of the trump group reads
`… K♠, A♠, (7♥ = 7♣ = 7♦), 7♠, small joker, big joker`. A line that is absent
is skipped, not left as a gap **(default)**: in no-trump the trump group is
`(7♠ = 7♥ = 7♣ = 7♦), small joker, big joker`, three positions in a row, so
`7♥7♥` + two small jokers is a tractor.

Two cards with the same position are equal in strength: neither beats the
other, and the one played first wins. This applies to identical cards and to
off-suit level cards of different suits.

## 8. Shapes: sets, tractors and throws

All the cards in one player's play to a trick are looked at as **units**. In
the examples of sections 8, 8.1 and 9.2 the cards shown are of a plain suit and
the level rank is none of the ranks shown, unless the example names a level
rank or a trump suit.

- A **set of size n**: `n` identical cards. A set of 1 is a single, of 2 a
  pair, of 3 a triple, and so on up to `D`. Two off-suit level cards of
  different suits (7♥ 7♦) share a position but are **not** a pair.
- A **tractor** (拖拉机): sets of the same size `n ≥ 2` at `ℓ ≥ 2` consecutive
  positions in one group. Its **width** is `n` and its **length** is `ℓ`.
  - `5♥5♥ 6♥6♥` is a tractor of width 2, length 2.
  - With `L = 4`: `3♣3♣ 5♣5♣` is a tractor, because the level rank is skipped.
    This is the only kind of skip allowed.
  - `3♦3♦3♦ 4♦4♦4♦` is a tractor of width 3, length 2.
  - All sets in a tractor have the same size. `3♦3♦3♦ 4♦4♦` is not one tractor.
  - With `L = 7`, trump ♠: `A♠A♠ 7♥7♥ 7♠7♠` is a tractor of length 3, and
    `7♠7♠` + two small jokers + two big jokers is a tractor of length 3.
    `7♥7♥ 7♦7♦` is not a tractor: both pairs are at the same position.

The **shape** of a unit is its width and length (a plain set has length 1). The
**top** of a unit is its highest position.

### 8.1 Splitting a play into units

A lead whose cards form exactly one unit is that unit. Any other lead is a
**throw** (甩牌) and is made of two or more units.

**Unit order.** Units are ranked: more cards first; then the wider unit; then
the higher top; then, for units that are still tied (off-suit level cards of
different suits share a position), by suit in the order ♠ ♥ ♣ ♦, looking at
the two units' cards from the highest position down and deciding at the first
place where their suits differ. This one order is what "largest" means
everywhere in this document.

The **canonical split** of a group of cards is found by repeatedly removing the
largest unit until no cards are left. Example: `3♦3♦3♦ 2♦2♦` splits
canonically into the tractor `3♦3♦ 2♦2♦` and the single `3♦`.

The same cards can sometimes be split in more than one way (the example above
could also be a triple and a pair). **Split order:** to compare two splits,
list each one's units largest first and compare the lists unit by unit; the
split with the larger unit at the first difference comes first. The canonical
split is always first in this order, and a split made by merging units of
another split comes before it. Section 9.2 says which split a throw uses.

## 9. Leading and following

### 9.1 Leading

The leader may lead any cards that all belong to one group: a single unit, or
a throw.

### 9.2 Throws (甩牌)

A throw claims that each of its units is the best of its shape in that group.

- A unit is **beaten** if any other player (friend or foe) holds, in the same
  group, cards that form a unit of the same shape with a higher top. Wider and
  longer holdings count: a triple of kings beats a claimed pair of queens, and
  a three-pair tractor contains two-pair tractors.
- Only the same group matters. A throw in a plain suit is **not** beaten by the
  fact that someone is out of that suit and could trump it. A throw of trump
  cards is checked against the other players' trump cards in the same way.
- The throw **stands** if there is some way to split it into units such that no
  unit is beaten **(default; the organiser's rule covers the unambiguous
  case)**. Splits are tried in split order (8.1), canonical first; the first
  split in which no unit is beaten is the throw's shape for the trick. That
  shape is what followers respond to (9.4) and what a trumping play must match
  (9.5), and everyone can see it.
- If no split works, the throw **fails**. The leader takes the cards back and
  must lead only one unit instead: taking the canonical split, the beaten unit
  with the fewest cards (ties: the lowest top, then the unit that comes first
  in suit order ♠ ♥ ♣ ♦, a ♠ unit before a ♦ unit, decided from the highest
  position down as in 8.1; width is not a tie-break) **(default for the
  tie-breaks)**. There is no point penalty. Cards that were
  shown and taken back were never played: they do not count toward friend
  calls.
- Everyone sees the cards of the attempted throw, the forced play, and the
  name of **one** player who could beat it: the first player after the leader,
  in play order, who holds a unit that beats the forced unit. That player's
  cards are not shown **(default)**. This record is shown with its trick:
  while that trick is being played and while it is the previous trick
  **(default)**.

Example: the leader throws `A♥A♥ Q♥Q♥`. Another player holds `K♥K♥`. The pair
of queens is beaten, so the throw fails and the leader must lead `Q♥Q♥`.

### 9.3 Following: how many cards and from where

Suppose the lead has `C` cards in group `G`. Each other player, in play order,
plays exactly `C` cards. Let `g` be the follower's cards in group `G`.

- If the follower has `C` or fewer cards of `G`: they must play **all** of
  them, and make up the number with any other cards they like.
- If the follower has more than `C` cards of `G`: they must play `C` cards of
  `G`, and those cards must include everything they **owe** under 9.4.

### 9.4 Following: what you owe

This section only matters when the follower has more than `C` cards of the led
group.

**Protection.** When responding to a led unit of width `n`, a card of which
the follower holds exactly `n` copies in the group is a **forceable set of
size n**. A card of which they hold *more* than `n` copies is **protected**: a
led pair never makes a pair owed out of a triple, and a led pair tractor never
makes a tractor owed out of a triple tractor. Protected cards may still be
played by choice, and when the follower has too few other cards of the group
the card count in 9.3 can still break them up (see the examples).

For each led unit, largest first (8.1), with width `n` and length `ℓ`, the
follower owes `n·ℓ` cards, worked out by these steps in order. Cards counted
toward one step, or toward an earlier led unit, are not counted again.

1. **Tractors.** While at least two sets are still owed and the follower has
   forceable sets of size `n` at two or more consecutive positions: they owe a
   tractor of width `n`, as long as possible, up to the number of sets still
   owed. (Led `3♠3♠4♠4♠5♠5♠`, holding `A♠A♠K♠K♠ 9♠9♠`: owes the tractor
   `A♠A♠K♠K♠`, then by step 2 the pair.) (Led `A♠A♠K♠K♠`, holding
   `3♠3♠4♠4♠5♠5♠`: owes a two-pair tractor, and may choose `3344` or `4455`.)
2. **Sets.** For each set still owed, if the follower has a forceable set of
   size `n`, they owe one.
3. **Narrower sets (default).** For the cards still owed, repeatedly: if the follower
   has a forceable set of some size `s` with `2 ≤ s < n` that fits in the cards
   still owed, they owe the largest such set. (A led triple forces out a pair
   when the follower has no triple.) Here a forceable set of size `s` is a
   card of which the follower holds **exactly** `s` copies in the group. A
   card held in more copies than fit is never split to make a smaller owed
   set; it is owed only whole.
4. Whatever is still owed can be any cards of the group.

**Choices.** Step 1 can leave a choice (which part of a longer run, or which
suit at the position the off-suit level cards share), and so can step 2
(which of several sets of size `n`) and step 3 (which of several equal sets).
Against a single led unit the choice makes no difference to what is owed. Against a throw it can, because cards
used for one led unit are not available for the next. The rule is: of all the
ways of making those choices, only the ways that end up owing the most cards
inside tractors count, and among those only the ways owing the most cards
inside sets of two or more **(default)**. A play is legal if it contains
everything owed under at least one of those ways.

A play is legal when its `C` cards are all from the group and can be arranged
to contain every unit owed. The follower may meet what they owe with any cards
that form the right shape.

Examples (all in the led suit, level rank not involved):

- Led a pair. Holding `5 5 5, 9, 8`: nothing is owed beyond two cards of the
  suit. `9 8` is legal. So is `5 5`.
- Led a pair. Holding `5 5 5, 9 9`: owes a pair. `9 9` is legal, `5 5` is
  legal, `9 5` is not.
- Led a triple. Holding `9 9, 8, 6`: owes a pair plus one card. `9 9 8` is
  legal, `9 8 6` is not.
- Led `A A K K`. Holding `3 3 3 4 4 4, 9, 8, 7, 6`: nothing is owed beyond
  four cards of the suit, because the triples are protected.
- Led `A A K K`. Holding `3 3 3 4 4 4` and one other card of the suit: must
  play four of those seven cards; nothing more is owed.
- Five decks or more. Led five identical cards. Holding `7 7 7, 8 8 8, J, 4`
  and no five of a kind: owes one triple, and the two cards still owed are
  free, because the other triple does not fit and is not split. `7 7 7 J 4` is
  legal.
- Led the throw `A A K K` + `9 9 8 8` (it stands). Holding `3 3 4 4 5 5 6 6 Q Q`:
  the only way of choosing that owes the most tractor cards takes `3 3 4 4` and
  `5 5 6 6`, so `3 3 4 4 5 5 6 6` is the only legal play. `4 4 5 5 3 3 Q Q` is
  not legal.

### 9.5 Who wins the trick

A play **matches** the lead if all its cards are in one group and it can be
split into units with exactly the same shapes as the lead's units.

- **In the led group:** a matching play competes with the lead. For a
  one-unit lead, the higher top wins. A throw that stood cannot be beaten by a
  play in its own group.
- **Trumping (杀):** if the led group is a plain suit, a play made entirely of
  TRUMP cards that matches the lead beats every play in the led group. (This
  is only possible for a player with no cards of the led group.) Between two
  trumping plays, look at the lead's largest unit (8.1) and compare the
  highest top among each play's units of that same shape; the higher wins.
  When a trumping play can be split to match the lead in more than one way,
  it is read in the way that gives it the highest such top **(default)**.
- Anything else (a play that does not match, or mixes groups) cannot win.
- Ties go to the play made earlier.

Consequences: a longer tractor beats a shorter one simply because the shorter
one cannot match it. `3♠3♠4♠4♠5♠5♠` led against `A♠A♠K♠K♠ 9♠9♠` wins.
`A♠A♠K♠K♠` led against `4♠4♠5♠5♠` wins because its top is higher.

The winner takes the trick and leads the next one. The trick's points are the
5s, 10s and kings among all the cards played to it, whatever their suit and
whoever played them.

## 10. Friends (找朋友)

### 10.1 Calling

After burying, the dealer makes `F` **calls**. Each call names:

- a **card** (any one card: suit and rank, or a joker; trump cards are
  allowed). A call always names one specific card **(default)**,
- **how many copies played together** `m` (1 for a single, 2 for a pair, …, up
  to `D`),
- **which occurrence**: 1st, 2nd, … up to `floor(D / m)`; for single cards
  (`m = 1`) "last" is also allowed **(default: "last" is offered only for
  single cards)**.

Two calls may not be exactly the same. Calls are public. Next to each call the
app shows everyone whether the dealer holds at least one copy of that card in
hand after burying ("holds at least one" / "holds none") **(default: shown
for every call, without the dealer choosing to)**. The exact number is not
shown.

In the app a call cannot name a whole tractor **(default)**.

### 10.2 Answering a call

A player is **eligible** if they are not the dealer and not already a friend.

- Each time an eligible player's play to a trick (lead or follow, in any
  shape, including cards thrown off) contains `k` copies of the called card,
  that counts as `floor(k / m)` occurrences for the call.
- The dealer's own copies never count. Copies played by players who are
  already friends do not count either.
- The eligible player whose play brings the count up to, or past, the called
  occurrence becomes a **friend**, and the call is finished.
- A "last" call is answered by the eligible player whose play contains at
  least one copy of the called card and after which no player other than the
  dealer holds a copy. If no player other than the dealer holds a copy when
  the call is made, or the last such copy is played by a player who is not
  eligible, the call is never answered. (Buried copies are held by nobody.)
- **One player cannot answer two calls.** If one play would answer two calls,
  it answers the earlier call in the dealer's list.
- When a play answers a call, what it adds to the dealer's other calls depends
  on the card **(default)**:
  - Another call on the **same card with the same number played together**
    counts the occurrences in that play up to and including the one that
    answered. Anything the player plays after that does not count, because
    they are now a friend. So with calls for the 1st and the 2nd A♥, the first
    A♥ played makes its player a friend and is still "the first A♥": the next
    eligible player to play an A♥ answers the 2nd call. If one player plays
    both at once as a pair, they answer the 1st call and the 2nd call passes
    to the next A♥ played by someone else.
  - A call on any **other card** (or the same card with a different number
    played together) gains nothing from that play.
- A call that is never answered simply leaves the dealer's side one player
  smaller. A dealer whose calls are never answered plays alone. There is no
  bonus for winning alone.

Friends are announced to everyone the moment a call is answered.

### 10.3 Points and friends

- Every player other than the dealer keeps their own pile of captured points.
- When a player becomes a friend, the points they captured so far are thrown
  out. They count for nobody.
- Tricks won by the dealer or by a friend score nothing.
- If a friend is revealed during a trick and then wins that same trick, the
  trick scores nothing.

## 11. End of the round

### 11.1 The kitty

If the last trick is won by an attacker, the points among the buried cards are
multiplied by the number of cards led to the last trick and added to the
attackers' total. A single is ×1, a pair ×2, a triple ×3, a two-pair tractor
×4, a throw of `A K K` ×3. If the dealer or a friend wins the last trick, the
kitty scores nothing.

The buried cards are shown to everyone at the end of the round, whether or not
they scored **(default)**. Which of the dealer's cards first came from the
kitty is not shown.

### 11.2 The attackers' total

`P` = the sum of the point piles of every player who is an attacker at the end
of the round, plus the kitty bonus from 11.1.

### 11.3 Result and level changes

The ladder below is the standard game's **(default)**.

- If `P < T`, the **dealer's side wins**. The dealer and every friend each
  gain:
  - 3 levels if `P = 0`,
  - 2 levels if `0 < P < S`,
  - 1 level if `S ≤ P < T`.
- If `P ≥ T`, the **attackers win**. Every attacker gains
  `floor((P − T) / S)` levels (which is 0 when `P < T + S`).

With two decks: 0 is +3 for the dealer's side, 5–35 is +2, 40–75 is +1, 80–115
hands over the deal with no level change, 120–155 is +1 for the attackers,
160–195 is +2, and each further 40 adds one.

### 11.4 Next dealer

The next dealer is the next player after the current dealer, in play order,
who was on the winning side. A dealer who wins alone deals again. The next
round's level rank is the new dealer's level after the level changes.

## 12. Winning the game

Any level gain that takes a player past A wins the game, whichever side they
were on in that round. If several players pass A in the same round, they share
the win.

## 13. What each player can see

This matters for the app's server and for any future AI player.

| Information | Who sees it |
|---|---|
| A player's hand | That player only |
| Number of cards in each hand | Everyone |
| Declarations (who, which cards) | Everyone |
| Kitty contents and buried cards | The dealer only, until the round ends. The dealer can look at the buried cards again during the round **(default)** |
| Kitty cards turned up under 6.4 | Everyone |
| Calls, and "dealer holds at least one / none" | Everyone |
| Cards played to tricks | Everyone, as they are played |
| The units a lead is played as (for a throw that stands, the split chosen in 9.2) | Everyone. A split other than the canonical one tells the table that someone could beat the canonical split |
| The previous trick | Everyone; earlier tricks are not shown **(default)** |
| Each player's point pile | Everyone |
| Who is dealer, who is a revealed friend | Everyone |
| A failed throw: the cards attempted, the forced play, and the one named player (9.2) | Everyone, while its trick is the current or the previous trick **(default)**. The named player's cards are not shown |
| Every player's level | Everyone |

Everything in this table that is public stays available for the rest of the
round to a player who was disconnected when it happened, except earlier
tricks and what happened in them (a failed throw is part of its trick).

Identical copies cannot be told apart (section 3). The app must never let a
player work out which copy of a card was shown, kept, buried or played.

## 14. Defaults to review

These were chosen by the builder, not specified by the organiser.

1. Player cap of 16, and only deck counts that keep hands at 33 cards or
   fewer.
2. First round with no declaration: seat 1 deals.
3. No restrictions on what may be buried.
4. Big jokers beat the same number of small jokers when declaring.
5. The current declarer may reinforce but not switch.
6. Declaration window after the deal: closes on all-pass or a timer that
   restarts on each new declaration.
7. A throw stands if any split of it is unbeaten, trying splits in split
   order; a failed throw is forced to the beaten unit with the fewest cards,
   then the lowest, then by suit order; one player is named as able to beat
   it.
8. When following a led triple or wider with nothing of that width, narrower
   sets are owed but narrower tractors are not, and a set is never split to
   fill a smaller owed amount.
9. When following a throw, the choices that owe the most count (9.4).
10. Between two trumping plays against a throw, the lead's largest unit
    decides, and each trumping play is read in its best matching split.
11. "Last" is offered only for single-card calls; tractors cannot be called.
12. A play that answers one call still counts, up to the answering copy,
    toward other calls on the same card; it adds nothing to calls on other
    cards.
13. "Holds at least one" refers to the dealer's hand after burying, and the
    app shows it for every call without the dealer choosing to (the organiser
    described it as something the dealer typically says for single-card
    calls). A side effect: "holds none" on a card the dealer is known to have
    held (from a declaration, or from the kitty turned up under 6.4) tells the
    table those copies are buried, points included (5.3).
14. Only the previous trick can be reviewed. A failed throw is shown with its
    trick and goes when that trick is no longer the previous one.
15. The dealer can look at the buried cards again during the round.
16. The buried cards are shown to everyone at the end of every round, also
    when the dealer's side won the last trick and they scored nothing.
17. The level ladder in 11.3 follows the standard game: steps of 20 points
    per deck, and attackers who reach the threshold by less than one step
    take over the deal without gaining a level. (The organiser's "everyone on
    the winning side goes up" is read as: whenever a side gains levels, every
    player on it gains them.)
18. Every call names one specific card. "First pair of anything" is read as
    a pair of any card the dealer names, not as "whoever plays the first
    pair of any kind".
19. A pass is only possible in the declaration window, and a player who has
    passed may still declare.
20. Default deck count: one deck per two players, rounded down
    (`floor(N / 2)`).
21. In no-trump the level cards, the small joker and the big joker are three
    positions in a row, so a pair of level cards of one suit and a pair of
    small jokers make a tractor (7.2).

## 15. Glossary

| English (this document) | 中文 | Meaning |
|---|---|---|
| Dealer | 庄 / 庄家 | The player who takes the kitty and calls friends |
| Friend | 朋友 | A player who answered one of the dealer's calls |
| Attacker | 闲家 / 抓分方 | Anyone not on the dealer's side |
| Level | 级 | A player's rank on the 2-to-A ladder |
| Level card | 级牌 | A card of the round's level rank |
| Trump | 主 | The trump group for the round |
| No-trump | 无主 | A round with no trump suit |
| Declare / override | 亮主 / 反主 | Show cards to set, or take over, the trump |
| Kitty | 底牌 | The cards set aside and then buried by the dealer. The app's English interface calls them "bottom cards" |
| Bury | 扣底 / 埋底 | Put cards face down as the kitty |
| Pair / triple | 对子 / 三张 | Sets of two / three identical cards |
| Tractor | 拖拉机 | Sets of equal size at consecutive positions |
| Throw | 甩牌 | Leading several units at once |
| Trumping | 杀 / 毙 | Beating a plain-suit lead with trump |
| Points | 分 | 5, 10 and K |
| Small / big joker | 小王 / 大王 | The two jokers |
