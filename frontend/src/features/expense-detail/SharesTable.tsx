// SharesTable.tsx — the expense card's "show the math", rebuilt as a story and two lists (R07).
//
// What it replaced: three headed tables — «Состав счёта», «Кто ел / Кто пил / Кто платил», «Доли
// по людям», «Свод по плательщикам» — that between them said the same six numbers four times and
// routinely rendered «Кто пил · 0» as a heading over an empty box.
//
// What it is now:
//   1. «Как разделили» — two or three SENTENCES (splitStory) plus one list of per-person shares,
//      with the people who drank marked by a word, not by a second table.
//   2. the closing equation — «108.00 + 24.40 + 54.00 = 186.40 — сходится с чеком».
//   3. «Между плательщиками» — one row per wallet: the pair, what their side consumed, what they
//      fronted, and the resulting position said in words («получает» / «отдаёт»).
//
// EVERY amount is a server STRING rendered via <Money>. This component performs ZERO money
// arithmetic — no reduce, no +, over any amount. The per-head figures in the sentences come from
// the ENGINE (breakdown.food_per_eater / alcohol_per_drinker) precisely so the browser never
// divides; the closing equation restates the SERVER's component decomposition (never the rows
// that happen to be on screen — see reconcileEquation).
//
// Graceful degradation: a MONEY section whose rows are absent renders a skeleton placeholder for
// that section — never a fabricated value.

import type { ReactNode } from "react";

import { Avatar, AvatarPair, Money, Skeleton } from "../../components";
import { peopleWord } from "../../lib/plural";
import type { BreakdownT, PersonT } from "../../api/dto";
import { shouldShowSection } from "./sections";
import { buildSplitStory, isZeroAmount, reconcileEquation } from "./splitStory";
import type { SplitLine } from "./splitStory";

/** A single amount row keyed by a person/payer id (the server string lives in `amount`). */
interface AmountRow {
  id: number;
  amount: string;
}

/**
 * The optional ADDITIVE breakdown surface. When the detail response provides these the UI renders
 * them verbatim (server strings); until then each is absent and its line is simply not told.
 * NEVER reconstructed client-side.
 */
export interface BreakdownExtras {
  /** Who ate — person ids (the food layer). */
  ate?: number[];
  /** Who drank — person ids (the alcohol layer; independent of `ate`). */
  drank?: number[];
  /**
   * What each WALLET fronted — keyed by PAYER NODE, from `breakdown.per_payer_paid`.
   *
   * Deliberately NOT the top-level `payments` rows: those are keyed by the PERSON who handed over
   * the money, and when a dependent pays for their couple the two key spaces differ. Reading the
   * person-keyed rows against a payer-node row is how the card came to print «не платил» beside a
   * large credit for the same wallet — the flagship «платил Галя (через Женю)» case.
   */
  paid?: AmountRow[];
  /** The shared food component total (server string). */
  food_component?: string;
  /** The alcohol component total (server string). */
  alcohol_component?: string;
  /** Ф2's individually-charged component (server string) — the equation's third term. */
  personal_component?: string | null;
  /** The engine's per-eater display nominal (server string), null for an empty layer. */
  food_per_eater?: string | null;
  /** The engine's per-drinker display nominal (server string), null for an empty layer. */
  alcohol_per_drinker?: string | null;
  /** Ф2's personal line items — a dish charged wholly to one person. */
  personal?: { person: number; amount: string; title?: string | null }[];
}

/** The breakdown the table renders — the real DTO breakdown, optionally widened with the extras. */
export type SharesBreakdown = BreakdownT & BreakdownExtras;

export interface SharesTableProps {
  /** The server-computed breakdown (real DTO shape; optional additive extras when present). */
  breakdown: SharesBreakdown;
  /** The bill total — a server string, used only as the right-hand side of the equation. */
  total: string;
  /** The trip's persons — to resolve ids → display names + flag payer nodes (presentation only). */
  persons: PersonT[];
  /** Trip currency (for <Money>). */
  currency: string;
  /** Data-driven minor units (for <Money>). */
  minorUnits: number;
}

/** Resolve a person/payer id → display name; a stable «#id» fallback keeps an unknown id legible. */
function nameResolver(persons: { id: number; display_name: string }[]): (id: number) => string {
  const byId = new Map(persons.map((p) => [p.id, p.display_name]));
  return (id) => byId.get(id) ?? `#${id}`;
}

/** True when a breakdown list has at least one row (else its section renders the placeholder). */
function hasRows<T>(rows: readonly T[] | undefined): rows is T[] {
  return shouldShowSection(rows);
}

