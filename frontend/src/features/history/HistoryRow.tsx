// HistoryRow.tsx — one tagged row of the chronological ledger (history.md / history.html .x-row).
//
// A row is a discriminated LedgerRow (from historyMerge): an EXPENSE row or a SETTLEMENT/transfer row.
// It DISPLAYS server values only — it never sums, derives, or formats money beyond <Money> (CLAUDE.md;
// threat T-05-32). Three expense readings + one transfer reading:
//
//   - expense (active)   : .x-row button → Link to the expense detail (/trips/:id/expenses/:expenseId);
//                          category Tag + date meta + total <Money>. A €0.00 comped row is CALM
//                          (settled-grey money + a «бесплатно» note), NOT an error (UI-SPEC).
//   - expense (disabled) : .x-row.deleted — a NON-navigable container (the row itself is inert; only
//                          the Restore control is interactive). Struck-through name + greyed money, a
//                          who-deleted/reason meta line, and a «Восстановить» control → restoreExpense.
//                          who/reason are server-owned (the audit log); rendered from the row when the
//                          backend exposes them (FOLLOW-UP), with a calm fallback when it does not.
//   - settlement         : .x-row.transfer — visually distinct (coral). «{from} → {to}» transfer-edge,
//                          a «Перевод · погашение долга» meta, the amount <Money>. There is still no
//                          settlement detail route, so the row itself stays non-navigable — but it
//                          now carries ONE control, «Удалить» (UX-06), when the parent passes
//                          onDeleteSettlement. Without that handler the reading is unchanged.
//
// NO per-row payer label / participant count / alcohol amount — those are NOT on a list row (they live
// on the detail; 05-RESEARCH "History"). No element scroll-into-view API anywhere (CLAUDE.md §5).

import { Link } from "react-router-dom";

import { Icon, Money } from "../../components";
import type { ExpenseReadT } from "../../api/dto";
import type { LedgerRow } from "./historyMerge";

/** A disabled ExpenseRead MAY carry audit fields (who/reason) once the backend exposes them
 *  (FOLLOW-UP). The list DTO does not require them, so they are optional and read defensively. */
type ExpenseReadMaybeAudit = ExpenseReadT & {
  deleted_by_name?: string | null;
  delete_reason?: string | null;
};

export interface HistoryRowProps {
  /** The tagged ledger row to render. */
  row: LedgerRow;
  /** Trip id — used to build the expense-detail link target. */
  tripId: number;
  /** Trip currency (ISO-4217) for <Money>. */
  currency: string;
  /** Data-driven minor units for <Money>. */
  minorUnits: number;
  /** Resolve a category id → a display label (presentation-only; falls back to «Категория #id»). */
  categoryName: (categoryId: number) => string;
  /** Resolve a person id → a display name (for the transfer «{from} → {to}» edge). */
  personName: (personId: number) => string;
  /** Restore a soft-deleted expense (the «Восстановить» control). */
  onRestore?: (expenseId: number) => void;
  /** True while THIS row's restore mutation is in flight (disables the control). */
  restoring?: boolean;
  /**
   * Soft-delete a wrongly recorded transfer (UX-06). Optional: when omitted the transfer row keeps
   * its original inert reading, so nothing that renders this component without the handler changes.
   */
  onDeleteSettlement?: (settlementId: number) => void;
}

/** True when a money string is zero (any sign / fraction width) — the calm comped reading. */
function isZeroMoney(value: string): boolean {
  return /^[+-]?0(\.0+)?$/.test(value.trim());
}

export function HistoryRow({
  row,
  tripId,
  currency,
  minorUnits,
  categoryName,
  personName,
  onRestore,
  restoring = false,
  onDeleteSettlement,
}: HistoryRowProps) {
  // ── SETTLEMENT / transfer row ───────────────────────────────────────────── //
  if (row.kind === "settlement") {
    const s = row.item;
    return (
      <div className="x-row transfer" data-row="settlement">
        <span className="x-cat" aria-hidden="true">
          <Icon name="arrow" size={19} />
        </span>
        <span className="x-main">
          <span className="x-name">
            <span className="transfer-edge">
              {personName(s.from_payer)}
              <span className="arrow" aria-hidden="true">
                <Icon name="arrow" size={16} />
              </span>
              {personName(s.to_payer)}
            </span>
          </span>
          <span className="x-meta">Перевод · погашение долга</span>
        </span>
        <span className="x-right">
          <Money value={s.amount} currency={currency} minorUnits={minorUnits} />
          {onDeleteSettlement ? (
            // The transfer row used to be entirely inert, which made a mistyped settlement
            // unrecoverable in-app: it skewed every balance for the rest of the trip. The row
            // itself stays non-navigable (there is still no settlement detail screen) — this is
            // the one interactive affordance on it.
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => onDeleteSettlement(s.id)}
            >
              Удалить
            </button>
          ) : null}
        </span>
      </div>
    );
  }

  // ── EXPENSE rows ──────────────────────────────────────────────────────────── //
  const e = row.item as ExpenseReadMaybeAudit;
  const label = categoryName(e.category);
  const zero = isZeroMoney(e.total);

  // Soft-deleted expense — inert, struck-through, with who/reason + a Restore control.
  if (e.status === "disabled") {
    const who = e.deleted_by_name ?? null;
    const reason = e.delete_reason ?? null;
    return (
      <div className="x-row deleted" data-row="expense-deleted">
        <span className="x-cat" aria-hidden="true">
          <Icon name="history" size={19} />
        </span>
        <span className="x-main">
          <span className="x-name">{label}</span>
          <span className="x-del-meta">
            {who ? (
              <>
                удалил <b>{who}</b>
                {reason ? (
                  <>
                    {" "}
                    · причина: <b>{reason}</b>
                  </>
                ) : null}
              </>
            ) : (
              <>Расход удалён · причина записана в историю правок</>
            )}
          </span>
        </span>
        <button
          className="restore-btn"
          type="button"
          onClick={() => onRestore?.(e.id)}
          disabled={restoring}
        >
          <Icon name="history" size={15} />
          {restoring ? "Восстанавливаем…" : "Восстановить"}
        </button>
      </div>
    );
  }

  // Active expense — a navigable .x-row Link to the detail. Comped €0.00 stays calm.
  return (
    <Link
      to={`/trips/${tripId}/expenses/${e.id}`}
      className={`x-row${zero ? " comped" : ""}`}
      data-row="expense"
    >
      <span className="x-cat" aria-hidden="true">
        <Icon name="history" size={19} />
      </span>
      <span className="x-main">
        {/* UX-08: the bill's own name leads when it has one, with the category demoted to the meta
            line — that is what makes a 50-row history scannable. Unnamed bills are unchanged: the
            category is the name and the meta stays the date alone, so nothing regresses for rows
            created before the field existed. */}
        <span className="x-name">{e.title || label}</span>
        <span className="x-meta">
          {zero ? (
            <span className="x-comp-note">бесплатно</span>
          ) : (
            <span>{e.title ? `${label} · ${e.date}` : e.date}</span>
          )}
        </span>
      </span>
      <span className="x-right">
        <Money
          value={e.total}
          currency={currency}
          minorUnits={minorUnits}
          kind={zero ? "settled" : undefined}
        />
        <span className="x-chev" aria-hidden="true">
          <Icon name="arrow" size={18} />
        </span>
      </span>
    </Link>
  );
}

export default HistoryRow;
