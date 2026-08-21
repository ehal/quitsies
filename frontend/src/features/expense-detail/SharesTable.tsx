// SharesTable.tsx — the "show-the-math" breakdown renderer for the expense detail (HIST-02).
//
// It renders the FULL contract shape returned by GET /api/expenses/:id/ — the server breakdown
// `{per_individual, per_payer_charge, per_payer_balance}` (each a [{id, amount:string}] list) — PLUS,
// when the full-shape response also carries them, the who-ate / who-drank / who-paid INPUT rows and
// the food / alcohol COMPONENTS. EVERY amount is a server STRING rendered via <Money>; this component
// performs ZERO money arithmetic (no reduce/+ over server amounts — the no-client-math rule, CLAUDE.md
// / T-05-28). A €0.00 value renders as a calm row, never an error.
//
// A SECTION WITH NOTHING IN IT IS NOT RENDERED (Ф0 fix 5). «Кто пил · 0» over an empty box — the
// reading every alcohol-free bill produced — is the interface reporting the absence of data instead
// of staying quiet; the same went for «Кто ел»/«Кто платил» on a €0.00 comped row and for the
// food/alcohol split when the response carries no components. The rule lives in ./sections
// (`shouldShowSection`) so every section asks it the same way and it is testable on its own.
//
// Graceful degradation (FOLLOW-UP-1): the live backend currently returns only the bare expense row on
// GET-detail, so a MONEY section whose rows are absent renders a skeleton placeholder for that
// section — it is NEVER fabricated. The breakdown shape is the real `BreakdownT` (api/dto.ts); the
// optional input-rows / food-alcohol components are an additive superset the backend may expose later
// (the engine computes them; they are not serialized yet), typed here as optional so TS stays clean
// and the UI is correct the moment they land — without ever computing them client-side.

import { Avatar, Money, Skeleton } from "../../components";
import type { BreakdownT, PersonT } from "../../api/dto";
import { shouldShowSection } from "./sections";

/** A single amount row keyed by a person/payer id (the server string lives in `amount`). */
interface AmountRow {
  id: number;
  amount: string;
}

/**
 * The optional ADDITIVE breakdown surface (FOLLOW-UP-1). The real `BreakdownT` does NOT carry these;
 * the backend engine computes them but does not serialize them yet. When a future full-shape detail
 * response provides them, the UI renders them verbatim (server strings) — until then each is absent
 * and its section degrades to an empty placeholder. NEVER reconstructed client-side.
 */
export interface BreakdownExtras {
  /** Who ate — person ids (the food layer). */
  ate?: number[];
  /** Who drank — person ids (the alcohol layer; independent of `ate`). */
  drank?: number[];
  /** Who paid — payer id + the amount they fronted (server string). */
  paid?: AmountRow[];
  /** The food component total (server string). */
  food_component?: string;
  /** The alcohol component total (server string). */
  alcohol_component?: string;
}

/** The breakdown the table renders — the real DTO breakdown, optionally widened with the extras. */
export type SharesBreakdown = BreakdownT & BreakdownExtras;

