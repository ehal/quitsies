// payerBalance.test.ts — the executable spec for the «резиновый» primary payer (Ф2 §7, паттерн 13).
//
// The brief's mandate: «Авто-баланс: ввод соплательщика пересчитывает основного; кламп; заморозка
// после ручной правки; «Выровнять» работает». Four behaviours, all pure, all in INTEGER MINOR
// UNITS — never float — parsed by the one parser (`toMinorUnits`, tally.ts). The server re-validates
// every payer amount on submit; these numbers only drive the field UI.
//
// The Ш5 fixture runs through the whole file: bill €186.40, Женя primary (auto), Толя co-payer
// €86.40 → Женя becomes €100.00 with no interaction. The frozen variant of the same artboard has a
// hand-typed €90.00 primary → «оплачено €176.40 из €186.40 · осталось €10.00» + «Выровнять».
//
// Two things the artboards do NOT show, pinned at the bottom of this file: a co-payer is clamped
// against the total that stood WHEN IT WAS TYPED, so a total corrected downward afterwards puts an
// unfrozen, never-hand-edited form into «превышение» (`reconcileCoPayers`), and the «Выровнять»
// affordance therefore belongs to any unreconciled bill, not only a frozen one (`shouldOfferLevelUp`).
//
// The affordance and the ACTION are pinned together, as a property over a generated sweep: wherever
// `shouldOfferLevelUp` is true, `levelUp` lands on «сходится». That is the guarantee «Выровнять»
// needs, and it does NOT hold for §7's «дополняет основного до чека» read literally — the last block
// of this file counts the states where the primary-only action leaves the counter red.

import { describe, expect, it } from "vitest";

import {
  autoPrimaryMinor,
  clampCoPayerAmount,
  clampCoPayerMinor,
  counterState,
  counterStateFor,
  levelUp,
  paidForState,
  primaryClaimMinor,
  reconcileCoPayers,
  resolvePrimaryMinor,
  shouldOfferLevelUp,
  totalPaidMinor,
} from "./payerBalance";
import { toMinorUnits } from "./tally";

const MINOR = 2; // EUR — two minor units (cents). Data-driven elsewhere; fixed here for the spec.

// The Ш5 artboard, in the units the module speaks.
const BILL = toMinorUnits("186.40", MINOR); // 18640
const TOLYA = toMinorUnits("86.40", MINOR); // 8640

// `counterState` takes the payer rows' Σ TOGETHER WITH their validity (a `PaidTotal`), never a bare
// number — that is what stops a caller from classifying a sum whose rows nobody vetted. Where a case
// below is about the arithmetic alone, this builds the object from one already-vetted amount.
const paidOf = (minor: number) => totalPaidMinor(minor, []);

describe("autoPrimaryMinor — the elastic primary (Ш5)", () => {
  it("gives the primary the whole remainder: Толя 86.40 on a 186.40 bill → Женя 100.00", () => {
    // The headline of §7: the co-payer's amount is subtracted from the primary automatically —
    // «у Жени само 100.00», no interaction on the primary field at all.
    expect(BILL).toBe(18640);
    expect(TOLYA).toBe(8640);
    expect(autoPrimaryMinor(BILL, [TOLYA])).toBe(10000);
  });

  it("with no co-payers the primary holds the whole bill (a single-payer expense needs no taps)", () => {
    expect(autoPrimaryMinor(BILL, [])).toBe(18640);
  });

  it("subtracts EVERY co-payer, not just the last one", () => {
    // 186.40 − 86.40 − 50.00 = 50.00
    expect(autoPrimaryMinor(BILL, [TOLYA, toMinorUnits("50.00", MINOR)])).toBe(5000);
  });

  it("floors at 0 — co-payers over-filling the bill never make the primary negative", () => {
    expect(autoPrimaryMinor(BILL, [toMinorUnits("200.00", MINOR)])).toBe(0);
  });

  it("is 0 while there is no bill yet (empty total, one blank co-payer row)", () => {
    expect(autoPrimaryMinor(toMinorUnits("", MINOR), [toMinorUnits("", MINOR)])).toBe(0);
  });

  it("stays integer-exact on the classic float trap (0.10 + 0.20 against 0.30)", () => {
    // In float, 0.1 + 0.2 = 0.30000000000000004 and the primary would come out at -4e-17.
    const total = toMinorUnits("0.30", MINOR);
    const co = [toMinorUnits("0.10", MINOR), toMinorUnits("0.20", MINOR)];
    expect(autoPrimaryMinor(total, co)).toBe(0);
  });

  it("accumulates a hundred one-cent co-payers without drift", () => {
    const co = Array.from({ length: 100 }, () => toMinorUnits("0.01", MINOR));
    expect(autoPrimaryMinor(toMinorUnits("1.00", MINOR), co)).toBe(0);
  });
});

describe("clampCoPayerMinor — «больше счёта не ввести»", () => {
  it("clamps a co-payer at the bill when it is the only one", () => {
    // Typing 300.00 into a co-payer field on a 186.40 bill lands on 186.40, not 300.00.
    expect(clampCoPayerMinor(toMinorUnits("300.00", MINOR), BILL, [])).toBe(18640);
  });

  it("clamps at the REMAINDER when another co-payer is already present", () => {
    // 186.40 − 50.00 already claimed = 136.40 of headroom for this row.
    const other = [toMinorUnits("50.00", MINOR)];
    expect(clampCoPayerMinor(toMinorUnits("300.00", MINOR), BILL, other)).toBe(13640);
  });

  it("leaves a value inside the remainder untouched", () => {
    expect(clampCoPayerMinor(TOLYA, BILL, [])).toBe(8640);
    expect(clampCoPayerMinor(TOLYA, BILL, [toMinorUnits("50.00", MINOR)])).toBe(8640);
  });

  it("floors a negative raw input at 0", () => {
    expect(clampCoPayerMinor(-500, BILL, [])).toBe(0);
  });

  it("floors at 0 when the other co-payers already consumed the whole bill", () => {
    expect(clampCoPayerMinor(toMinorUnits("10.00", MINOR), BILL, [BILL])).toBe(0);
    // …and even when they OVERSHOT it (headroom would be negative).
    expect(clampCoPayerMinor(toMinorUnits("10.00", MINOR), BILL, [toMinorUnits("200.00", MINOR)])).toBe(0);
  });

  it("clamps everything to 0 while the bill is still empty", () => {
    expect(clampCoPayerMinor(toMinorUnits("40.00", MINOR), 0, [])).toBe(0);
  });

  it("a clamped co-payer leaves exactly 0 for the primary — the two agree by construction", () => {
    const clamped = clampCoPayerMinor(toMinorUnits("300.00", MINOR), BILL, []);
    expect(autoPrimaryMinor(BILL, [clamped])).toBe(0);
    expect(totalPaidMinor(autoPrimaryMinor(BILL, [clamped]), [clamped]).minor).toBe(BILL);
  });
});

