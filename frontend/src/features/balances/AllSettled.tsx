// AllSettled.tsx — the celebrated "everyone is square" state for BalancesPage, rendered when the
// server returns `edges: []` (no one owes anyone). This is a SUCCESS reading, NOT an empty state and
// NOT an error: a calm teal check seal + «Никто никому не должен» + «Все балансы сведены к нулю» +
// the overlapping payer avatars (design/balances.html L264-282, "ALL-SETTLED").
//
// The celebrated seal is an inline line-SVG (UI-SPEC: no emoji anywhere — the Copywriting Contract's
// "Все в расчёте 🎉" is explicitly replaced by a calm check seal). The avatars are the trip's payer
// nodes (the 3 people who actually owe/are owed); names come from the caller (ActiveTrip persons).

import { Avatar, Card } from "../../components";

export interface SettledPayer {
  /** The payer node's person id (stable key). */
  id: number;
  /** Display name (for the avatar initials + aria-label). */
  name: string;
}

export interface AllSettledProps {
  /** The trip's payer nodes — shown as overlapping avatars under the seal. */
  payers: SettledPayer[];
}

export function AllSettled({ payers }: AllSettledProps) {
  return (
    <Card className="settled-card" style={{ maxWidth: 520, marginInline: "auto" }}>
      <div className="settled-hero">
        {/* Calm teal check seal — decorative line-SVG, never an emoji (UI-SPEC). */}
        <svg
          className="settled-art"
          viewBox="0 0 132 132"
          fill="none"
          stroke="currentColor"
          aria-hidden="true"
        >
          <circle cx="66" cy="66" r="52" stroke="var(--credit)" strokeOpacity="0.26" />
          <circle cx="66" cy="66" r="38" fill="var(--credit-weak)" stroke="none" />
          <path
            d="M48 67l12 12 26-28"
            stroke="var(--credit)"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M66 14v6M66 112v6M14 66h6M112 66h6M29 29l4 4M103 103l-4-4M103 29l-4 4M29 103l4-4"
            stroke="var(--credit)"
            strokeOpacity="0.30"
            strokeLinecap="round"
          />
        </svg>
        <h2>Никто никому не должен</h2>
        <p>Все балансы сведены к нулю.</p>
        {payers.length > 0 ? (
          <div className="settled-chips" aria-label="Участники, рассчитавшиеся между собой">
            {payers.map((p) => (
              // Ф1: the hand-rolled <span class="avatar payer"> became the real primitive, so
              // these get their duet colour like every other avatar. The overlap separator and
              // the payer ring are box-shadows in the CSS and still draw over the gradient.
              <Avatar key={p.id} payer name={p.name} personId={p.id} />
            ))}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

export default AllSettled;