export function SharesTable({ breakdown, total, persons, currency, minorUnits }: SharesTableProps) {
  const nameOf = nameResolver(persons);
  const payerIds = new Set(persons.filter((p) => p.settled_by === null).map((p) => p.id));
  const dependentsOf = (payerId: number) =>
    persons
      .filter((p) => p.settled_by === payerId)
      .map((p) => ({ id: p.id, name: p.display_name }));

  const perIndividual = breakdown.per_individual;
  const perPayerCharge = breakdown.per_payer_charge;
  const perPayerBalance = breakdown.per_payer_balance;

  const ate = breakdown.ate ?? [];
  const drank = breakdown.drank ?? [];
  const drankSet = new Set(drank);
  // An ABSENT list is not an empty one: absent means the server did not tell us who fronted
  // what, and the row then says nothing about payment rather than asserting «не платил».
  const paidKnown = Array.isArray(breakdown.paid);
  const paid = breakdown.paid ?? [];

  const story: SplitLine[] = buildSplitStory({
    foodComponent: breakdown.food_component ?? "0",
    alcoholComponent: breakdown.alcohol_component ?? "0",
    foodPerEater: breakdown.food_per_eater,
    alcoholPerDrinker: breakdown.alcohol_per_drinker,
    eaters: ate.map(nameOf),
    drinkers: drank.map(nameOf),
    personal: (breakdown.personal ?? []).map((item) => ({
      name: nameOf(item.person),
      amount: item.amount,
      title: item.title,
    })),
  });
  const equation = reconcileEquation({
    food: breakdown.food_component,
    personal: breakdown.personal_component,
    alcohol: breakdown.alcohol_component,
    total,
    hasPersonalLines: (breakdown.personal ?? []).length > 0,
  });

  // What each wallet fronted, for the «заплатил €186.40» half of the roll-up row.
  const paidByPayer = new Map(paid.map((row) => [row.id, row.amount]));
  const chargeByPayer = new Map(perPayerCharge.map((row) => [row.payer, row.amount]));
  const balanceByPayer = new Map(perPayerBalance.map((row) => [row.payer, row.amount]));

  // A section headed "one row per wallet" has to list every wallet. Iterating the CHARGE list
  // alone drops the case the engine documents (CC-18 / CC-61): someone who paid for a meal they
  // did not eat carries a balance and no charge — so the person who fronted the bill vanished
  // from the roll-up, and the balances left on screen visibly stopped netting to zero. Ascending
  // id matches the server's own ordering of all three lists.
  const walletIds = [
    ...new Set([
      ...perPayerCharge.map((r) => r.payer),
      ...perPayerBalance.map((r) => r.payer),
      ...paid.map((r) => r.id),
    ]),
  ].sort((a, b) => a - b);

  return (
    <div className="shares-math">
      {/* ── «Как разделили»: the story, then who owes what ────────────────────────────────── */}
      <section>
        <div className="sec-head">
          <h2>Как разделили</h2>
        </div>

        <div className="card split-card">
          {story.length > 0 ? (
            <div className="split-story">
              {story.map((line) => (
                <p className="story-line" key={line.key}>
                  <span className={`sw ${line.kind}`} aria-hidden="true" />
                  <span>
                    <b>
                      {line.label}{" "}
                      <Money value={line.amount} currency={currency} minorUnits={minorUnits} />
                    </b>
                    {" · "}
                    {line.who}
                    {line.perHead ? (
                      <>
                        {" — по "}
                        <b>
                          <Money value={line.perHead} currency={currency} minorUnits={minorUnits} />
                        </b>{" "}
                        {line.perHeadTail}
                      </>
                    ) : null}
                  </span>
                </p>
              ))}
            </div>
          ) : null}

          {hasRows(perIndividual) ? (
            <table className="shares">
              <thead>
                <tr>
                  <th scope="col">Участник</th>
                  <th scope="col" className="num">
                    Доля
                  </th>
                </tr>
              </thead>
              <tbody>
                {perIndividual.map((row) => (
                  <tr key={row.person}>
                    <td>
                      <span className="who-cell">
                        <Avatar size="sm" name={nameOf(row.person)} personId={row.person} />
                        <span className="nm">{nameOf(row.person)}</span>
                        {/* Marked with a WORD, on the row that already names them — instead of a
                            second table listing the same people under «Кто пил». */}
                        {drankSet.has(row.person) ? <span className="drank-tag">пил</span> : null}
                      </span>
                    </td>
                    <td className="num">
                      <Money
                        value={row.amount}
                        currency={currency}
                        minorUnits={minorUnits}
                        kind={isZeroAmount(row.amount) ? "settled" : undefined}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <EmptySection rows={3} />
          )}
        </div>

        {/* The closing equation — a JOIN of the amounts above and the server's own total, never a
            client sum. Its truth is the engine's decomposition invariant, stated out loud. */}
        {equation ? (
          <p className="reconcile split-sum">
            <span className="sum-eq">
              {equation.parts.map((part, i) => (
                <span key={i}>
                  {i > 0 ? <span aria-hidden="true"> + </span> : null}
                  <Money value={part} currency={currency} minorUnits={minorUnits} />
                </span>
              ))}
              <span aria-hidden="true"> = </span>
              <Money value={equation.total} currency={currency} minorUnits={minorUnits} />
            </span>
            <span className="sum-note">— сходится с чеком</span>
          </p>
        ) : null}
      </section>

      {/* ── «Между плательщиками»: one row per wallet, said in words ──────────────────────── */}
      <section>
        <div className="sec-head">
          <h2>Между плательщиками</h2>
          <span className="sec-count">доли пар — одной строкой</span>
        </div>

        {walletIds.length > 0 ? (
          <div className="card list-card rollup">
            {walletIds.map((payer) => {
              const name = nameOf(payer);
              const charge = chargeByPayer.get(payer);
              const balance = balanceByPayer.get(payer);
              const kind = balance ? balanceKind(balance) : "settled";
              const fronted = paidByPayer.get(payer);
              const deps = payerIds.has(payer) ? dependentsOf(payer) : [];
              return (
                <div className="ru-row" key={payer}>
                  <AvatarPair payerName={name} payerId={payer} dependents={deps} size="sm" />
                  <span className="ru-main">
                    <span className="ru-name">{pairName(name, deps.map((d) => d.name))}</span>
                    {/* ONE rule for both halves: a clause appears when the server gave us the
                        figure behind it, and is silent otherwise. Nothing is asserted from an
                        absence — «ничего не досталось» read as a fact about the trip when it was
                        really a fact about the payload, and it described "consumed nothing" one
                        way here and as «доля €0.00» on the wallet next to it. */}
                    <span className="ru-sub">
                      {joinClauses([
                        charge !== undefined ? (
                          <span key="charge">
                            доля{" "}
                            <Money value={charge} currency={currency} minorUnits={minorUnits} />
                          </span>
                        ) : null,
                        paidKnown ? (
                          fronted && !isZeroAmount(fronted) ? (
                            <span key="paid">
                              заплатил{" "}
                              <Money value={fronted} currency={currency} minorUnits={minorUnits} />
                            </span>
                          ) : (
                            <span key="paid">не платил</span>
                          )
                        ) : null,
                      ])}
                    </span>
                  </span>
                  {balance ? (
                    <span className="ru-right">
                      <Money
                        value={balance}
                        currency={currency}
                        minorUnits={minorUnits}
                        signed
                        kind={kind}
                      />
                      <span className="amt-word">{balanceLabel(kind)}</span>
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="card">
            <EmptySection rows={3} />
          </div>
        )}
      </section>
    </div>
  );
}

/** Join the clauses that survived into one « · »-separated line, with no leading or trailing
 *  separator when only one of them is there. */
function joinClauses(clauses: (ReactNode | null)[]): ReactNode[] {
  const present = clauses.filter((c): c is ReactNode => c !== null);
  return present.flatMap((clause, i) =>
    i === 0
      ? [clause]
      : [
          <span key={`sep-${i}`} aria-hidden="true">
            {" · "}
          </span>,
          clause,
        ],
  );
}

/** «Женя и Галя» — the wallet named as the pair it settles for (see ReportsPage.pairName: a
 *  count needs its noun, «Женя и 2» reads as a truncated name rather than as two people). */
function pairName(payer: string, dependents: string[]): string {
  if (dependents.length === 0) return payer;
  if (dependents.length === 1) return `${payer} и ${dependents[0]}`;
  const rest = dependents.length;
  return `${payer} и ещё ${rest} ${peopleWord(rest)}`;
}

/** A calm placeholder for a MONEY section the response has not populated. */
function EmptySection({ rows }: { rows: number }) {
  return <Skeleton variant="balance-row" rows={rows} />;
}

/**
 * Classify a SIGNED server balance string into a Money kind for the sign glyph + colour (display
 * only; the leading "-" is the server's, never computed). A zero balance is `settled`.
 */
function balanceKind(amount: string): "credit" | "debit" | "settled" {
  const trimmed = amount.trim();
  if (trimmed.startsWith("-") || trimmed.startsWith("−")) return "debit";
  if (/^\+?0*[.,]?0*$/.test(trimmed)) return "settled";
  return "credit";
}

/** The word paired with the balance kind — text carries direction, never colour alone. */
function balanceLabel(kind: "credit" | "debit" | "settled"): string {
  switch (kind) {
    // Direction as a VERB, not a gendered pronoun: «ему должны» was rendered under Аня.
    case "credit":
      return "получает";
    case "debit":
      return "отдаёт";
    default:
      return "в нуле";
  }
}

export default SharesTable;