describe("clampCoPayerAmount — the typed-string entry point (one parser, no float)", () => {
  it("parses and clamps in one step, accepting a comma decimal separator", () => {
    expect(clampCoPayerAmount("86,40", BILL, [], MINOR)).toBe(8640);
    expect(clampCoPayerAmount("300.00", BILL, [], MINOR)).toBe(18640);
  });

  it("reads a blank field as 0 rather than NaN", () => {
    expect(clampCoPayerAmount("", BILL, [], MINOR)).toBe(0);
    expect(clampCoPayerAmount("   ", BILL, [], MINOR)).toBe(0);
  });

  it("respects data-driven minor units (a 0-minor currency parses whole units)", () => {
    // JPY-like: no cents. A 1000-unit bill clamps a 5000-unit co-payer to 1000.
    expect(clampCoPayerAmount("5000", 1000, [], 0)).toBe(1000);
    expect(clampCoPayerAmount("400", 1000, [], 0)).toBe(400);
  });
});

describe("resolvePrimaryMinor — freezing stops the redistribution", () => {
  it("recomputes the primary while live (the badge reads «авто»)", () => {
    expect(
      resolvePrimaryMinor({
        totalMinor: BILL,
        coPayerMinor: [TOLYA],
        manualPrimaryMinor: 0,
        frozen: false,
      }),
    ).toBe(10000);
  });

  it("keeps the hand-typed value once frozen, even as a co-payer changes (badge «вручную»)", () => {
    // Ш5's frozen card: the user typed 90.00 into the primary. Толя then edits his row — the
    // primary must NOT snap back to the remainder; that divergence is what raises the yellow
    // counter and the «Выровнять» button.
    const manual = toMinorUnits("90.00", MINOR);
    const frozen = { totalMinor: BILL, manualPrimaryMinor: manual, frozen: true };

    expect(resolvePrimaryMinor({ ...frozen, coPayerMinor: [TOLYA] })).toBe(9000);
    expect(resolvePrimaryMinor({ ...frozen, coPayerMinor: [toMinorUnits("20.00", MINOR)] })).toBe(9000);
    expect(resolvePrimaryMinor({ ...frozen, coPayerMinor: [] })).toBe(9000);
  });

  it("editing a CO-PAYER freezes nothing — the same rows unfrozen still redistribute", () => {
    const rows = { totalMinor: BILL, coPayerMinor: [TOLYA], manualPrimaryMinor: 9000 };
    expect(resolvePrimaryMinor({ ...rows, frozen: true })).toBe(9000);
    expect(resolvePrimaryMinor({ ...rows, frozen: false })).toBe(10000);
  });

  it("floors a frozen primary at 0 (a negative can never be displayed)", () => {
    expect(
      resolvePrimaryMinor({
        totalMinor: BILL,
        coPayerMinor: [TOLYA],
        manualPrimaryMinor: -1,
        frozen: true,
      }),
    ).toBe(0);
  });
});

