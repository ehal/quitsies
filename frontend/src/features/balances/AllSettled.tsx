// AllSettled.tsx — the «Все в расчёте» reading: the trip has spending, and nobody owes anybody.
//
// This is a SUCCESS, and it is neither empty nor an error — that distinction is the whole point of
// the states contract. An empty screen means "we have nothing"; this screen means "we have
// everything, and it came out level". So it keeps the calm teal check seal and says so in words.
//
// In Ф3 it moved DOWN a level: it used to replace the entire balances screen, which hid the wallet
// positions and the personal total at exactly the moment they are most reassuring to see. Now the
// hero and the «Плательщики» card stay on screen and this fills the «Кто кому должен» section —
// the one part that genuinely has nothing in it.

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
    <Card>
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
        <h2>Все в расчёте</h2>
        <p>Никто никому не должен — все балансы сведены к нулю.</p>
        {payers.length > 0 ? (
          // `role="list"` for the same reason the shopping chips carry it: `aria-label` on a
          // roleless <div> is prohibited by ARIA and dropped by the browser, so this sentence -
          // the one that says WHAT the row of faces is - reached nobody. The roles also give the
          // Avatars' own names (each renders `aria-label={name}`) a role that may carry them,
          // instead of a second bare span.
          <div
            className="settled-chips"
            role="list"
            aria-label="Участники, рассчитавшиеся между собой"
          >
            {payers.map((p) => (
              // Ф1: the hand-rolled <span class="avatar payer"> became the real primitive, so
              // these get their duet colour like every other avatar. The overlap separator and
              // the payer ring are box-shadows in the CSS and still draw over the gradient.
              <Avatar key={p.id} role="listitem" payer name={p.name} personId={p.id} />
            ))}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

export default AllSettled;
