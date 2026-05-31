// TripCard.tsx — one trip in the list grid. A router Link styled as `.card.card-pad.card-link`
// (trips.html L188-212) to `/trips/:id` (the route table redirects /trips/:id → …/balances, so
// tapping a card enters the trip at its balances home). Keyboard-activatable real anchor;
// middle-click opens a new tab.
//
// Reconciliation (trips.md vs the REAL Trip DTO): the design's `.tc-foot` net-position chip (the
// per-card direction/amount) and the `AvatarStack` of members have NO backing fields —
// `GET /api/trips/` returns plain Trip rows {id,name,currency,status,created_at} with no members[]
// and no per-card net (Trip DTO note / FOLLOW-UP-3). So the card does NOT fabricate a money chip
// (that would violate the no-client-math rule) and does NOT render an avatar stack (no member data
// on the list payload, and an N+1 per-card persons fetch is not cheap). It shows the trip name +
// a currency `.tag`. The card carries its own `:focus-visible` ring (TripsPage.module.css) since
// design-system.css only ships focus styling for `.btn`.

import { Link } from "react-router-dom";
import type { TripT } from "../../api/dto";
import { Tag } from "../../components";
import styles from "./TripsPage.module.css";

export interface TripCardProps {
  /** The trip row from `GET /api/trips/` (TripSerializer fields only). */
  trip: TripT;
}

export function TripCard({ trip }: TripCardProps) {
  return (
    <Link
      className={`card card-pad card-link ${styles.tripCard}`}
      to={`/trips/${trip.id}`}
      aria-label={`${trip.name}, ${trip.currency}`}
    >
      <div className="tc-top">
        <div style={{ minWidth: 0 }}>
          <div className="tc-name">{trip.name}</div>
          <div className="tc-meta">
            <Tag>{trip.currency}</Tag>
          </div>
        </div>
      </div>
    </Link>
  );
}

export default TripCard;