// «Выровнять» is ONE export — `levelUp` — which reconciles the rows and THEN settles the primary.
// The button used to be spelled `levelUpPrimaryMinor`, the literal reading of §7's «дополняет
// основного до чека»; that export is gone, because on a co-payer over-claim the primary is already
// 0 and topping it up changes nothing (the counterexample is pinned at the bottom of this file).
describe("levelUp — «Выровнять», the whole action", () => {
  it("tops the frozen primary up to the bill and reconciles (90.00 → 100.00)", () => {
    const manual = toMinorUnits("90.00", MINOR);

    // Before: frozen at 90.00 with Толя at 86.40 → «оплачено €176.40 из €186.40 · осталось €10.00».
    const paidBefore = totalPaidMinor(manual, [TOLYA]);
    expect(paidBefore.minor).toBe(17640);
    expect(BILL - paidBefore.minor).toBe(1000); // осталось €10.00
    expect(counterState(BILL, paidBefore)).toBe("under");

    // Tap «Выровнять» → the primary is topped up to the bill, and the row un-freezes.
    const levelled = levelUp({
      totalMinor: BILL,
      coPayerMinor: [TOLYA],
      manualPrimaryMinor: manual,
      frozen: true,
    });
    expect(levelled.primaryMinor).toBe(10000);
    // Толя's row fits the bill, so the tap did NOT touch it — and says so.
    expect(levelled.coPayerMinor).toEqual([TOLYA]);
    expect(levelled.coPayersChanged).toBe(false);
    expect(levelled.loweredCoPayers).toEqual([]);
    expect(totalPaidMinor(levelled.primaryMinor, levelled.coPayerMinor).minor).toBe(BILL);
    expect(counterState(BILL, totalPaidMinor(levelled.primaryMinor, levelled.coPayerMinor))).toBe("exact");
  });

  it("pulls an OVER-paying frozen primary back down to the bill too", () => {
    // Frozen at 150.00 with Толя at 86.40 = 236.40 paid on a 186.40 bill.
    const over = toMinorUnits("150.00", MINOR);
    expect(counterState(BILL, totalPaidMinor(over, [TOLYA]))).toBe("over");

    const levelled = levelUp({
      totalMinor: BILL,
      coPayerMinor: [TOLYA],
      manualPrimaryMinor: over,
      frozen: true,
    });
    expect(levelled.primaryMinor).toBe(10000);
    expect(levelled.coPayerMinor).toEqual([TOLYA]);
    expect(counterState(BILL, totalPaidMinor(levelled.primaryMinor, levelled.coPayerMinor))).toBe("exact");
  });

  it("levels to 0 rather than a negative when co-payers already cover the bill exactly", () => {
    const levelled = levelUp({
      totalMinor: BILL,
      coPayerMinor: [BILL],
      manualPrimaryMinor: 9000,
      frozen: true,
    });
    expect(levelled.primaryMinor).toBe(0);
    expect(levelled.coPayerMinor).toEqual([BILL]);
    expect(levelled.coPayersChanged).toBe(false);
  });

  it("RECONCILES THE ROWS FIRST — the case a primary-only «Выровнять» cannot fix", () => {
    // Толя typed 86.40 on a 186.40 bill (legal), then the total was corrected to 50.00. Nothing was
    // hand-edited; the counter is red «превышение» and the primary is ALREADY 0.
    const state = { totalMinor: 5000, coPayerMinor: [TOLYA], manualPrimaryMinor: 0, frozen: false };
    expect(shouldOfferLevelUp(state)).toBe(true);

    // Topping the primary up alone — «дополняет основного до чека», §7 taken literally — answers 0
    // and leaves the form exactly as red as it was. THIS is why the action is one export.
    const primaryOnly = autoPrimaryMinor(5000, [TOLYA]);
    expect(primaryOnly).toBe(0);
    expect(counterState(5000, totalPaidMinor(primaryOnly, [TOLYA]))).toBe("over");
    expect(shouldOfferLevelUp({ ...state, manualPrimaryMinor: primaryOnly })).toBe(true);

    // `levelUp` bounds Толя by the new bill first, then settles the primary over the result.
    const levelled = levelUp(state);
    expect(levelled.coPayerMinor).toEqual([5000]);
    expect(levelled.primaryMinor).toBe(0);
    expect(counterState(5000, totalPaidMinor(levelled.primaryMinor, levelled.coPayerMinor))).toBe("exact");
    // …and it does not do it silently: Толя's row moved 86.40 → 50.00, and F4 can say so.
    expect(levelled.coPayersChanged).toBe(true);
    expect(levelled.loweredCoPayers).toEqual([{ index: 0, fromMinor: TOLYA, toMinor: 5000 }]);
  });

  it("names every row it rewrote when several must yield", () => {
    // total 50.00; rows [86.40, 20.00, 10.00] = 116.40. The last row empties, then the middle, then
    // Толя yields the rest: [5000, 0, 0] — two named people's rows zeroed.
    const levelled = levelUp({
      totalMinor: 5000,
      coPayerMinor: [TOLYA, 2000, 1000],
      manualPrimaryMinor: 0,
      frozen: false,
    });
    expect(levelled.coPayerMinor).toEqual([5000, 0, 0]);
    expect(levelled.primaryMinor).toBe(0);
    expect(levelled.coPayersChanged).toBe(true);
    expect(levelled.loweredCoPayers).toEqual([
      { index: 0, fromMinor: TOLYA, toMinor: 5000 },
      { index: 1, fromMinor: 2000, toMinor: 0 },
      { index: 2, fromMinor: 1000, toMinor: 0 },
    ]);
  });

  it("leaves the un-freezing to the caller, and the state it hands back is stable both ways", () => {
    // F4 writes primaryMinor + coPayerMinor back and sets frozen:false. Whether the flag is cleared
    // or not, the reconciled state no longer offers the button — the tap is not a loop.
    const frozen = {
      totalMinor: BILL,
      coPayerMinor: [TOLYA],
      manualPrimaryMinor: toMinorUnits("90.00", MINOR),
      frozen: true,
    };
    const levelled = levelUp(frozen);
    const applied = {
      totalMinor: BILL,
      coPayerMinor: levelled.coPayerMinor,
      manualPrimaryMinor: levelled.primaryMinor,
    };
    expect(shouldOfferLevelUp({ ...applied, frozen: false })).toBe(false);
    expect(shouldOfferLevelUp({ ...applied, frozen: true })).toBe(false);
  });

  it("is idempotent — tapping «Выровнять» twice changes nothing the second time", () => {
    const state = { totalMinor: 5000, coPayerMinor: [TOLYA, 2000], manualPrimaryMinor: 0, frozen: false };
    const once = levelUp(state);
    const twice = levelUp({
      totalMinor: 5000,
      coPayerMinor: once.coPayerMinor,
      manualPrimaryMinor: once.primaryMinor,
      frozen: false,
    });
    expect(twice.coPayerMinor).toEqual(once.coPayerMinor);
    expect(twice.primaryMinor).toBe(once.primaryMinor);
    // The second tap rewrote nothing, so it has nothing to report.
    expect(twice.coPayersChanged).toBe(false);
    expect(twice.loweredCoPayers).toEqual([]);
  });

  it("does nothing harmful on an empty bill (the button is not offered there anyway)", () => {
    const empty = levelUp({ totalMinor: 0, coPayerMinor: [TOLYA], manualPrimaryMinor: 9000, frozen: true });
    expect(empty.coPayerMinor).toEqual([0]);
    expect(empty.primaryMinor).toBe(0);
    expect(shouldOfferLevelUp({ totalMinor: 0, coPayerMinor: [TOLYA], manualPrimaryMinor: 9000, frozen: true })).toBe(false);
  });
});

describe("totalPaidMinor — Σ of the payer rows", () => {
  it("sums the primary and every co-payer in integer minor units", () => {
    expect(totalPaidMinor(10000, [TOLYA]).minor).toBe(18640);
    expect(totalPaidMinor(0, []).minor).toBe(0);
    expect(totalPaidMinor(toMinorUnits("0.10", MINOR), [toMinorUnits("0.20", MINOR)]).minor).toBe(30);
  });
});

