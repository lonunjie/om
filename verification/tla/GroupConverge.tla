---------------------------- MODULE GroupConverge ----------------------------
(***************************************************************************)
(* ADR-0367: how a group that split comes back together, with a device     *)
(* that keeps using its present branch while it waits to be re-added.      *)
(*                                                                         *)
(* GroupCommit.tla models ADR-0173 as first written, where a device on a   *)
(* losing branch stops. That can leave a group in which nobody may act     *)
(* (the winner's author is gone, everyone else waits). This model changes  *)
(* rule 3 and checks what replaces it:                                     *)
(*   - a device that sees a better-sorting valid Commit ASKS for a re-add  *)
(*     and goes on using its branch until one answers;                     *)
(*   - only a device that holds the asked-for Commit, and does not itself  *)
(*     wait, answers, and only for a device in its own roster;             *)
(*   - a device that nobody can answer gives up quietly: it carries on,    *)
(*     and may answer others again;                                        *)
(*   - the answer is a real Commit (a recovery), so it can itself lose a   *)
(*     same-parent race and has to be recovered from;                      *)
(*   - "direct" is derived: only the first of the coordinator succession   *)
(*     sequences, whatever a Commit says about itself;                     *)
(*   - a Commit may carry bytes nobody else can process.                   *)
(*                                                                         *)
(* Abstraction. A device's state is the chain of Commits it merged. The    *)
(* re-add and its Welcome reach the asker in one step or the Welcome is    *)
(* lost. A Commit at a parent a device does not know is held, which is     *)
(* here the same as not delivered yet. A chain is evidence of itself.      *)
(* "Nobody can answer" stands for a bounded number of unanswered tries,    *)
(* and hearing from a device on the other branch opens the request again.  *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets, TLC

CONSTANTS
  Members,      \* the group's devices
  Coord,        \* first of the coordinator succession
  DevOrd,       \* the devices in DeviceID order, lowest first
  Faulty,       \* devices that may go offline, publish what they like, and not answer
  Intents,      \* set of [by, rm]: by wants rm removed
  MaxPub,       \* bound on Commits that are neither a modeled intent nor a recovery
  MaxAsk,       \* requests per device; AskBoundNotReached shows an honest one never uses them up
  MaxLost,      \* bound on lost Welcomes
  Window,       \* a device judges only the parents of its newest Window Commits, and its head
  AllowBad,     \* TRUE: a faulty author may publish bytes nobody else can process
  Mutation      \* "none" | "trust_label" | "readd_removed" | "stop_when_lost" | "never_ask" | "never_give_up"

NONE == "none"
IdxOf(s, m) == CHOOSE i \in 1..Len(s) : s[i] = m
Dev == [m \in Members |-> IdxOf(DevOrd, m)]
Honest(m) == m \notin Faulty

VARIABLES
  pub,          \* published Commits
  seen,         \* [Members -> SUBSET pub]: the Commits it knows at parents on its chain
  chain,        \* [Members -> Seq(id)]
  status,       \* [Members -> {"active", "out"}]
  alive,
  ask,          \* [Members -> [n: number of its last request, win: the Commit asked for, open]]
  gone,         \* [Members -> Commits it asked for and gave up on]
  lost          \* Welcomes lost so far

vars == <<pub, seen, chain, status, alive, ask, gone, lost>>

\* o: "remove" r | "narrow" r (a reduction that keeps everyone in) | "nop" (not a reduction)
\*    | "readd" r answering its request n. bad = 1: nobody but its author can process the bytes.
Commit(a, o, r, n, bad, p) == [a |-> a, o |-> o, r |-> r, n |-> n, bad |-> bad, p |-> p]
id(c) == <<c.a, c.o, c.r, c.n, c.bad>>
NoCommit == Commit(NONE, "nop", NONE, 0, 0, <<>>)

Roster(ch) == Members \ { ch[i][3] : i \in { j \in 1..Len(ch) : ch[j][2] = "remove" } }
Narrowed(ch) == { ch[i][3] : i \in { j \in 1..Len(ch) : ch[j][2] = "narrow" } }
Reducing(o) == o \in {"remove", "narrow"}

\* Authorized at its parent. A reduction has to reduce something (the receiver recomputes the claim), nobody
\* commits their own removal, and any member may make an ordinary change (ADR-0366).
Valid(c) ==
  LET R == Roster(c.p) IN
  /\ c.a \in R
  /\ \/ c.o = "remove" /\ c.r \in R /\ c.r # c.a
     \/ c.o = "narrow" /\ c.r \in R /\ c.r \notin Narrowed(c.p)
     \/ c.o = "nop"
     \/ c.o = "readd" /\ c.r \in R /\ c.r # c.a

\* ADR-0173 rule 1, unchanged, over the derived directness.
Direct(a, o) ==
  IF Mutation = "trust_label" /\ a \in Faulty THEN 0
  ELSE IF a = Coord /\ o # "readd" THEN 0 ELSE 1
TIdx(r) == IF r = NONE THEN 0 ELSE Dev[r]
Key(x) ==
  ((IF Reducing(x[2]) THEN 0 ELSE 1) * 2 + Direct(x[1], x[2])) * 1000
  + Dev[x[1]] * 100 + (IF x[2] = "narrow" THEN 50 ELSE 0) + TIdx(x[3]) * 10 + x[4] * 2 + x[5]

\* Only valid Commits are published here: an invalid one is refused before any of this (OnlyValidPublished).
At(S, p) == { c \in S : c.p = p }
\* TLCEval (here and below) only makes TLC evaluate a value once: inside ENABLED it would evaluate it at every use.
Best(X) == LET S == TLCEval(X) IN IF Cardinality(S) = 1 THEN CHOOSE c \in S : TRUE ELSE CHOOSE c \in S : \A d \in S : Key(id(c)) <= Key(id(d))

RECURSIVE CanonFrom(_, _)
CanonFrom(ch, depth) ==
  LET cands == TLCEval(At(pub, ch)) IN
  IF cands = {} \/ depth = 0 THEN ch ELSE CanonFrom(TLCEval(Append(ch, id(Best(cands)))), depth - 1)
Canon == CanonFrom(<<>>, Cardinality(pub) + 1)

OnChain(ch, p) == Len(p) <= Len(ch) /\ SubSeq(ch, 1, Len(p)) = p
Keep(S, ch) == { c \in S : OnChain(ch, c.p) }

\* m can merge c: it is not junk to m, and c does not replace m's own leaf (that needs a Welcome).
Can(m, c) == (c.bad = 0 \/ c.a = m) /\ ~(c.o = "readd" /\ c.r = m)
Removes(c, m) == c.o = "remove" /\ c.r = m

-----------------------------------------------------------------------------
Init ==
  /\ pub = {} /\ lost = 0
  /\ seen = [m \in Members |-> {}]
  /\ chain = [m \in Members |-> <<>>]
  /\ status = [m \in Members |-> "active"]
  /\ alive = [m \in Members |-> TRUE]
  /\ ask = [m \in Members |-> [n |-> 0, win |-> NoCommit, open |-> FALSE]]
  /\ gone = [m \in Members |-> {}]

Working(m) == alive[m] /\ status[m] = "active" /\ (Mutation = "stop_when_lost" => ~ask[m].open)

IsIntentCommit(c) == \E i \in Intents : c.o = "remove" /\ c.a = i.by /\ c.r = i.rm /\ c.bad = 0
Extra == { d \in pub : ~IsIntentCommit(d) /\ d.o # "readd" }

\* An honest device never publishes something worse than a Commit it could merge, nor twice at one parent.
MayPublish(m, c) ==
  /\ \A d \in pub : ~(d.a = m /\ d.p = c.p)
  /\ \A d \in At(seen[m], c.p) : Can(m, d) => Key(id(c)) < Key(id(d))

Publish(m, c) ==
  /\ Working(m) /\ c \notin pub /\ Valid(c)
  /\ Honest(m) => MayPublish(m, c)
  /\ (~IsIntentCommit(c) => Cardinality(Extra) < MaxPub)
  /\ pub' = pub \cup {c}
  /\ chain' = [chain EXCEPT ![m] = Append(@, id(c))]
  /\ seen' = [seen EXCEPT ![m] = @ \cup {c}]
  /\ UNCHANGED <<status, alive, ask, gone, lost>>

PublishIntent(m) == \E i \in Intents : i.by = m /\ Publish(m, TLCEval(Commit(m, "remove", i.rm, 0, 0, chain[m])))
Ordinary(m) == Publish(m, Commit(m, "nop", NONE, 0, 0, chain[m]))

\* A faulty device publishes reductions, junk, or both, at any parent it was authorized at, also after it merged
\* something else there and after its own removal. It goes along with its own Commit, wherever that leads.
PublishFaulty(m) ==
  /\ alive[m]
  /\ Cardinality(Extra) < MaxPub
  /\ \E i \in 0..Len(chain[m]), o \in {"remove", "narrow"}, r \in Members, bad \in (IF AllowBad THEN {0, 1} ELSE {0}) :
       LET c == Commit(m, o, r, 0, bad, SubSeq(chain[m], 1, i)) IN
       /\ Valid(c) /\ c \notin pub
       /\ pub' = pub \cup {c}
       /\ chain' = [chain EXCEPT ![m] = Append(c.p, id(c))]
       /\ seen' = [seen EXCEPT ![m] = Keep(@ \cup {c}, Append(c.p, id(c)))]
       /\ status' = [status EXCEPT ![m] = "active"]
       /\ ask' = [ask EXCEPT ![m].open = FALSE]
       /\ UNCHANGED <<alive, gone, lost>>

Deliver(m, c) ==
  /\ alive[m] /\ c \in pub /\ c \notin seen[m] /\ OnChain(chain[m], c.p)
  /\ seen' = [seen EXCEPT ![m] = @ \cup {c}]
  /\ UNCHANGED <<pub, chain, status, alive, ask, gone, lost>>

Accept(m) ==
  /\ Working(m)
  /\ LET cands == TLCEval({ c \in At(seen[m], chain[m]) : Can(m, c) }) IN
     /\ cands # {}
     /\ LET c == TLCEval(Best(cands)) IN
        /\ chain' = [chain EXCEPT ![m] = Append(@, id(c))]
        /\ status' = [status EXCEPT ![m] = IF Removes(c, m) THEN "out" ELSE @]
  /\ UNCHANGED <<pub, seen, alive, ask, gone, lost>>

\* The parents m still judges, and where it lost: at the oldest such parent a better valid Commit exists than the
\* one it merged, or (at its head) one it cannot merge. What it gave up on does not count.
LostAt(m) ==
  { i \in 1..(Len(chain[m]) + 1) :
      /\ i > Len(chain[m]) - Window
      /\ LET S == TLCEval(At(seen[m], SubSeq(chain[m], 1, i - 1)) \ gone[m]) IN
         /\ S # {}
         /\ IF i <= Len(chain[m]) THEN Key(id(Best(S))) < Key(chain[m][i]) ELSE ~Can(m, Best(S)) }
Target(m, L) ==
  LET i == CHOOSE j \in L : \A k \in L : j <= k IN Best(At(seen[m], SubSeq(chain[m], 1, i - 1)) \ gone[m])

\* "out" counts too: a removal merged on a losing branch is not a removal (ADR-0173 rule 5). A device that the better
\* Commit removes asks as well: nobody answers it, and it does not leave on the strength of a branch it is not on.
Ask(m) ==
  /\ Mutation # "never_ask"
  /\ alive[m] /\ ask[m].n < MaxAsk
  /\ LET L == TLCEval(LostAt(m)) IN
     /\ L # {}
     /\ LET t == TLCEval(Target(m, L)) IN
        /\ ~(ask[m].open /\ ask[m].win = t)
        /\ ask' = [ask EXCEPT ![m] = [n |-> @.n + 1, win |-> t, open |-> TRUE]]
  /\ UNCHANGED <<pub, seen, chain, status, alive, gone, lost>>

Holds(w, c) == Len(chain[w]) > Len(c.p) /\ chain[w][Len(c.p) + 1] = id(c) /\ OnChain(chain[w], c.p)
\* An honest device that is on the asked-for branch and could answer now or once its own wait ends.
Holder(w, c) == Honest(w) /\ alive[w] /\ status[w] = "active" /\ Holds(w, c)

GiveUp(m) ==
  /\ Mutation # "never_give_up"
  /\ alive[m] /\ ask[m].open
  /\ \A w \in Members \ {m} : ~Holder(w, ask[m].win)
  /\ gone' = [gone EXCEPT ![m] = @ \cup {ask[m].win}]
  /\ ask' = [ask EXCEPT ![m].open = FALSE]
  /\ UNCHANGED <<pub, seen, chain, status, alive, lost>>
Reopen(m) ==
  /\ alive[m]
  /\ \E c \in gone[m] :
       /\ OnChain(chain[m], c.p) /\ \E w \in Members \ {m} : Holder(w, c)
       /\ gone' = [gone EXCEPT ![m] = @ \ {c}]
  /\ UNCHANGED <<pub, seen, chain, status, alive, ask, lost>>

MayAnswer(w, m) ==
  /\ w # m /\ alive[w] /\ status[w] = "active" /\ ask[m].open /\ Holds(w, ask[m].win)
  /\ ~ask[w].open /\ LostAt(w) = {}
  /\ (m \in Roster(chain[w]) \/ Mutation = "readd_removed")

\* The asker asks one device at a time, so one answers: the first honest one in DeviceID order, or a faulty one.
Answer(w, m) ==
  LET c == TLCEval(Commit(w, "readd", m, ask[m].n, 0, chain[w]))
      ch == TLCEval(Append(chain[w], id(c)))
  IN
  /\ MayAnswer(w, m)
  /\ \A v \in Members \ Faulty : MayAnswer(v, m) => Dev[w] <= Dev[v] \/ w \in Faulty
  /\ c \notin pub
  /\ Honest(w) => MayPublish(w, c)
  /\ pub' = pub \cup {c}
  /\ \/ /\ chain' = [chain EXCEPT ![w] = ch, ![m] = ch]
        /\ seen' = [seen EXCEPT ![w] = @ \cup {c}, ![m] = Keep(@ \cup {c}, ch)]
        /\ status' = [status EXCEPT ![m] = "active"]
        /\ UNCHANGED lost
     \/ \* the Welcome is lost: the asker asks again with a new number
        /\ lost < MaxLost /\ lost' = lost + 1
        /\ chain' = [chain EXCEPT ![w] = ch]
        /\ seen' = [seen EXCEPT ![w] = @ \cup {c}]
        /\ UNCHANGED status
  /\ ask' = [ask EXCEPT ![m].open = FALSE]
  /\ UNCHANGED <<alive, gone>>

Crash(m) ==
  /\ alive[m]
  /\ alive' = [alive EXCEPT ![m] = FALSE]
  /\ UNCHANGED <<pub, seen, chain, status, ask, gone, lost>>

Step(m) ==
  \/ PublishIntent(m) \/ Accept(m) \/ Ask(m) \/ GiveUp(m) \/ Reopen(m)
  \/ \E c \in pub : Deliver(m, c)
  \/ \E q \in Members : Answer(m, q)
HonestStep == \E m \in Members \ Faulty : Step(m)
FaultyStep == \E m \in Faulty : Step(m) \/ PublishFaulty(m) \/ Crash(m)
OrdinaryChange == \E m \in Members : Ordinary(m)

Next == HonestStep \/ FaultyStep \/ OrdinaryChange
Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
\* ---- Safety ---------------------------------------------------------------
OnlyPublishedMerged ==
  \A m \in Members : \A i \in 1..Len(chain[m]) :
    \E c \in pub : id(c) = chain[m][i] /\ c.p = SubSeq(chain[m], 1, i - 1)
OnlyValidPublished == Mutation = "none" => \A c \in pub : Valid(c)

\* A removed device never regains the group through a recovery: whoever is active is in the roster of its own chain.
ActiveInRoster == \A m \in Members : status[m] = "active" => m \in Roster(chain[m])

NoHonestSelfEquivocation ==
  \A c1, c2 \in pub : (Honest(c1.a) /\ c1.a = c2.a /\ c1.p = c2.p) => c1 = c2

\* Nobody outranks their own removal by the one who sequences, however often they try and whatever label they use.
SequencedRemovalStands ==
  \A c1 \in pub : (c1.a = Coord /\ c1.o = "remove") =>
    \A c2 \in pub : (c2.a = c1.r /\ c1.p = c2.p) => Key(id(c1)) < Key(id(c2))

ReductionOutranksNonReduction ==
  \A c1 \in pub : Reducing(c1.o) =>
    \A c2 \in pub : (~Reducing(c2.o) /\ c1.p = c2.p) => Key(id(c1)) < Key(id(c2))

\* Somebody can always act: while a living device belongs to the group, some living device is working in it. The one
\* exception is ordinary: a person who may remove people removed a device that was still working (it merged that removal)
\* and then disappeared. That empties a group without any race as well.
RemovedByFaulty ==
  \E m \in Members : /\ alive[m] /\ status[m] = "out" /\ chain[m] # <<>>
                     /\ chain[m][Len(chain[m])][1] \in Faulty /\ chain[m][Len(chain[m])][3] = m
NoDeadGroup ==
  \/ \E w \in Members : Working(w)
  \/ LET R == Roster(Canon) IN \A m \in Members : alive[m] => m \notin R
  \/ RemovedByFaulty

\* Recovering from recoveries ends: the request budget is a bound of the model, not something it leans on.
AskBoundNotReached == \A m \in Members \ Faulty : ask[m].n < MaxAsk

\* ---- Convergence ----------------------------------------------------------
\* Checked where the honest devices have nothing left to do, so no temporal property is needed. They always get there:
\* an honest step publishes a Commit (an answer closes an open request; the rest are bounded), extends a chain, delivers
\* a Commit, or makes a request, and giving up and reopening each need a request in between. Requests are bounded by
\* AskBoundNotReached. With weakly fair honest steps every behaviour therefore ends in such a state.
Quiet ==
  \A m \in Members \ Faulty : alive[m] =>
    /\ \A i \in Intents : i.by = m => LET c == Commit(m, "remove", i.rm, 0, 0, chain[m]) IN
         ~(Working(m) /\ c \notin pub /\ Valid(c) /\ MayPublish(m, c))
    /\ ~(Working(m) /\ \E c \in At(seen[m], chain[m]) : Can(m, c))
    /\ LET L == LostAt(m) IN
         (L = {} \/ Mutation = "never_ask" \/ ask[m].n >= MaxAsk \/ (ask[m].open /\ ask[m].win = Target(m, L)))
    /\ ask[m].open => (Mutation = "never_give_up" \/ \E w \in Members \ {m} : Holder(w, ask[m].win))
    /\ \A c \in gone[m] : ~(OnChain(chain[m], c.p) /\ \E w \in Members \ {m} : Holder(w, c))
    /\ \A c \in pub \ seen[m] : ~OnChain(chain[m], c.p)
    /\ \A q \in Members : MayAnswer(m, q) =>
         \/ \E v \in Members \ Faulty : MayAnswer(v, q) /\ Dev[v] < Dev[m]
         \/ LET c == Commit(m, "readd", q, ask[q].n, 0, chain[m]) IN c \in pub \/ ~MayPublish(m, c)
\* The same thing as TLC computes it from the steps themselves: checked on one config, because it is slow.
QuietIsExact == Quiet <=> ~ENABLED HonestStep

\* While an honest device on the winning branch is there to answer, every honest device ends on that branch.
TogetherWhenQuiet ==
  LET canon == Canon IN
  Quiet => ((\E w \in Members \ Faulty : status[w] = "active" /\ chain[w] = canon) =>
              \A m \in Roster(canon) \ Faulty : status[m] = "active" /\ chain[m] = canon)

\* Also when the winning branch is gone for good: the honest devices that have each other in their groups agree.
RestTogetherWhenQuiet ==
  Quiet =>
    \A m1, m2 \in { m \in Members \ Faulty : status[m] = "active" } :
      (m1 \in Roster(chain[m2]) /\ m2 \in Roster(chain[m1])) => chain[m1] = chain[m2]

\* Whoever is to be removed ends up removed on the branch of the one who asked, or that person is out themselves.
RemovedWhenQuiet ==
  Quiet => \A i \in Intents : Honest(i.by) => (status[i.by] = "out" \/ i.rm \notin Roster(chain[i.by]))
-----------------------------------------------------------------------------
\* ---- Scenarios (config replacements) -------------------------------------
OrdPlain == <<"a", "b", "c">>
OrdCFirst == <<"c", "a", "b">>
NoIntents == { i \in [by : Members, rm : Members] : FALSE }
ARemovesC == { [by |-> "a", rm |-> "c"] }
BRemovesC == { [by |-> "b", rm |-> "c"] }
RemovalRace == { [by |-> "b", rm |-> "c"], [by |-> "c", rm |-> "b"] }
=============================================================================
