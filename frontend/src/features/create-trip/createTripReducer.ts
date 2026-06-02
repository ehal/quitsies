// createTripReducer.ts — the guided-setup draft reducer + two pure selectors. PRESENTATION state
// only (the participant/overlay builder); it holds NO money and does NO money arithmetic — payer
// grouping is STRUCTURAL (who rolls up to whom), not monetary (create-trip.md "No money on this
// screen").
//
// THE OVERLAY IS AN INDEX. The real POST /api/trips/setup/ contract (TripSetupSerializer /
// _SetupParticipantField) takes `settled_by_index` — an INDEX into the participants array — NOT a
// person id (persons don't exist until the server creates them). So the draft stores `settledByIndex`
// and the load-bearing logic is keeping that index valid as the list mutates:
//   - null            → a payer node (self-settling).
//   - a number i      → this participant rolls up to participants[i]; i is never this row's OWN index
//                       (a self-pointer is rejected → null), and stays in range across add/remove.
//   - removeParticipant SHIFTS indices: pointers AT the removed row revert to null (self-settling);
//     pointers ABOVE the removed row decrement by one. Never left dangling / out of range.
//
// Dropped vs the mockup (constraints): there are NO date fields and NO invite/account flag — the
// setup endpoint creates ONLY managed (login-less) persons with display_name + settled_by_index
// (CR-03; the registered-user invite clause is deferred). toPayload emits exactly the setup body.

import type { SetupParticipant } from "../../api/trips";

// --------------------------------------------------------------------------- //
// State                                                                        //
// --------------------------------------------------------------------------- //

/** One participant row in the draft. `tempId` is a stable client key (never sent to the server). */
export interface DraftParticipant {
  /** Stable client-only React key; NOT part of the setup payload. */
  tempId: string;
  /** The managed person's display name. */
  display_name: string;
  /** Index into `participants` of the payer this rolls up to; null = self-settling (a payer node). */
  settledByIndex: number | null;
}

/** The full create-trip draft. */
export interface CreateTripState {
  name: string;
  /** ISO-4217 code; defaults to EUR. */
  currency: string;
  participants: DraftParticipant[];
}

/** A structural payer node + the participants that roll up to it (names only — NO money). */
export interface PayerGroup {
  payer: DraftParticipant;
  dependents: DraftParticipant[];
}

// --------------------------------------------------------------------------- //
// Actions                                                                      //
// --------------------------------------------------------------------------- //
export type CreateTripAction =
  | { type: "setName"; name: string }
  | { type: "setCurrency"; currency: string }
  | { type: "addParticipant" }
  | { type: "removeParticipant"; index: number }
  | { type: "setParticipantName"; index: number; name: string }
  | { type: "setParticipantPayer"; index: number; settledByIndex: number | null };

// --------------------------------------------------------------------------- //
// Initial state                                                                //
// --------------------------------------------------------------------------- //

let tempSeq = 0;
/** Mint a process-unique temp id for a fresh participant row. */
function nextTempId(): string {
  tempSeq += 1;
  return `p${tempSeq}`;
}

function blankParticipant(): DraftParticipant {
  return { tempId: nextTempId(), display_name: "", settledByIndex: null };
}

/** A blank draft: EUR + two empty self-settling rows (a sensible starting point for a couple/group). */
export function initialCreateTripState(): CreateTripState {
  return {
    name: "",
    currency: "EUR",
    participants: [blankParticipant(), blankParticipant()],
  };
}

// --------------------------------------------------------------------------- //
// Reducer                                                                      //
// --------------------------------------------------------------------------- //
export function createTripReducer(
  state: CreateTripState,
  action: CreateTripAction,
): CreateTripState {
  switch (action.type) {
    case "setName":
      return { ...state, name: action.name };

    case "setCurrency":
      return { ...state, currency: action.currency };

    case "addParticipant":
      return {
        ...state,
        participants: [...state.participants, blankParticipant()],
      };

    case "setParticipantName": {
      const participants = state.participants.map((p, i) =>
        i === action.index ? { ...p, display_name: action.name } : p,
      );
      return { ...state, participants };
    }

    case "setParticipantPayer": {
      const { index, settledByIndex } = action;
      // A self-pointer is meaningless (self-settling is null), the target must be in range, AND the
      // target must itself be a PAYER NODE (self-settling). FEAT-2: you can only roll up to a real
      // payer — rolling up to a dependent would build a 2-level chain the single-level server model
      // rejects (and the live preview can no longer represent it).
      const valid =
        settledByIndex !== null &&
        settledByIndex !== index &&
        settledByIndex >= 0 &&
        settledByIndex < state.participants.length &&
        state.participants[settledByIndex].settledByIndex === null;
      const next = valid ? settledByIndex : null;
      const participants = state.participants.map((p, i) => {
        if (i === index) return { ...p, settledByIndex: next };
        // FEAT-2: when THIS row becomes a dependent (next !== null), any OTHER row that pointed AT
        // it must revert to self-settling — otherwise that dependent is orphaned (it vanishes from
        // <PayerPreview> and toPayload emits a chained settled_by_index that 400s server-side, with
        // the offending row no longer visible). Mirrors removeParticipant's dangling-pointer fix.
        if (next !== null && p.settledByIndex === index) return { ...p, settledByIndex: null };
        return p;
      });
      return { ...state, participants };
    }

    case "removeParticipant": {
      const r = action.index;
      if (r < 0 || r >= state.participants.length) return state;

      const participants = state.participants
        .filter((_, i) => i !== r)
        .map((p) => {
          if (p.settledByIndex === null) return p;
          if (p.settledByIndex === r) {
            // Pointed AT the removed payer → revert to self-settling (never dangle).
            return { ...p, settledByIndex: null };
          }
          if (p.settledByIndex > r) {
            // Pointed ABOVE the removed row → shift the index down by one.
            return { ...p, settledByIndex: p.settledByIndex - 1 };
          }
          return p;
        });
      return { ...state, participants };
    }

    default:
      return state;
  }
}