describe("counterState — паттерн 7 (and the audit-15 false green)", () => {
  it("is NEUTRAL at 0 = 0 — «зелёный не загорается на 0=0»", () => {
    // Finding 15 of the design audit: an empty form is not a reconciled bill. This must never
    // report "exact", or the counter paints mint on a form the user has not filled in.
    expect(counterState(0, paidOf(0))).toBe("neutral");
  });

  it("is NEUTRAL for ANY paid amount while the bill total is still empty", () => {
    // A payer row typed before the total must not flash green, amber or red — the copy for this
    // state is «введите сумму счёта», which is exactly the right instruction.
    expect(counterState(0, paidOf(10000))).toBe("neutral");
    expect(counterState(toMinorUnits("", MINOR), paidOf(18640))).toBe("neutral");
  });

  it("is NEUTRAL for a nonsensical negative total rather than reporting «превышение»", () => {
    expect(counterState(-18640, paidOf(0))).toBe("neutral");
  });

  it("is EXACT only when a REAL bill is exactly covered", () => {
    expect(counterState(BILL, paidOf(18640))).toBe("exact");
    expect(counterState(BILL, totalPaidMinor(autoPrimaryMinor(BILL, [TOLYA]), [TOLYA]))).toBe("exact");
    // One cent short of a €0.01 bill is still not exact.
    expect(counterState(1, paidOf(0))).toBe("under");
    expect(counterState(1, paidOf(1))).toBe("exact");
  });

  it("is UNDER when the rows fall short — «осталось €36.40»", () => {
    expect(counterState(BILL, paidOf(toMinorUnits("150.00", MINOR)))).toBe("under");
  });

  it("is OVER when the rows exceed the bill — «превышение €13.60»", () => {
    // Two ways in, NOT one. The obvious one is a manual (frozen) primary. The other is a total
    // edited DOWNWARD after a co-payer was typed: the clamp bounds a row against the total that
    // stood when it was typed, and nothing re-clamps it afterwards — see the unfrozen case below.
    expect(counterState(BILL, paidOf(toMinorUnits("200.00", MINOR)))).toBe("over");
    expect(counterState(BILL, totalPaidMinor(toMinorUnits("150.00", MINOR), [TOLYA]))).toBe("over");
  });

  it("classifies by integer cents, so a one-cent miss is UNDER and not EXACT", () => {
    expect(counterState(BILL, paidOf(18639))).toBe("under");
    expect(counterState(BILL, paidOf(18641))).toBe("over");
  });
});

describe("the auto-balance never produces a false green", () => {
  it("a live (unfrozen) balance on a real bill always reconciles", () => {
    const co = [TOLYA, toMinorUnits("20.00", MINOR)];
    const primary = autoPrimaryMinor(BILL, co);
    expect(counterState(BILL, totalPaidMinor(primary, co))).toBe("exact");
  });

  it("a live balance on an EMPTY bill stays neutral, not exact", () => {
    // Both sides are 0 and they "agree" — the very shape audit 15 flagged.
    const primary = autoPrimaryMinor(0, []);
    expect(primary).toBe(0);
    expect(counterState(0, totalPaidMinor(primary, []))).toBe("neutral");
  });
});

describe("a negative co-payer row is a 0 claim, never extra headroom", () => {
  it("is typeable, not theoretical: «-5» parses to −500 through the one parser", () => {
    // A minus sign is on several Android decimal keyboards and is always pasteable, so F4 building
    // the co-payer array straight from the typed rows can hand this module a negative.
    expect(toMinorUnits("-5", MINOR)).toBe(-500);
    expect(clampCoPayerAmount("-5", BILL, [], MINOR)).toBe(0);
  });

  it("does not widen the ceiling for the NEXT row", () => {
    // The sum used to be signed: this answered 23640 — €50.00 of headroom the bill does not have.
    expect(clampCoPayerMinor(30000, BILL, [-5000])).toBe(18640);
    expect(clampCoPayerMinor(30000, BILL, [TOLYA, -5000])).toBe(10000);
    expect(clampCoPayerAmount("300.00", BILL, [toMinorUnits("-50.00", MINOR)], MINOR)).toBe(18640);
  });

  it("does not inflate the elastic primary above the bill", () => {
    // This rendered €236.40 into the primary field on a €186.40 bill — a payload the server rejects.
    expect(autoPrimaryMinor(BILL, [-5000])).toBe(18640);
    expect(autoPrimaryMinor(BILL, [TOLYA, -5000])).toBe(10000);
    expect(resolvePrimaryMinor({
      totalMinor: BILL,
      coPayerMinor: [-5000],
      manualPrimaryMinor: 0,
      frozen: false,
    })).toBe(18640);
  });

  it("never lowers the paid tally into a false «осталось»", () => {
    // 100.00 primary + 86.40 Толя + a bogus −50.00 row. Summed signed this read 13640 and painted a
    // yellow «осталось €50.00» out of nothing; the claims really do add up to the bill.
    expect(totalPaidMinor(10000, [TOLYA, -5000]).minor).toBe(18640);
  });

  it("…and never RAISES it into a false «сходится» — the mint state is unreachable", () => {
    // The other half of the same rule, and the one flooring alone gets wrong. Floored, those rows
    // add up to the bill EXACTLY, so the counter read "exact" and painted mint on a form that
    // cannot be submitted while a row says «-50.00» (`isValidMoney` refuses it). Audit finding 15's
    // false green, reached from the other side: the counter's one job is to report reconciliation,
    // so it may not report it here.
    const paid = totalPaidMinor(10000, [TOLYA, -5000]);
    expect(paid.minor).toBe(BILL); // the arithmetic still adds up…
    expect(paid.reconcilable).toBe(false); // …but a row had to be floored to make it.
    expect(counterState(BILL, paid)).not.toBe("exact");
    expect(counterState(BILL, paid)).toBe("invalid");
  });

  it("the bogus row is offered a way out, not a dead end — «Выровнять» reconciles it", () => {
    // "invalid" without an affordance would be exactly the red dead end `shouldOfferLevelUp` exists
    // to prevent. levelUp normalises the −50.00 to the 0 claim it always was and says it moved.
    const state = { totalMinor: BILL, coPayerMinor: [TOLYA, -5000], manualPrimaryMinor: 0, frozen: false };
    expect(shouldOfferLevelUp(state)).toBe(true);

    const levelled = levelUp(state);
    expect(levelled.coPayerMinor).toEqual([TOLYA, 0]);
    expect(levelled.coPayersChanged).toBe(true);
    expect(levelled.loweredCoPayers).toEqual([{ index: 1, fromMinor: -5000, toMinor: 0 }]);
    expect(counterState(BILL, totalPaidMinor(levelled.primaryMinor, levelled.coPayerMinor))).toBe("exact");
  });
});

