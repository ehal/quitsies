// ShoppingComposition.tsx — «Что купили» on the expense card (Ф5 Л5).
//
// The rows that went through the till, attached to the bill they became. The design calls it
// «вложение-доверие, аналог чека»: it answers "what was this €64.30?" without OCR, without a
// photo, and without anyone having to remember. The list that produced it is named and linked,
// and it says «архив» because that list is now a record rather than something to shop from.
//
// Alcohol rows carry the amber tint the whole app uses for the alcohol layer, which is also the
// visual answer to "why did two people pay more on this bill".
//
// NO MONEY. A composition chip is a name and a quantity; the amounts on this card come from the
// server's breakdown, above.

import { Link } from "react-router-dom";

import { itemsWord } from "../../lib/plural";

export interface ShoppingCompositionData {
  list: number;
  list_name: string;
  state: string;
  items: { id: number; title: string; qty_text: string; is_alcohol: boolean }[];
}

export interface ShoppingCompositionProps {
  shopping: ShoppingCompositionData;
  tripId: number;
}

export function ShoppingComposition({ shopping, tripId }: ShoppingCompositionProps) {
  // An expense whose list has no rows left has nothing to show, and a section header over an
  // empty box is the Ф0 finding about sections with nothing to say.
  if (shopping.items.length === 0) return null;

  return (
    <section className="shop-composition-block">
      <div className="section-label">
        <h2 className="t-heading">Что купили</h2>
        <span className="t-caption">
          из списка{" "}
          <Link to={`/trips/${tripId}/shopping/${shopping.list}`}>«{shopping.list_name}»</Link>
          {shopping.state === "archived" ? " · архив" : ""}
        </span>
      </div>
      <div className="card">
        {/* `role="list"` is what makes the count audible. The chips ARE a list, and a bare <div>
            has role `generic` - which ARIA forbids from carrying `aria-label`, so the count used
            to be dropped by the browser before any screen reader saw it. Naming the role costs no
            markup and no CSS (both selectors are class-based) and buys the label back, plus the
            "N items" a list announces for free. */}
        <div
          className="shop-composition"
          role="list"
          aria-label={`${shopping.items.length} ${itemsWord(shopping.items.length)}`}
        >
          {shopping.items.map((item) => (
            <span
              key={item.id}
              role="listitem"
              className={`shop-chip${item.is_alcohol ? " is-alcohol" : ""}`}
            >
              {item.title}
              {item.qty_text ? ` ${item.qty_text}` : ""}
              {item.is_alcohol ? " · алко" : ""}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

export default ShoppingComposition;
