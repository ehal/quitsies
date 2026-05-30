"""Cursor pagination for the expense history feed (CONTEXT "History" decision).

``CursorPagination`` is the correct paginator for an append-mostly chronological ledger:
it is stable under concurrent inserts (no skipped/duplicated rows, unlike page-number
pagination). The ``ordering`` MUST be a strict, deterministic order with a unique
tiebreaker — ``-date`` is chronological (newest first) and ``-id`` makes ties deterministic
(CursorPagination requirement, Pattern 7).

Applied PER-VIEW on the history list only (NOT a global ``DEFAULT_PAGINATION_CLASS``) — a
global default would paginate every list response, including the balances/reports singletons.
"""

from rest_framework.pagination import CursorPagination


class LedgerCursorPagination(CursorPagination):
    ordering = ("-date", "-id")  # chronological, stable; cursor needs a strict unique order
    page_size = 50