// --------------------------------------------------------------------------- //
// …AND THE SAME RULE FOR THE OTHER FIELD. The block above closed the negative      //
// CO-PAYER; the FROZEN PRIMARY kept the false green for one more round, because   //
// the predicate reached the counter through `resolvePrimaryMinor`, which FLOORS.  //
// A hand-typed «-50.00» primary arrived at `totalPaidMinor` as a 0 — a perfectly  //
// usable claim — so the bill read "exact", went mint and offered no «Выровнять»,  //
// while `computeTally` over the very same rows read "invalid". One screen, two    //
// counters, opposite verdicts, and the one painting mint was the liar.            //
// --------------------------------------------------------------------------- //
describe("a negative FROZEN primary is a 0 claim too — and cannot paint the counter mint", () => {
  // Женя froze the primary and it holds «-50.00»; Толя's row covers the whole €186.40 bill.
  const frozenNegative = {
    totalMinor: BILL,
    coPayerMinor: [BILL],
    manualPrimaryMinor: toMinorUnits("-50.00", MINOR),
    frozen: true,
  };

  it("the DISPLAYED primary is still floored — the field never renders a negative", () => {
    // `resolvePrimaryMinor` is unchanged: it is a display value and 0 is what the field shows.
    expect(resolvePrimaryMinor(frozenNegative)).toBe(0);
    // …but the CLAIM keeps the sign, which is the whole difference.
    expect(primaryClaimMinor(frozenNegative)).toBe(-5000);
  });

  it("the claim is only consulted while frozen — an unfrozen primary is the elastic one", () => {
    expect(primaryClaimMinor({ ...frozenNegative, frozen: false })).toBe(autoPrimaryMinor(BILL, [BILL]));
    expect(primaryClaimMinor({ ...frozenNegative, frozen: false })).toBe(0);
    // And the elastic primary is derived, so it is never negative — the two agree there.
    expect(resolvePrimaryMinor({ ...frozenNegative, frozen: false })).toBe(0);
  });

  it("the Σ is unchanged — flooring still keeps the arithmetic honest", () => {
    // The floored value may still feed the sum; what it may not do is vouch for the bill.
    expect(paidForState(frozenNegative).minor).toBe(BILL);
    expect(paidForState(frozenNegative).minor).toBe(totalPaidMinor(0, [BILL]).minor);
  });

  it("…but the bill is NOT reconcilable, so the counter reads «invalid», never mint", () => {
    expect(paidForState(frozenNegative).reconcilable).toBe(false);
    expect(counterStateFor(frozenNegative)).not.toBe("exact");
    expect(counterStateFor(frozenNegative)).toBe("invalid");
    // The false green, spelled out: built through the DISPLAY value this same bill read "exact".
    expect(counterState(BILL, totalPaidMinor(resolvePrimaryMinor(frozenNegative), [BILL]))).toBe("exact");
  });

  it("«Выровнять» is offered on it, and the tap clears the negative for good", () => {
    expect(shouldOfferLevelUp(frozenNegative)).toBe(true);

    const levelled = levelUp(frozenNegative);
    // The rows already fit the bill, so nothing named is rewritten; the primary is re-derived.
    expect(levelled.coPayerMinor).toEqual([BILL]);
    expect(levelled.coPayersChanged).toBe(false);
    expect(levelled.primaryMinor).toBe(0);
    // F4 writes the pair back and clears the freeze flag — the state then reconciles for real.
    const applied = { ...frozenNegative, coPayerMinor: levelled.coPayerMinor, manualPrimaryMinor: levelled.primaryMinor };
    expect(counterStateFor({ ...applied, frozen: false })).toBe("exact");
    expect(counterStateFor({ ...applied, frozen: true })).toBe("exact");
    expect(shouldOfferLevelUp({ ...applied, frozen: false })).toBe(false);
    expect(shouldOfferLevelUp({ ...applied, frozen: true })).toBe(false);
  });

  it("an unusable amount counts in EITHER field, and in both at once", () => {
    // Co-payer only (the round before this one), primary only, and both together — one rule.
    const coOnly = { totalMinor: BILL, coPayerMinor: [BILL, -5000], manualPrimaryMinor: 0, frozen: true };
    const both = { totalMinor: BILL, coPayerMinor: [BILL, -5000], manualPrimaryMinor: -1, frozen: true };
    for (const s of [frozenNegative, coOnly, both]) {
      expect(counterStateFor(s)).toBe("invalid");
      expect(shouldOfferLevelUp(s)).toBe(true);
    }
    // …and a clean frozen primary on the same rows still reconciles — the rule is not a blanket ban.
    expect(counterStateFor({ totalMinor: BILL, coPayerMinor: [TOLYA], manualPrimaryMinor: 10000, frozen: true }))
      .toBe("exact");
  });

  it("still says nothing on an empty form — «введите сумму счёта» outranks a bogus primary", () => {
    // The 0=0 false green (audit finding 15) is unaffected: no bill, no verdict, no affordance.
    expect(counterStateFor({ ...frozenNegative, totalMinor: 0 })).toBe("neutral");
    expect(shouldOfferLevelUp({ ...frozenNegative, totalMinor: 0 })).toBe(false);
    expect(shouldOfferLevelUp({ ...frozenNegative, totalMinor: -18640 })).toBe(false);
  });
});

