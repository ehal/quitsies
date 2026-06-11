"""Page-number pagination for the trips / persons list endpoints (SCALE-PAGINATION).

Why PageNumber, NOT the expenses ``LedgerCursorPagination``:
    * ``LedgerCursorPagination.ordering = ("-date", "-id")`` references a ``date`` column that
      neither :class:`apps.trips.models.Trip` nor :class:`apps.trips.models.Person` has — reusing
      it here would 500 on the first list request.
    * Trips and persons are SMALL, bounded per user (a roster, not an append-mostly chronological
      feed), so a stable page-number page is simpler and entirely sufficient; cursor stability
      under concurrent inserts buys nothing for a roster.

Applied PER-VIEW (``pagination_class`` on ``TripViewSet`` + ``PersonViewSet``) — NOT a global
``DEFAULT_PAGINATION_CLASS``, which would also wrap the balances/reports singletons and is exactly
the per-view discipline the expenses cursor paginator follows.
"""

from rest_framework.pagination import PageNumberPagination


class TripListPagination(PageNumberPagination):
    page_size = 50
    page_size_query_param = "page_size"  # a future ?page_size= drain (capped by max_page_size)
    max_page_size = 200
