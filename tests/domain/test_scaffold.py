"""Scaffold suite: proves the frozen DTO contract and typed-error contract end-to-end.

These are the Wave-0 behavior assertions for domain/types.py and domain/errors.py
(the interface-first foundation later waves implement against). They exercise:
immutability (frozen), hashability (tuple collections), PayerOverlay.resolve defaulting
to self, the AlcoholMode enum, and DomainValidationError carrying a stable .code with
all seven guard-code constants present.
"""

from dataclasses import FrozenInstanceError
from decimal import Decimal

import pytest
from domain.errors import (
    ALCOHOL_EXCEEDS_TOTAL,
    ALCOHOL_REQUIRES_DRINKER,
    FOOD_REQUIRES_EATER,
    NEGATIVE_TOTAL,
    NO_PARTICIPANTS,
    OVERLAY_DUPLICATE_PERSON,
    PAYMENT_AMOUNT_NOT_POSITIVE,
    PAYMENTS_SUM_MISMATCH,
    DomainValidationError,
)
from domain.types import (
    AlcoholLineInput,
    AlcoholMode,
    Edge,
    ExpenseInput,
    ParticipationInput,
    PayerOverlay,
    PaymentInput,
)

from domain import errors as errmod


def _make_expense() -> ExpenseInput:
    return ExpenseInput(
        total_minor=25000,
        is_food=True,
        participations=(
            ParticipationInput(person_id=1, ate=True, drank=False),
            ParticipationInput(person_id=2, ate=True, drank=False),
        ),
        alcohol_lines=(),
        payments=(PaymentInput(payer_person_id=1, amount_minor=25000),),
    )


class TestDTOsImportableAndFrozen:
    def test_all_dtos_importable(self) -> None:
        # Importing at module top-level already proves importability; touch each.
        assert ParticipationInput(person_id=1, ate=True, drank=True).person_id == 1
        assert AlcoholLineInput(
            mode=AlcoholMode.BY_VOLUME, unit_price_minor=1333, qty=Decimal("1.5")
        ).qty == Decimal("1.5")
        assert PaymentInput(payer_person_id=1, amount_minor=10).amount_minor == 10
        assert Edge(debtor_payer_id=1, creditor_payer_id=2, amount_minor=3).amount_minor == 3
        assert _make_expense().total_minor == 25000

    @pytest.mark.parametrize(
        "instance, field, value",
        [
            (ParticipationInput(1, True, False), "ate", False),
            (AlcoholLineInput(AlcoholMode.BY_ITEM, 100, Decimal("2")), "unit_price_minor", 5),
            (PaymentInput(1, 100), "amount_minor", 5),
            (Edge(1, 2, 3), "amount_minor", 5),
            (PayerOverlay(((2, 1),)), "settled_by", ()),
        ],
    )
    def test_dtos_are_frozen(self, instance: object, field: str, value: object) -> None:
        with pytest.raises(FrozenInstanceError):
            setattr(instance, field, value)

    def test_expense_input_is_frozen(self) -> None:
        expense = _make_expense()
        with pytest.raises(FrozenInstanceError):
            expense.total_minor = 0  # type: ignore[misc]

    def test_dtos_are_hashable(self) -> None:
        # tuple collections (not list) keep frozen dataclasses hashable.
        assert isinstance(hash(_make_expense()), int)
        assert isinstance(hash(PayerOverlay(((2, 1), (4, 3)))), int)
        assert isinstance(hash(Edge(1, 2, 3)), int)


class TestAlcoholMode:
    def test_enum_members(self) -> None:
        assert AlcoholMode.BY_VOLUME.value == "volume"
        assert AlcoholMode.BY_ITEM.value == "item"
        assert {m.name for m in AlcoholMode} == {"BY_VOLUME", "BY_ITEM"}


class TestPayerOverlayResolve:
    def test_resolve_maps_to_settled_by(self) -> None:
        overlay = PayerOverlay(((2, 1),))
        assert overlay.resolve(2) == 1

    def test_resolve_defaults_to_self_when_absent(self) -> None:
        overlay = PayerOverlay(((2, 1),))
        assert overlay.resolve(3) == 3

    def test_resolve_identity_overlay(self) -> None:
        # CC-21 everyone-for-themselves: empty overlay → identity for everyone.
        overlay = PayerOverlay(())
        assert overlay.resolve(7) == 7

    def test_wr03_duplicate_person_id_rejected_at_construction(self) -> None:
        # WR-03: settled_by is a function — a duplicate person_id key is a loud error, not a
        # silent first-match that could mis-settle.
        with pytest.raises(DomainValidationError) as exc:
            PayerOverlay(((2, 1), (2, 3)))
        assert exc.value.code == OVERLAY_DUPLICATE_PERSON

    def test_wr03_distinct_keys_to_same_payer_remain_valid(self) -> None:
        # WR-03 boundary: many DISTINCT persons settling under ONE payer is legitimate (a
        # family node) — only a duplicate KEY (person_id) is rejected.
        overlay = PayerOverlay(((1, 9), (2, 9), (3, 9)))
        assert overlay.resolve(1) == 9
        assert overlay.resolve(2) == 9
        assert overlay.resolve(3) == 9


class TestDomainValidationError:
    def test_code_attribute_is_set(self) -> None:
        err = DomainValidationError("X", "some message")
        assert err.code == "X"
        assert str(err) == "some message"

    def test_is_an_exception(self) -> None:
        with pytest.raises(DomainValidationError) as excinfo:
            raise DomainValidationError(NEGATIVE_TOTAL, "negative total rejected")
        assert excinfo.value.code == NEGATIVE_TOTAL

    @pytest.mark.parametrize(
        "code",
        [
            NEGATIVE_TOTAL,
            ALCOHOL_REQUIRES_DRINKER,
            ALCOHOL_EXCEEDS_TOTAL,
            PAYMENTS_SUM_MISMATCH,
            PAYMENT_AMOUNT_NOT_POSITIVE,
            NO_PARTICIPANTS,
            FOOD_REQUIRES_EATER,
        ],
    )
    def test_all_seven_guard_codes_are_defined_strings(self, code: str) -> None:
        assert isinstance(code, str)
        assert code != ""

    def test_guard_codes_are_distinct(self) -> None:
        codes = {
            NEGATIVE_TOTAL,
            ALCOHOL_REQUIRES_DRINKER,
            ALCOHOL_EXCEEDS_TOTAL,
            PAYMENTS_SUM_MISMATCH,
            PAYMENT_AMOUNT_NOT_POSITIVE,
            NO_PARTICIPANTS,
            FOOD_REQUIRES_EATER,
        }
        assert len(codes) == 7

    def test_public_api_reexports(self) -> None:
        # domain/__init__.py is the public seam; the error type re-exports there.
        from domain import DomainValidationError as ReexportedError

        assert ReexportedError is errmod.DomainValidationError