describe("reconcileCoPayers — «больше счёта не ввести» re-applied when the TOTAL changes", () => {
  it("changes nothing while the new, smaller total still holds every row", () => {
    expect(reconcileCoPayers(10000, [TOLYA])).toEqual({
      coPayerMinor: [8640],
      changed: false,
      lowered: [],
    });
    expect(reconcileCoPayers(BILL, [TOLYA])).toEqual({
      coPayerMinor: [8640],
      changed: false,
      lowered: [],
    });
    expect(reconcileCoPayers(BILL, [])).toEqual({ coPayerMinor: [], changed: false, lowered: [] });
  });

  it("shrinks the LAST row first, and only as far as it must", () => {
    // 186.40 → 100.00 with Толя 86.40 and a second row of 50.00 (136.40 claimed): the row the user
    // added last gives up the 3640 shortfall (5000 → 1360); Толя's row is untouched.
    expect(reconcileCoPayers(10000, [TOLYA, 5000])).toEqual({
      coPayerMinor: [8640, 1360],
      // …and it SAYS which row it rewrote, so F4 is not left guessing whose amount changed.
      changed: true,
      lowered: [{ index: 1, fromMinor: 5000, toMinor: 1360 }],
    });
  });

  it("empties the last row and walks backwards when one row is not enough", () => {
    // total 5000; rows [8640, 2000, 1000] = 11640 → shortfall 6640. The last row empties, then the
    // middle one, and only then does the first row yield the remaining 3640: 8640 → 5000.
    expect(reconcileCoPayers(5000, [TOLYA, 2000, 1000])).toEqual({
      coPayerMinor: [5000, 0, 0],
      // Two named people's rows zeroed — the loudest thing this module does, and now the loudest
      // thing it reports. In ascending index order, not the reverse order they yielded in.
      changed: true,
      lowered: [
        { index: 0, fromMinor: TOLYA, toMinor: 5000 },
        { index: 1, fromMinor: 2000, toMinor: 0 },
        { index: 2, fromMinor: 1000, toMinor: 0 },
      ],
    });
  });

  it("a total cleared to 0 zeroes every co-payer row", () => {
    expect(reconcileCoPayers(0, [TOLYA, 5000])).toEqual({
      coPayerMinor: [0, 0],
      changed: true,
      lowered: [
        { index: 0, fromMinor: TOLYA, toMinor: 0 },
        { index: 1, fromMinor: 5000, toMinor: 0 },
      ],
    });
  });

  it("normalises a negative row to 0 rather than extra headroom", () => {
    expect(reconcileCoPayers(BILL, [-5000, TOLYA])).toEqual({
      coPayerMinor: [0, 8640],
      // A negative that becomes 0 is money vanishing from a field too — reported like any move.
      changed: true,
      lowered: [{ index: 0, fromMinor: -5000, toMinor: 0 }],
    });
  });

  it("a NaN row is not reported as a move (it never claimed anything)", () => {
    expect(reconcileCoPayers(BILL, [Number.NaN, TOLYA])).toEqual({
      coPayerMinor: [0, 8640],
      changed: false,
      lowered: [],
    });
  });

  it("closes the sequence that turns an untouched «авто» primary red", () => {
    // As typed on Ш5: чек 186.40, Толя 86.40 → Женя auto 100.00, минтовый счётчик.
    expect(counterState(BILL, totalPaidMinor(autoPrimaryMinor(BILL, [TOLYA]), [TOLYA]))).toBe("exact");

    // The user then corrects the total to 50.00. WITHOUT a re-clamp, the co-payer stays at 86.40,
    // the primary nobody hand-edited drops to 0 and the counter turns red «превышение».
    expect(autoPrimaryMinor(5000, [TOLYA])).toBe(0);
    expect(counterState(5000, totalPaidMinor(autoPrimaryMinor(5000, [TOLYA]), [TOLYA]))).toBe("over");

    // WITH it, Толя is bounded by the new bill and the auto-balance reconciles again.
    const { coPayerMinor: rows } = reconcileCoPayers(5000, [TOLYA]);
    expect(rows).toEqual([5000]);
    expect(counterState(5000, totalPaidMinor(autoPrimaryMinor(5000, rows), rows))).toBe("exact");
  });

  it("over every combination: rows fit the new total, no row ever grows, all integers", () => {
    const totals = [0, 1, 5000, 10000, 18640, 30000];
    const rowSets: ReadonlyArray<readonly number[]> = [
      [],
      [TOLYA],
      [TOLYA, 5000],
      [TOLYA, 2000, 1000],
      [-5000, TOLYA],
    ];

    for (const total of totals) {
      for (const rows of rowSets) {
        const result = reconcileCoPayers(total, rows);
        const reconciled = result.coPayerMinor;
        const claimed = reconciled.reduce<number>((acc, row) => acc + row, 0);

        expect(reconciled).toHaveLength(rows.length);
        expect(claimed).toBeLessThanOrEqual(total);
        reconciled.forEach((row, index) => {
          const before = rows[index];
          expect(row).toBeGreaterThanOrEqual(0);
          expect(row).toBeLessThanOrEqual(before > 0 ? before : 0);
          expect(Number.isInteger(row)).toBe(true);
        });

        // THE SIGNAL IS EXACTLY THE TRUTH — `changed` iff something really differs from the input,
        // and `lowered` names precisely those rows with their real before/after values.
        const moved = rows
          .map((before, index) => ({ index, before: Math.trunc(before) }))
          .filter(({ index, before }) => reconciled[index] !== before);
        expect(result.changed).toBe(moved.length > 0);
        expect(result.changed).toBe(result.lowered.length > 0);
        expect(result.lowered).toEqual(
          moved.map(({ index, before }) => ({
            index,
            fromMinor: before,
            toMinor: reconciled[index],
          })),
        );

        // The elastic primary then always makes the form reconcile — no red dead end left behind.
        const state = { totalMinor: total, coPayerMinor: reconciled, manualPrimaryMinor: 0, frozen: false };
        expect(counterState(total, totalPaidMinor(resolvePrimaryMinor(state), reconciled))).toBe(
          total > 0 ? "exact" : "neutral",
        );
      }
    }
  });
});