// --------------------------------------------------------------------------- //
// Selectors (pure; memoize at the call site if needed) — NO money              //
// --------------------------------------------------------------------------- //

/**
 * Derive the structural payer grouping: each payer node (settledByIndex === null) and the
 * participants that roll up to it. Order follows the participants array (payers in declaration
 * order, dependents in their declaration order). NAMES ONLY — there is no amount here.
 */
export function payerGrouping(state: CreateTripState): PayerGroup[] {
  const { participants } = state;
  const groups: PayerGroup[] = [];

  participants.forEach((p, i) => {
    if (p.settledByIndex === null) {
      groups.push({
        payer: p,
        dependents: participants.filter((d) => d.settledByIndex === i),
      });
    }
  });

  return groups;
}

/** The exact POST /api/trips/setup/ body. */
export interface TripSetupPayload {
  name: string;
  currency: string;
  participants: SetupParticipant[];
}

/**
 * Map the draft to EXACTLY the setup payload: {name, currency, participants:[{display_name,
 * settled_by_index?}]}. Names are trimmed; `settled_by_index` is OMITTED for a self-settling row
 * (rather than sent as null) so the body carries only meaningful overlay edges. No tempId, no
 * camelCase, and no account/date/overlay-alias keys — those never reach the wire.
 */
export function toPayload(state: CreateTripState): TripSetupPayload {
  return {
    name: state.name.trim(),
    currency: state.currency,
    participants: state.participants.map((p) => {
      const participant: SetupParticipant = { display_name: p.display_name.trim() };
      if (p.settledByIndex !== null) {
        participant.settled_by_index = p.settledByIndex;
      }
      return participant;
    }),
  };
}

/**
 * Like {@link toPayload} but DROPS blank-name participant rows and RE-INDEXES the overlay so the
 * remaining `settled_by_index` values still point at the right kept rows (FE-CREATE-TRIP-1).
 *
 * The initial draft seeds two blank rows and «Добавить человека» appends a fresh blank row, so a
 * user who fills only some rows would otherwise send `display_name:""` rows that the server rejects
 * (`Display name must not be blank.`) — surfacing as the literal "[object Object]" from the many=True
 * nested 400. Stripping them here makes the happy path submit only real people. A `settled_by_index`
 * that pointed at a DROPPED row becomes self-settling (omitted); a self-pointer after re-indexing is
 * likewise omitted (defensive). The submit guard still rejects an all-blank draft before this runs.
 */
export function toPayloadNamed(state: CreateTripState): TripSetupPayload {
  const keptOldIndices: number[] = [];
  state.participants.forEach((p, i) => {
    if (p.display_name.trim().length > 0) keptOldIndices.push(i);
  });
  const oldToNew = new Map<number, number>();
  keptOldIndices.forEach((oldIdx, newIdx) => oldToNew.set(oldIdx, newIdx));

  const participants: SetupParticipant[] = keptOldIndices.map((oldIdx) => {
    const p = state.participants[oldIdx];
    const out: SetupParticipant = { display_name: p.display_name.trim() };
    if (p.settledByIndex !== null) {
      const mappedTarget = oldToNew.get(p.settledByIndex);
      const mappedSelf = oldToNew.get(oldIdx);
      // Keep the edge only if its target survived AND is not this row itself after re-indexing.
      if (mappedTarget !== undefined && mappedTarget !== mappedSelf) {
        out.settled_by_index = mappedTarget;
      }
    }
    return out;
  });

  return { name: state.name.trim(), currency: state.currency, participants };
}