export interface SharesTableProps {
  /** The server-computed breakdown (real DTO shape; optional additive extras when present). */
  breakdown: SharesBreakdown;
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

/** True when a breakdown list has at least one row (else its section renders the empty placeholder). */
function hasRows<T>(rows: readonly T[] | undefined): rows is T[] {
  return shouldShowSection(rows);
}

export function SharesTable({ breakdown, persons, currency, minorUnits }: SharesTableProps) {
  const nameOf = nameResolver(persons);
  const payerIds = new Set(persons.filter((p) => p.settled_by === null).map((p) => p.id));

  const perIndividual = breakdown.per_individual;
  const perPayerCharge = breakdown.per_payer_charge;
  const perPayerBalance = breakdown.per_payer_balance;

  // The additive input rows / components — present ONLY when the full-shape response carries them,
  // and rendered ONLY when they actually name somebody (fix 5).
  const ate = breakdown.ate ?? [];
  const drank = breakdown.drank ?? [];
  const paid = breakdown.paid ?? [];
  const showAte = shouldShowSection(ate);
  const showDrank = shouldShowSection(drank);
  const showPaid = shouldShowSection(paid);
  const hasComponents =
    typeof breakdown.food_component === "string" || typeof breakdown.alcohol_component === "string";

  return (
    <div className="shares-math stack-3">
      {/* ── состав счёта: food / alcohol components (server strings; present only when exposed).
             When the response carries no components at all the section is OMITTED rather than
             standing there apologising for their absence (fix 5). ── */}
      {hasComponents ? (
        <section>
          <div className="section-label">
            <h3 className="t-heading">Состав счёта</h3>
            <span className="t-caption">еда + алкоголь</span>
          </div>
          <div className="card card-pad split-key">
            {typeof breakdown.food_component === "string" ? (
              <span className="k">
                <span className="sw food" aria-hidden="true" />
                Еда{" "}
                <Money value={breakdown.food_component} currency={currency} minorUnits={minorUnits} />
              </span>
            ) : null}
            {typeof breakdown.alcohol_component === "string" ? (
              <span className="k">
                <span className="sw alc" aria-hidden="true" />
                Алкоголь{" "}
                <Money
                  value={breakdown.alcohol_component}
                  currency={currency}
                  minorUnits={minorUnits}
                />
              </span>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* ── who ate / who drank / who paid: the input rows, each shown ONLY when it has members.
             A bill with no alcohol used to render «Кто пил» with a counter reading 0 over an empty
             box; a section with nothing in it now does not exist (fix 5). ────────────────────── */}
      {(showAte || showDrank || showPaid) && (
        <section className="layers-grid">
          {showAte ? <LayerAvatars title="Кто ел" ids={ate} nameOf={nameOf} /> : null}
          {showDrank ? <LayerAvatars title="Кто пил" ids={drank} nameOf={nameOf} /> : null}
          {showPaid ? (
            <div>
              <div className="layer-head">
                <h3 className="t-heading">Кто платил</h3>
              </div>
              <div className="card flat card-pad stack-2">
                {paid.map((row) => (
                  <span className="av-tag pay" key={row.id} style={{ border: 0, padding: 0 }}>
                    <Avatar payer name={nameOf(row.id)} personId={row.id} />
                    {nameOf(row.id)}
                    <Money value={row.amount} currency={currency} minorUnits={minorUnits} />
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </section>
      )}

      {/* ── доли по людям: per_individual (each person's TOTAL share) ───────────────────────────── */}
      <section>
        <div className="section-label">
          <h3 className="t-heading">Доли по людям</h3>
          <span className="t-caption">сколько с каждого</span>
        </div>
        {hasRows(perIndividual) ? (
          <div className="card" style={{ overflow: "hidden" }}>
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
                      <div className="who-cell">
                        <Avatar name={nameOf(row.person)} personId={row.person} />
                        <span className="nm">{nameOf(row.person)}</span>
                      </div>
                    </td>
                    <td className="num">
                      <Money value={row.amount} currency={currency} minorUnits={minorUnits} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptySection rows={3} />
        )}
      </section>

      {/* ── свод по плательщикам: per_payer_charge (rolled-up) + per_payer_balance (signed) ─────── */}
      <section>
        <div className="section-label">
          <h3 className="t-heading">Свод по плательщикам</h3>
          <span className="t-caption">доля → плательщик · и сальдо</span>
        </div>
        {hasRows(perPayerCharge) || hasRows(perPayerBalance) ? (
          <div className="card rollup" style={{ overflow: "hidden" }}>
            {/* The charge rolled up onto each payer node. */}
            {hasRows(perPayerCharge)
              ? perPayerCharge.map((row) => (
                  <div className="edge" key={`charge-${row.payer}`}>
                    <div className="who">
                      <Avatar
                        payer={payerIds.has(row.payer)}
                        name={nameOf(row.payer)}
                        personId={row.payer}
                      />
                      <span className="nm">{nameOf(row.payer)}</span>
                    </div>
                    <div className="edge-amt">
                      <Money value={row.amount} currency={currency} minorUnits={minorUnits} />
                      <span className="t-micro">начислено</span>
                    </div>
                  </div>
                ))
              : null}
            {/* The signed balance per payer node (credit/debit by sign — colorblind-safe text). */}
            {hasRows(perPayerBalance)
              ? perPayerBalance.map((row) => {
                  const kind = balanceKind(row.amount);
                  return (
                    <div className="edge" key={`balance-${row.payer}`}>
                      <div className="who">
                        <Avatar
                          payer={payerIds.has(row.payer)}
                          name={nameOf(row.payer)}
                          personId={row.payer}
                        />
                        <span className="nm">{nameOf(row.payer)}</span>
                      </div>
                      <div className="edge-amt">
                        <Money
                          value={row.amount}
                          currency={currency}
                          minorUnits={minorUnits}
                          signed
                          kind={kind}
                        />
                        <span className="t-micro">{balanceLabel(kind)}</span>
                      </div>
                    </div>
                  );
                })
              : null}
          </div>
        ) : (
          <EmptySection rows={3} />
        )}
      </section>
    </div>
  );
}

/** A layer of participant avatars (кто ел / кто пил) — input rows, presentation only. */
function LayerAvatars({
  title,
  ids,
  nameOf,
}: {
  title: string;
  ids: number[];
  nameOf: (id: number) => string;
}) {
  return (
    <div>
      <div className="layer-head">
        <h3 className="t-heading">{title}</h3>
        <span className="t-caption" style={{ marginLeft: "auto" }}>
          {ids.length}
        </span>
      </div>
      <div className="avatars">
        {ids.map((id) => (
          <span className="av-tag" key={id}>
            <Avatar name={nameOf(id)} personId={id} />
            {nameOf(id)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** A calm placeholder for a MONEY section the live (bare-row) backend has not populated yet. The
 *  member sections do not use it — a section with no members is not rendered at all (fix 5). */
function EmptySection({ rows }: { rows: number }) {
  return (
    <div className="card" style={{ overflow: "hidden" }}>
      <Skeleton variant="balance-row" rows={rows} />
    </div>
  );
}

/**
 * Classify a SIGNED server balance string into a Money kind for the sign glyph + color (display only;
 * the leading "-" is the server's, never computed). A zero balance is `settled` (calm grey).
 */
function balanceKind(amount: string): "credit" | "debit" | "settled" {
  const trimmed = amount.trim();
  if (trimmed.startsWith("-")) return "debit";
  // A zero magnitude ("0", "0.00", "0.000") reads as settled, not a credit.
  if (/^\+?0(\.0+)?$/.test(trimmed)) return "settled";
  return "credit";
}

/** The Russian micro-label paired with the balance kind (text carries direction, never color alone). */
function balanceLabel(kind: "credit" | "debit" | "settled"): string {
  switch (kind) {
    // Direction as a VERB, not a gendered pronoun: "ему должны" was rendered under Аня.
    case "credit":
      return "получает";
    case "debit":
      return "отдаёт";
    default:
      return "в нуле";
  }
}

export default SharesTable;