describe("shouldOfferLevelUp — «Выровнять» belongs to ANY unreconciled bill, frozen or not", () => {
  const state = (over: Partial<Parameters<typeof shouldOfferLevelUp>[0]> = {}) => ({
    totalMinor: BILL,
    coPayerMinor: [TOLYA],
    manualPrimaryMinor: 0,
    frozen: false,
    ...over,
  });

  it("is NOT offered while the live auto-balance reconciles (минтовый счётчик)", () => {
    expect(shouldOfferLevelUp(state())).toBe(false);
    expect(shouldOfferLevelUp(state({ coPayerMinor: [] }))).toBe(false);
  });

  it("IS offered for the frozen Ш5 card — 90.00 typed, «осталось €10.00»", () => {
    const frozen = state({ manualPrimaryMinor: toMinorUnits("90.00", MINOR), frozen: true });
    expect(counterState(BILL, totalPaidMinor(resolvePrimaryMinor(frozen), [TOLYA]))).toBe("under");
    expect(shouldOfferLevelUp(frozen)).toBe(true);
  });

  it("IS offered for a frozen OVER-payment as well as a frozen shortfall", () => {
    const frozen = state({ manualPrimaryMinor: toMinorUnits("150.00", MINOR), frozen: true });
    expect(counterState(BILL, totalPaidMinor(resolvePrimaryMinor(frozen), [TOLYA]))).toBe("over");
    expect(shouldOfferLevelUp(frozen)).toBe(true);
  });

  it("IS offered on an UNFROZEN «превышение» — the case паттерн 13 never shows", () => {
    // Толя 86.40 typed on a 186.40 bill (legal), then the total corrected to 50.00. NOTHING was
    // hand-edited: the primary still carries the dashed border and the «авто» badge, and the counter
    // is red. Gating the affordance on `frozen` leaves this user with no one-tap way out.
    const unfrozenOver = state({ totalMinor: 5000 });
    expect(unfrozenOver.frozen).toBe(false);
    expect(resolvePrimaryMinor(unfrozenOver)).toBe(0);
    expect(counterState(5000, totalPaidMinor(0, [TOLYA]))).toBe("over");
    expect(shouldOfferLevelUp(unfrozenOver)).toBe(true);
  });

  it("is NOT offered while there is no bill yet — that state reads «введите сумму счёта»", () => {
    expect(shouldOfferLevelUp(state({ totalMinor: 0 }))).toBe(false);
    expect(shouldOfferLevelUp(state({ totalMinor: 0, manualPrimaryMinor: 9000, frozen: true }))).toBe(false);
    expect(shouldOfferLevelUp(state({ totalMinor: -18640 }))).toBe(false);
  });

  it("is never a dead end: acting on the affordance always lands on «сходится»", () => {
    // Frozen shortfall → «Выровнять» tops the primary up; F4 then un-freezes.
    const frozen = state({ manualPrimaryMinor: toMinorUnits("90.00", MINOR), frozen: true });
    expect(shouldOfferLevelUp(frozen)).toBe(true);
    const levelled = levelUp(frozen);
    expect(counterState(BILL, totalPaidMinor(levelled.primaryMinor, levelled.coPayerMinor))).toBe("exact");
    expect(shouldOfferLevelUp({
      ...frozen,
      coPayerMinor: levelled.coPayerMinor,
      manualPrimaryMinor: levelled.primaryMinor,
      frozen: false,
    })).toBe(false);

    // Unfrozen over-claim → topping up a primary that is ALREADY 0 cannot fix it. `levelUp` runs
    // the rows through `reconcileCoPayers` first, which is the whole reason it is one export.
    const unfrozenOver = state({ totalMinor: 5000 });
    expect(autoPrimaryMinor(5000, [TOLYA])).toBe(0);
    expect(shouldOfferLevelUp({ ...unfrozenOver, manualPrimaryMinor: autoPrimaryMinor(5000, [TOLYA]) })).toBe(true);
    const over = levelUp(unfrozenOver);
    expect(counterState(5000, totalPaidMinor(over.primaryMinor, over.coPayerMinor))).toBe("exact");
    expect(shouldOfferLevelUp({
      ...unfrozenOver,
      coPayerMinor: over.coPayerMinor,
      manualPrimaryMinor: over.primaryMinor,
    })).toBe(false);
  });

  // ------------------------------------------------------------------------- //
  // THE PROPERTY, over a wide generated sweep rather than a handful of examples:
  //   shouldOfferLevelUp(s) === true  ⟹  levelUp(s) lands on counterState "exact".
  //
  // This is the whole point of `levelUp` existing. The affordance was widened to any unreconciled
  // bill (frozen or not) without widening the ACTION, and the primary-only action — §7's «дополняет
  // основного до чека» read literally — cannot fix a co-payer over-claim, because the primary is
  // already 0. The sweep below counts those states rather than trusting prose about them.
  // ------------------------------------------------------------------------- //
  describe("the property: whenever «Выровнять» is offered, levelUp reconciles", () => {
    const TOTALS = [
      -18640, 0, 1, 2, 99, 100, 1000, 2440, 3000, 5000, 7840, 8639, 8640, 8641,
      10000, 13640, 18639, 18640, 18641, 20000, 30000, 100000,
    ];
    const ROW_SETS: ReadonlyArray<readonly number[]> = [
      [],
      [0],
      [1],
      [TOLYA],
      [BILL],
      [TOLYA, 5000],
      [TOLYA, 2000, 1000],
      [-5000, TOLYA],
      [BILL, BILL],
      [TOLYA, TOLYA, TOLYA],
    ];
    const MANUALS = [-1, 0, 1, 9000, 15000, BILL];

    const everyState = () => {
      const states: Array<Parameters<typeof shouldOfferLevelUp>[0]> = [];
      for (const totalMinor of TOTALS) {
        for (const coPayerMinor of ROW_SETS) {
          for (const manualPrimaryMinor of MANUALS) {
            for (const frozen of [false, true]) {
              states.push({ totalMinor, coPayerMinor, manualPrimaryMinor, frozen });
            }
          }
        }
      }
      return states;
    };

    it("the sweep actually reaches the state under test (offered, and offered while unfrozen)", () => {
      const all = everyState();
      const offered = all.filter(shouldOfferLevelUp);
      // The exact size of the sweep, pinned — `levelUp`'s docblock quotes these numbers, so a
      // change to the dimensions above must be reflected there too.
      expect(all).toHaveLength(2640); // 22 totals × 10 row-sets × 6 manual primaries × 2 flags
      // 1836, and the two corrections that got it there are worth keeping apart:
      //   1769 → 1832 when a floored negative CO-PAYER row stopped reading "exact" (the [-5000,
      //          TOLYA] row-set now reports "invalid" wherever its claims happen to add up);
      //   1832 → 1836 when the same rule reached the FROZEN PRIMARY. Those four are exactly the
      //          states where MANUALS' −1 is frozen and the rows already cover the bill
      //          (total 1/[1], 8640/[TOLYA], 13640/[TOLYA, 5000], 18640/[BILL]) — a mint
      //          «сходится» on a bill `computeTally` calls "invalid" and submit refuses.
      // An unreconciled bill is exactly what the affordance is for, in either field.
      expect(offered).toHaveLength(1836);
      // …including the case паттерн 13 never shows: an unfrozen bill that does not reconcile.
      expect(offered.filter((s) => !s.frozen).length).toBeGreaterThan(0);
      // …and the four above: frozen, a negative primary, CLEAN rows, and those rows adding up to
      // the bill exactly. The clean-rows clause is what makes it the PRIMARY's doing — [-5000,
      // TOLYA] at total 8640 fits the rest of the shape but was already offered a round ago.
      const frozenNegativeAddingUp = offered.filter(
        (s) =>
          s.frozen &&
          s.manualPrimaryMinor < 0 &&
          s.coPayerMinor.every((row) => row >= 0) &&
          s.coPayerMinor.reduce<number>((acc, row) => acc + row, 0) === s.totalMinor,
      );
      expect(frozenNegativeAddingUp).toHaveLength(4);
      for (const s of frozenNegativeAddingUp) expect(counterStateFor(s)).toBe("invalid");
    });

    // THE PROPERTY IS BOUNDED TO SAFE INTEGERS, and the two tests after it say why that bound is
    // written down rather than assumed: every state in this sweep is inside it, and outside it the
    // property genuinely fails. It is not a hedge about the algorithm — past
    // Number.MAX_SAFE_INTEGER a JavaScript number is no longer exact, so a money value that far out
    // is already outside what this module can represent.
    it("the sweep stays inside the bound the property claims — every number is a safe integer", () => {
      for (const s of everyState()) {
        expect(Number.isSafeInteger(s.totalMinor)).toBe(true);
        expect(Number.isSafeInteger(s.manualPrimaryMinor)).toBe(true);
        for (const row of s.coPayerMinor) expect(Number.isSafeInteger(row)).toBe(true);
      }
    });

    it("levelUp lands on «сходится» in EVERY offered SAFE-INTEGER state, without exception", () => {
      for (const s of everyState()) {
        if (!shouldOfferLevelUp(s)) continue;

        const levelled = levelUp(s);
        const paid = totalPaidMinor(levelled.primaryMinor, levelled.coPayerMinor);
        expect(counterState(s.totalMinor, paid)).toBe("exact");
        // Σ rows + primary is the bill EXACTLY — integer-exact, not "close enough".
        expect(paid.minor).toBe(s.totalMinor);
      }
    });

    it("BEYOND that bound it does not, which is why the bound is stated and not assumed", () => {
      // 2^53 + 2 — the first even integer past MAX_SAFE_INTEGER (9007199254740991). One co-payer
      // holds a single minor unit, so the primary would have to be 9007199254740993, and that
      // number does not exist in a JavaScript double: it rounds back to 9007199254740992 and the
      // bill lands one unit short. Nothing here is wrong with the algorithm — the value simply
      // cannot be represented, which is also why there is NO runtime guard for it: a check that can
      // only fire on a €90 071 992 547 409.94 restaurant bill is dead code pretending to be safety.
      const state = {
        totalMinor: Number.MAX_SAFE_INTEGER + 3,
        coPayerMinor: [1],
        manualPrimaryMinor: 0,
        frozen: false,
      };
      expect(state.totalMinor).toBe(9007199254740994);
      expect(Number.isSafeInteger(state.totalMinor)).toBe(false);

      // The affordance IS offered here…
      expect(shouldOfferLevelUp(state)).toBe(true);
      // …and the action does not reconcile it: the property holds only inside the bound.
      const levelled = levelUp(state);
      const paid = totalPaidMinor(levelled.primaryMinor, levelled.coPayerMinor);
      expect(counterState(state.totalMinor, paid)).toBe("under");
      expect(paid.minor).not.toBe(state.totalMinor);
    });

    it("and the affordance goes away afterwards — the tap is not a loop", () => {
      for (const s of everyState()) {
        if (!shouldOfferLevelUp(s)) continue;

        const levelled = levelUp(s);
        const applied = {
          totalMinor: s.totalMinor,
          coPayerMinor: levelled.coPayerMinor,
          manualPrimaryMinor: levelled.primaryMinor,
        };
        // Whether or not F4 clears the freeze flag, the reconciled state no longer offers it.
        expect(shouldOfferLevelUp({ ...applied, frozen: false })).toBe(false);
        expect(shouldOfferLevelUp({ ...applied, frozen: true })).toBe(false);
      }
    });

    it("every value it returns is a non-negative integer, no row above what it claimed", () => {
      for (const s of everyState()) {
        const levelled = levelUp(s);
        expect(Number.isInteger(levelled.primaryMinor)).toBe(true);
        expect(levelled.primaryMinor).toBeGreaterThanOrEqual(0);
        expect(levelled.coPayerMinor).toHaveLength(s.coPayerMinor.length);
        levelled.coPayerMinor.forEach((row, index) => {
          const before = s.coPayerMinor[index];
          expect(Number.isInteger(row)).toBe(true);
          expect(row).toBeGreaterThanOrEqual(0);
          expect(row).toBeLessThanOrEqual(before > 0 ? before : 0);
        });
      }
    });

    it("the primary-only action — §7 read literally — leaves a large share of them RED", () => {
      // This is the defect, counted rather than described. If this number is ever 0, the whole
      // reason `levelUp` reconciles the rows first has evaporated and this file should be revisited.
      const offered = everyState().filter(shouldOfferLevelUp);
      const stillBroken = offered.filter((s) => {
        // «дополняет основного до чека» and nothing else: the rows stay exactly as they are.
        const primaryOnly = autoPrimaryMinor(s.totalMinor, s.coPayerMinor);
        return counterState(s.totalMinor, totalPaidMinor(primaryOnly, s.coPayerMinor)) !== "exact";
      });

      // 1296 of the 1836 offered states — 71%. Pinned, because `levelUp`'s docblock cites it as the
      // reason the action reconciles the rows first. If this ever reaches 0, revisit that docblock.
      expect(stillBroken).toHaveLength(1296);
      expect(Math.round((stillBroken.length / offered.length) * 100)).toBe(71);
      // Every single one of them is a ROW the primary cannot answer for: either a co-payer
      // over-claim with the primary already at 0 (topping up 0 changes nothing), or a row that is
      // not a usable amount at all (the counter stays "invalid" however the primary is set, because
      // the bogus row is still on screen). Both are fixed by reconciling the ROWS — which is what
      // «дополняет основного до чека», read literally, never does.
      for (const s of stillBroken) {
        const unusableRow = s.coPayerMinor.some((row) => row < 0);
        expect(unusableRow || autoPrimaryMinor(s.totalMinor, s.coPayerMinor) === 0).toBe(true);
        // …and `levelUp` fixes each one anyway.
        const levelled = levelUp(s);
        expect(counterState(s.totalMinor, totalPaidMinor(levelled.primaryMinor, levelled.coPayerMinor))).toBe("exact");
      }
    });
  });
});
