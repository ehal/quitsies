"""Scaffold suite: proves the frozen DTO contract and typed-error contract end-to-end.

These are the Wave-0 behavior assertions for domain/types.py and domain/errors.py
(the interface-first foundation later waves implement against). They exercise:
immutability (frozen), hashability (tuple collections), PayerOverlay.resolve defaulting
to self, the AlcoholMode enum, and DomainValidationError carrying a stable .code with
all seven guard-code constants present.

Ф2 extends the same contract to ``PersonalItemInput`` (frozen, hashable, deliberately
title-less — D1), ``ExpenseBreakdown.personal_component``, and the three personal-line-item
guard codes, including their presence in the ``domain`` package's public ``__all__`` seam.
"""

from dataclasses import FrozenInstanceError, fields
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
    PERSONAL_EXCEEDS_TOTAL,
    PERSONAL_ITEM_NOT_POSITIVE,
    PERSONAL_ITEM_UNKNOWN_PERSON,
    DomainValidationError,
)
from domain.types import (
    AlcoholLineInput,
    AlcoholMode,
    Edge,
    ExpenseBreakdown,
    ExpenseInput,
    ParticipationInput,
    PayerOverlay,
    PaymentInput,
    PersonalItemInput,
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


# --------------------------------------------------------------------------- #
# Ф2 — PersonalItemInput and the three personal-line-item guard codes
# --------------------------------------------------------------------------- #


class TestPersonalItemInput:
    def test_is_frozen(self) -> None:
        item = PersonalItemInput(person_id=6, amount_minor=2440)
        with pytest.raises(FrozenInstanceError):
            item.amount_minor = 1  # type: ignore[misc]

    def test_is_hashable(self) -> None:
        # No collection field and no title (D1) -> the DTO stays hashable and purely arithmetic.
        assert isinstance(hash(PersonalItemInput(person_id=6, amount_minor=2440)), int)

    def test_carries_no_title_field(self) -> None:
        # D1: a dish title is display-only, lives on the ORM row / serializer, and must NEVER
        # enter the money path — so it is deliberately absent from the engine DTO.
        assert [f.name for f in fields(PersonalItemInput)] == ["person_id", "amount_minor"]

    def test_expense_input_with_personal_items_is_frozen_and_hashable(self) -> None:
        expense = ExpenseInput(
            total_minor=2440,
            is_food=True,
            participations=(ParticipationInput(person_id=6, ate=False, drank=False),),
            alcohol_lines=(),
            payments=(PaymentInput(payer_person_id=6, amount_minor=2440),),
            personal_items=(PersonalItemInput(person_id=6, amount_minor=2440),),
        )
        assert isinstance(hash(expense), int)  # tuple collection, not list
        with pytest.raises(FrozenInstanceError):
            expense.personal_items = ()  # type: ignore[misc]

    def test_personal_items_defaults_to_empty_tuple(self) -> None:
        # The trailing default is what keeps every pre-Ф2 construction site valid.
        assert _make_expense().personal_items == ()


class TestExpenseBreakdownPersonalComponent:
    def test_personal_component_defaults_to_zero(self) -> None:
        breakdown = ExpenseBreakdown(
            per_individual=(),
            per_payer_charge=(),
            per_payer_balance=(),
        )
        assert breakdown.personal_component == 0

    def test_personal_component_is_frozen(self) -> None:
        breakdown = ExpenseBreakdown(
            per_individual=(),
            per_payer_charge=(),
            per_payer_balance=(),
            personal_component=2440,
        )
        with pytest.raises(FrozenInstanceError):
            breakdown.personal_component = 0  # type: ignore[misc]


class TestPersonalItemGuardCodes:
    @pytest.mark.parametrize(
        "code",
        [
            PERSONAL_ITEM_NOT_POSITIVE,
            PERSONAL_ITEM_UNKNOWN_PERSON,
            PERSONAL_EXCEEDS_TOTAL,
        ],
    )
    def test_new_guard_codes_are_defined_strings(self, code: str) -> None:
        assert isinstance(code, str)
        assert code != ""

    def test_new_guard_codes_are_distinct_from_every_existing_code(self) -> None:
        existing = {
            NEGATIVE_TOTAL,
            ALCOHOL_REQUIRES_DRINKER,
            ALCOHOL_EXCEEDS_TOTAL,
            PAYMENTS_SUM_MISMATCH,
            PAYMENT_AMOUNT_NOT_POSITIVE,
            NO_PARTICIPANTS,
            FOOD_REQUIRES_EATER,
            OVERLAY_DUPLICATE_PERSON,
        }
        new = {
            PERSONAL_ITEM_NOT_POSITIVE,
            PERSONAL_ITEM_UNKNOWN_PERSON,
            PERSONAL_EXCEEDS_TOTAL,
        }
        assert len(new) == 3
        assert not (existing & new)

    def test_codes_are_reexported_from_the_public_seam(self) -> None:
        # domain/__init__.py is the seam the service layer imports; a code the service cannot
        # import is a code it cannot map to an HTTP 400.
        import domain

        for name in (
            "PersonalItemInput",
            "PERSONAL_ITEM_NOT_POSITIVE",
            "PERSONAL_ITEM_UNKNOWN_PERSON",
            "PERSONAL_EXCEEDS_TOTAL",
        ):
            assert name in domain.__all__
            assert getattr(domain, name) is not None

    def test_every_all_entry_actually_resolves(self) -> None:
        # A name listed in __all__ but not importable would break `from domain import *` and,
        # more practically, lie about the public surface.
        import domain

        for name in domain.__all__:
            assert hasattr(domain, name), name
