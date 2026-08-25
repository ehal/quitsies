// StayPanel.tsx — the three facts a booked roof carries that a booked boat does not (Ф6, Ж2).
//
// The address you have to get to, the listing you booked it from, and the deposit that is sitting
// with the landlord. They are grouped in one card rather than folded into the booking panel above
// because they answer a different question: the booking panel is about MONEY OWED, this is about
// THE PLACE — and on the morning you are trying to find the door, the last thing you want is the
// address three scrolls under a payment history.
//
// THE DEPOSIT IS NOT MONEY IN THE LEDGER. It is not part of the expense total, it is not split,
// and «вернули» moves no balance — it records that the landlord gave it back. Saying that out loud
// on the row («не делится · вернут при выезде») is the whole reason the line exists: a €200 figure
// on an expense card that ISN'T in anyone's share is exactly the sort of thing that starts an
// argument if it is not labelled.

import type { BookingT, PersonT } from "../../api/dto";
import { Button, Icon, Money } from "../../components";
import { formatDayCompact, localDayOf } from "../../lib/dates";
import { listingHref, listingLabel, mapsHref } from "../../lib/places";

export interface StayPanelProps {
  booking: BookingT;
  persons: PersonT[];
  currency: string;
  minorUnits: number;
  /** Mark the deposit returned. Absent while the expense is soft-deleted or already returned. */
  onReturnDeposit?: () => void;
  returning?: boolean;
}

export function StayPanel({
  booking,
  persons,
  currency,
  minorUnits,
  onReturnDeposit,
  returning,
}: StayPanelProps) {
  const maps = mapsHref(booking.address);
  const listing = listingHref(booking.listing_url);
  const deposit = booking.deposit;
  const holder = deposit?.holder != null ? persons.find((p) => p.id === deposit.holder) : undefined;
  // WHO SAID IT CAME BACK — the twin of BookingPanel's `recordedBySuffix`, and gated the same way.
  // «Вернули» is open to any member and moves no balance, so the one thing the row cannot afford is
  // to assert a return with nobody's name on it.
  //
  // SAME TWO-ID-SPACE TRAP: `deposit.holder` is a PERSON id, `returned_by.user` an ACCOUNT id. The
  // bridge is `Person.user`, nullable — a managed participant holds no login, so they can never BE
  // the account that filed the claim, and the name therefore shows: someone with a login did it for
  // them. Silent when the holder claimed their own deposit («Толя · вернули 25 авг» needs no
  // «отметил Толя» under it), when the row predates the column, or when the server could put no
  // name to the actor — an id («отметил #42») tells the group nothing they can act on.
  const returnedBy = (() => {
    const actor = deposit?.returned_by;
    const name = actor?.name?.trim();
    if (!actor || !name) return null;
    if (holder && holder.user !== null && holder.user === actor.user) return null;
    return name;
  })();

  // Nothing to show for a booking with no place attached (an excursion, or a stay whose optional
  // fields were all left blank) — an empty card with three dividers is worse than no card.
  if (!booking.address && !booking.listing_url && !deposit) return null;

  return (
    <section className="card stay-panel" aria-label="Жильё">
      {booking.address ? (
        <div className="stay-row">
          <Icon name="pin" size={17} className="stay-ico" />
          <span className="stay-text">{booking.address}</span>
          {maps ? (
            <Button
              as="a"
              href={maps}
              target="_blank"
              rel="noreferrer noopener"
              variant="secondary"
              size="sm"
            >
              Маршрут
            </Button>
          ) : null}
        </div>
      ) : null}

      {booking.listing_url ? (
        <div className="stay-row">
          <Icon name="link" size={17} className="stay-ico" />
          {/* An unsafe scheme yields a null href: the text still shows (honest about what was
              entered) but is not clickable. See lib/places.ts. */}
          {listing ? (
            <a className="stay-link" href={listing} target="_blank" rel="noreferrer noopener">
              {listingLabel(booking.listing_url)}
            </a>
          ) : (
            <span className="stay-text">{listingLabel(booking.listing_url)}</span>
          )}
        </div>
      ) : null}

      {deposit ? (
        <div className="stay-row stay-deposit">
          <span className="stay-text">
            Залог <Money value={deposit.amount} currency={currency} minorUnits={minorUnits} />
            {holder ? <span className="stay-holder"> · у {holder.display_name}</span> : null}
          </span>
          {deposit.returned_at ? (
            <span className="stay-note">
              {/* An INSTANT, not a calendar day — see localDayOf. */}
              вернули {formatDayCompact(localDayOf(deposit.returned_at))}
              {returnedBy ? ` · отметил ${returnedBy}` : ""}
            </span>
          ) : (
            <>
              <span className="stay-note">не делится · вернут при выезде</span>
              {onReturnDeposit ? (
                <Button
                  as="button"
                  variant="secondary"
                  size="sm"
                  onClick={onReturnDeposit}
                  disabled={returning}
                >
                  {returning ? "Отмечаем…" : "Вернули"}
                </Button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

export default StayPanel;
