"""Shopping serializers — SHAPE and SAME-TRIP ids only.

The same validation split the expense surface locks (apps/expenses/serializers.py): the serializer
checks types and that every id in the payload belongs to the scoped trip (the CR-01 cross-trip
class); the SERVICE owns the writes and the last-write-wins merge; the ENGINE — reached only
through ``create_expense`` — owns every piece of arithmetic. So there is no ``sum(`` here and no
comparison of the alcohol sum against the receipt total: that guard is the engine's
(``ALCOHOL_EXCEEDS_TOTAL``), and duplicating it would create a second answer that can drift.

Reads are NOT serializers: the service returns plain dicts (``serialize_list`` /
``serialize_list_detail``) because a list card is a computed view — progress counts, presence,
freshness — rather than a model row, and a ModelSerializer would have to invent all of it in
SerializerMethodFields anyway.
"""

from rest_framework import serializers


class ShoppingListWriteSerializer(serializers.Serializer):
    """Create / rename a list. ``trip`` is resolved by the view (membership-scoped), not here."""

    name = serializers.CharField(max_length=80, trim_whitespace=True)
    is_alcohol = serializers.BooleanField(required=False, default=False)


class ShoppingListPatchSerializer(serializers.Serializer):
    """PATCH a list — every field optional so a rename leaves the alcohol default alone."""

    name = serializers.CharField(max_length=80, required=False, trim_whitespace=True)
    is_alcohol = serializers.BooleanField(required=False)


class _ItemRowSerializer(serializers.Serializer):
    """One row of the bulk quick-add («строка = пункт»)."""

    title = serializers.CharField(max_length=120, trim_whitespace=True)
    # Free text, and blank is the normal case (most items have no quantity at all).
    qty_text = serializers.CharField(
        max_length=32, required=False, allow_blank=True, default="", trim_whitespace=True
    )
    # Absent means "inherit the list's default" — which is why this is not `default=False`: on an
    # «алкоголь» list an omitted flag must mean alcohol, and the SERVICE resolves that inheritance.
    is_alcohol = serializers.BooleanField(required=False, allow_null=True, default=None)


#: The most rows one quick-add may carry. Far above any real paste (a week of groceries for six
#: people is tens of lines), and low enough that the endpoint cannot be used to insert a hundred
#: thousand rows in one request.
MAX_BULK_ITEMS = 200


class ItemBulkAddSerializer(serializers.Serializer):
    """The quick-add payload: 1..N rows in one action (a pasted list is one act, not eight)."""

    items = _ItemRowSerializer(many=True, allow_empty=False, max_length=MAX_BULK_ITEMS)


class ItemPatchSerializer(serializers.Serializer):
    """PATCH one row: the tick (with its offline clock) and/or the row's own text.

    ``state_at`` is the CLIENT's timestamp for a tick, present only when the mutation travelled
    through the offline queue. It is advisory: the service caps it at the server's now and drops
    the write entirely if the stored state is newer (last-write-wins).
    """

    is_checked = serializers.BooleanField(required=False)
    state_at = serializers.DateTimeField(required=False, allow_null=True)
    title = serializers.CharField(max_length=120, required=False, trim_whitespace=True)
    qty_text = serializers.CharField(
        max_length=32, required=False, allow_blank=True, trim_whitespace=True
    )
    is_alcohol = serializers.BooleanField(required=False)

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError("nothing to update.")
        if "state_at" in attrs and "is_checked" not in attrs:
            # A clock with no state change is meaningless — and silently ignoring it would let a
            # client believe it had won a race it never entered.
            raise serializers.ValidationError(
                {"state_at": "state_at is only meaningful together with is_checked."}
            )
        return attrs


class CheckoutSerializer(serializers.Serializer):
    """«Мы на кассе» (Л4) — the receipt, what was bought, who paid, and the alcohol slice.

    The view supplies the membership-scoped trip via ``context["trip"]`` (mirroring
    ``ExpenseWriteSerializer``); ``validate()`` asserts the payer and every alcohol participant
    belong to THAT trip. Amounts are ``DecimalField`` (never float) and travel as strings.
    """

    total = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0)
    payer = serializers.IntegerField()
    #: The rows that actually went through the till. Defaults to nothing so an accidental empty
    #: POST is a clean rejection rather than an expense with no composition.
    item_ids = serializers.ListField(child=serializers.IntegerField(), allow_empty=False)
    alcohol_total = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True, min_value=0
    )
    alcohol_persons = serializers.ListField(
        child=serializers.IntegerField(), required=False, default=list
    )
    title = serializers.CharField(
        max_length=120, required=False, allow_blank=True, default="", trim_whitespace=True
    )
    date = serializers.DateField(required=False, allow_null=True)

    def validate(self, attrs):
        """Same-trip guard for the payer + the people the alcohol was bought for (CR-01)."""
        trip = self.context["trip"]
        valid_person_ids = set(trip.persons.values_list("id", flat=True))

        if attrs["payer"] not in valid_person_ids:
            raise serializers.ValidationError({"payer": "payer does not belong to this trip."})

        foreign = [pid for pid in attrs.get("alcohol_persons", []) if pid not in valid_person_ids]
        if foreign:
            raise serializers.ValidationError(
                {"alcohol_persons": f"person(s) {foreign} do not belong to this trip."}
            )
        return attrs
