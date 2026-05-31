# Phase 4: Receipt Photo Upload - Pattern Map

**Mapped:** 2026-05-31
**Files analyzed:** 9 (8 new/modified backend + 1 deps/infra group)
**Analogs found:** 9 / 9 (every new file has a same-app, same-conventions analog already in the repo)

> All analogs live in `backend/apps/expenses/` (the FK target's app — no new app, per RESEARCH A3) and `tests/backend/`. The receipt feature is a near-clone of the **Settlement** lifecycle (additive trip-scoped soft-deletable model + thin viewset + service + audit) with an upload/serve twist. The single highest-value analog pairing is:
> - **Model** → `Settlement` in `backend/apps/expenses/models.py:140-171`
> - **Service** → `create_settlement` / `disable_settlement` / `restore_settlement` in `backend/apps/expenses/services.py:607-684`
> - **View** → `SettlementViewSet` + `BalancesView` in `backend/apps/expenses/views.py:314-465`
> - **Test** → `tests/backend/test_settlements_api.py` (full lifecycle + IDOR + audit) and `tests/backend/test_expenses_idor.py` (the IDOR/mass-assign matrix)

---

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|-----------|----------------|---------------|
| `backend/apps/expenses/models.py` (+ `ReceiptPhoto`) | model | file-I/O (FileField) + CRUD | `Settlement` / `Payment` in same file (`models.py:68-171`) | exact (same `SoftDeleteModel` base, trip-derivation, PROTECT FK, `created_by`) |
| `backend/apps/expenses/services.py` (+ `attach_receipt`, `detach_receipt`, `sanitize_image`) | service | file-I/O + transform | `create_settlement` / `disable_settlement` (`services.py:607-684`) + `disable()` in `audit/services.py:87-114` | exact (same atomic create+audit, same disable primitive) |
| `backend/apps/expenses/serializers.py` (+ `ReceiptUploadSerializer`, `ReceiptReadSerializer`) | serializer | request-response (multipart in / URL out) | `SettlementSerializer` (`serializers.py:216-283`) + `ExpenseReadSerializer` (`serializers.py:193-210`) | exact (explicit fields, server-set read-only, `validate()`) |
| `backend/apps/expenses/views.py` (+ `ReceiptUploadView`, `ReceiptDetailView`) | view | file-I/O (multipart upload / FileResponse stream) | `BalancesView` (`views.py:438-465`) for the nested-`APIView` shape; `SettlementViewSet` (`views.py:314-435`) for the IDOR spine + 409 carve-out | role-match (singleton APIViews, not a CRUD router — but membership-scope spine is identical) |
| `backend/apps/expenses/urls.py` (+ 2 `path()`s) | route | request-response | the nested-singleton block `urls.py:37-41` (`trips/<int:trip_id>/balances/`) | exact (append `path()`s after `router.urls`) |
| `backend/config/settings/base.py` (+ `MEDIA_ROOT`/`RECEIPTS_ROOT`, `STORAGES["receipts"]`, `DATA_UPLOAD_MAX_MEMORY_SIZE`) | config | n/a | existing `STORAGES` dict + `STATIC_ROOT` block (`base.py:196-206`) | exact (extend the existing `STORAGES` dict) |
| `backend/apps/expenses/migrations/0004_receiptphoto.py` | migration | n/a | `0002_idempotencykey.py` (CreateModel, additive) | exact (additive `CreateModel`, deps on prior migration) |
| `tests/backend/factories.py` (+ `ReceiptPhotoFactory`, `make_image`/`make_upload`) | test (factory) | n/a | `SettlementFactory` (`factories.py:145-155`) | exact (SubFactory expense + SelfAttribute trip) |
| `tests/backend/test_receipts_api.py` + `tests/backend/test_receipts_validation.py` | test | n/a | `test_settlements_api.py` (lifecycle/audit/IDOR) + `test_expenses_idor.py` (IDOR/mass-assign matrix) | exact (same `pytestmark`, `force_authenticate`, helper-builds-trip pattern) |
| `requirements.txt` (+ `Pillow~=12.2`) | config (deps) | n/a | `requirements.txt:5-15` (pinned `~=` runtime deps) | exact (one pinned line; runtime not dev — RESEARCH §Installation) |
| `docker-compose.yml` (+ named `media` volume on `web`) | config (infra) | n/a | `docker-compose.yml:26-27,61-62` (the `pgdata` named volume) | role-match (DEFERRED to Docker UAT — daemon absent; see "No Analog / Deferred") |

---

## Pattern Assignments

### `backend/apps/expenses/models.py` — add `class ReceiptPhoto(SoftDeleteModel)` (model, file-I/O + CRUD)

**Analog:** `Settlement` and `Payment` in the same file. Copy the soft-delete base, the trip-derivation choice, the `PROTECT` FK to `Expense`, and the `created_by`/`created_at` pair. The new wrinkle vs. the analogs is the `FileField` bound to a **callable storage** (RESEARCH Pattern 1 / Pitfall 3) and that `trip` is **derived via `expense.trip`** (CONTEXT) rather than carried as a column.

**Soft-delete base + PROTECT-FK-to-Expense + created_by pattern** (`models.py:68-88`, the `Payment` analog — closest because it also FKs `Expense`):
```python
class Payment(SoftDeleteModel):
    """One payer's contribution to an expense (1..N per expense — PAY-01/PAY-02)."""

    expense = models.ForeignKey(Expense, on_delete=models.PROTECT, related_name="payments")
    payer = models.ForeignKey(
        "trips.Person", on_delete=models.PROTECT, related_name="payments"
    )
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    # Carry trip_id so the trip-scoped queryset / IsTripMember work uniformly across children.
    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="payments")

    class Meta:
        indexes = [models.Index(fields=["trip"], name="idx_payment_trip")]
```

**created_by / created_at server-set pair** (`models.py:48-51`, from `Expense`):
```python
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="expenses"
    )
    created_at = models.DateTimeField(auto_now_add=True)
```

**Concrete `SoftDeleteModel` base** (`apps/common/models.py:15-31`) — supplies `status` + dual managers `objects` (active-only) / `all_objects`; the `disable()` primitive flips `status`. The new model just subclasses it (no new soft-delete plumbing):
```python
class SoftDeleteModel(models.Model):
    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        DISABLED = "disabled", "Disabled"

    status = models.CharField(max_length=8, choices=Status.choices, default=Status.ACTIVE, db_index=True)
    objects = SoftDeleteManager()      # default: active only
    all_objects = models.Manager()     # escape hatch: history / audit / recompute
    class Meta:
        abstract = True
```

**Callable-storage seam** (RESEARCH Pattern 1, lines 152-179 — NOT yet in the codebase; this is the one genuinely new idiom). Note `uploaded_by` mirrors `created_by`; `trip` is **not** a column (derive `receipt.expense.trip` everywhere). The header docstring of `models.py:1-26` is the house style to match (module docstring naming the requirements + MONEY note — receipts carry no money, so state that explicitly):
```python
from django.core.files.storage import storages

def _receipt_storage():
    # Callable so the alias re-resolves per access (honors @override_settings in tests — Pitfall 3).
    return storages["receipts"]

class ReceiptPhoto(SoftDeleteModel):
    expense = models.ForeignKey(Expense, on_delete=models.PROTECT, related_name="receipts")
    file = models.FileField(storage=_receipt_storage, upload_to="%Y/%m/")
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="receipt_photos"
    )
    created_at = models.DateTimeField(auto_now_add=True)
```

> FK choice note: every existing FK in this file is `on_delete=models.PROTECT` (no `CASCADE` anywhere — soft-delete philosophy). Use `PROTECT` to `Expense` to match. Add an `idx_receiptphoto_expense` index mirroring the `idx_*_trip` index convention (`models.py:80`, etc.).

---

### `backend/apps/expenses/services.py` — add `attach_receipt`, `detach_receipt`, `sanitize_image` (service, file-I/O + transform)

**Analog:** `create_settlement` / `disable_settlement` / `restore_settlement` (`services.py:607-684`) for the atomic-create-+-audit and disable lifecycle; `disable()` (`audit/services.py:87-114`) is the soft-delete primitive `detach_receipt` must call.

**Atomic create + append-only `write_audit` create-entry** (`services.py:607-634`, `create_settlement` — the exact shape `attach_receipt` should follow: persist row, then `write_audit(action="create", ..., reason="")` inside `@transaction.atomic`):
```python
@transaction.atomic
def create_settlement(*, trip, actor, from_payer, to_payer, amount, date):
    settlement = Settlement.objects.create(
        trip=trip, from_payer=from_payer, to_payer=to_payer,
        amount=amount, date=date, created_by=actor,
    )
    # Append-only create audit (create is not an accountable action — no reason required).
    write_audit(
        trip=trip, actor=actor, action="create", target=settlement,
        before=None, after=serialize_snapshot(settlement), reason="",
    )
    return settlement
```

**Soft-delete with the re-disable 409 guard** (`services.py:637-653`, `disable_settlement` — `detach_receipt` is a verbatim copy with `settlement`→`receipt`):
```python
def disable_settlement(*, settlement, actor, reason):
    if settlement.status == settlement.Status.DISABLED:
        raise DomainValidationError(ALREADY_DISABLED, "settlement is already disabled.")
    return disable(settlement, actor=actor, reason=reason)
```

**The `disable()` primitive it delegates to** (`audit/services.py:87-114`) — flips status + writes the disable audit atomically; blank reason → `REASON_REQUIRED`. Do NOT reimplement; call it:
```python
@transaction.atomic
def disable(obj, *, actor, reason):
    if not reason or not reason.strip():
        raise DomainValidationError(REASON_REQUIRED, "A reason is required to disable a row.")
    before = serialize_snapshot(obj)
    obj.status = obj.Status.DISABLED
    obj.save(update_fields=["status"])
    after = serialize_snapshot(obj)
    write_audit(trip=_trip_of(obj), actor=actor, action="disable", target=obj,
                before=before, after=after, reason=reason)
    return obj
```

> `_trip_of(obj)` (`audit/services.py:31-41`) resolves the trip as `obj if isinstance(obj, Trip) else obj.trip`. **`ReceiptPhoto` has no `.trip` attribute** (trip is derived via `expense`). Two options for the planner: (a) add a `trip` **property** `return self.expense.trip` on the model so `_trip_of` and `write_audit(trip=...)` work unchanged, or (b) pass `trip=receipt.expense.trip` explicitly to `write_audit` and call `disable()` only after confirming `_trip_of` won't be hit (it will — `disable()` calls `_trip_of` internally). **Recommend the `trip` property** — it's the lowest-friction way to keep the `disable()`/`write_audit` primitives untouched.

**Service-layer constants pattern** (`services.py:52-64`) — `ALREADY_DISABLED` / `NOT_DISABLED` are module-level string codes defined in `services.py` (NOT in `domain/errors.py`, because they are service concerns). The new receipt validation codes (`RECEIPT_TOO_LARGE`, `RECEIPT_INVALID_IMAGE`, `RECEIPT_UNSUPPORTED_FORMAT`) follow the same placement:
```python
#: re-disable of an already-disabled expense (the view maps this to 409 — CC-71).
ALREADY_DISABLED = "ALREADY_DISABLED"
#: restore/enable of an expense that is not currently disabled (guarded no-op — CC-71).
NOT_DISABLED = "NOT_DISABLED"
```

**The validate → sniff → bomb-guard → EXIF-strip core** is RESEARCH Pattern 2 (lines 188-232) — new code, no codebase analog (no image handling exists yet). It raises `DomainValidationError(<code>, ...)` exactly as the engine does, so the global handler (below) maps it to 400. Keep it in `services.py` (fat service), called from the thin view.

> Domain-purity note (`.importlinter` Contract 2): `services.py` is the ONLY module allowed to import the `domain` engine, but the receipt code imports **only** `domain.errors.DomainValidationError` (the shared typed seam, explicitly unrestricted — `.importlinter:9-13`). `import PIL` is fine in `services.py`; it must **never** appear under `domain/`. The receipt path does no money math, so it touches none of the forbidden `domain.split/rollup/orchestrators/netting/money` modules.

---

### `backend/apps/expenses/serializers.py` — add `ReceiptUploadSerializer` + `ReceiptReadSerializer` (serializer, multipart-in / URL-out)

**Analog:** `SettlementSerializer` (`serializers.py:216-283`) for the explicit-`fields` + server-set read-only + `validate()` shape; `ExpenseReadSerializer` (`serializers.py:193-210`) for the output-only "every field read-only" hardening.

**Output-only READ serializer, explicit fields, all read-only** (`serializers.py:193-210`, `ExpenseReadSerializer`):
```python
class ExpenseReadSerializer(serializers.ModelSerializer):
    class Meta:
        model = Expense
        fields = ["id", "trip", "category", "date", "total", "status", "created_by", "created_at"]
        # Output-only serializer -> every field read-only (IN-03 mass-assignment hardening).
        read_only_fields = fields
```

**Server-set fields explicitly read-only** (`serializers.py:233-237`, `SettlementSerializer.Meta` — `trip`/`status`/`created_by` server-set):
```python
    class Meta:
        model = Settlement
        # EXPLICIT fields — never "__all__" (T-02-19 mass-assignment guard).
        fields = ["id", "trip", "from_payer", "to_payer", "amount", "date", "status", "created_by", "created_at"]
        read_only_fields = ["id", "trip", "status", "created_by", "created_at"]
```

**For `ReceiptReadSerializer` (the auth-gated URL, NOT a public media path):** there is no existing `SerializerMethodField` analog in this app, but the RESEARCH §Pattern 3 (line 264) is explicit — expose `/api/receipts/{id}/` via `reverse("receipt-detail", args=[obj.id])` in a `SerializerMethodField`, **never** `obj.file.url`. Recommended shape (explicit fields, all read-only, `uploaded_by`/`status` server-set):
```python
class ReceiptReadSerializer(serializers.ModelSerializer):
    url = serializers.SerializerMethodField()

    class Meta:
        model = ReceiptPhoto
        fields = ["id", "expense", "url", "status", "uploaded_by", "created_at"]
        read_only_fields = fields

    def get_url(self, obj):
        return reverse("receipt-detail", args=[obj.id])  # auth-gated endpoint, not file.url
```

**The multipart upload serializer** is a plain `serializers.Serializer` with a single `FileField` (RESEARCH §Code Examples line 411). This mirrors how the WRITE-side composite serializers in this app are plain `Serializer`s (not `ModelSerializer`) — see `ExpenseWriteSerializer` (`serializers.py:96`) and `TripSetupSerializer` (`serializers.py:317`):
```python
class ReceiptUploadSerializer(serializers.Serializer):
    file = serializers.FileField()   # binary upload; authoritative validation is in the service
```

---

### `backend/apps/expenses/views.py` — add `ReceiptUploadView` + `ReceiptDetailView` (view, multipart upload / FileResponse stream)

**Analog:** `BalancesView` (`views.py:438-465`) for the nested-`APIView`-with-`trip_id`-kwarg shape and the membership-scoped `get_object_or_404` (404, never 403); `SettlementViewSet` (`views.py:314-435`) + `_conflict_or_reraise` (`views.py:79-93`) for the 409 carve-out on detach. Receipts are **singleton APIViews, not a router `register`** (RESEARCH §Pattern 4 mount-order note, line 283).

**The auth-gated, membership-scoped read endpoint — 404 not 403** (`views.py:438-465`, `BalancesView`; copy the `permission_classes` + the membership-scoped `get_object_or_404` that 404s a non-member, then the receipt branch streams via `FileResponse`):
```python
class BalancesView(APIView):
    permission_classes = [IsAuthenticated, IsTripMember]

    def get(self, request, trip_id):
        trip = get_object_or_404(
            Trip.objects.filter(memberships__user=request.user).distinct(), pk=trip_id
        )
        return Response(compute_trip_balances(trip))
```
For `ReceiptDetailView` the scoped lookup resolves the receipt itself (RESEARCH §Pattern 3 lines 250-261) — the membership path is `expense__trip__memberships__user`, and the read streams the file:
```python
class ReceiptDetailView(APIView):
    permission_classes = [IsAuthenticated]   # membership enforced in get() via the scoped qs

    def get(self, request, pk):
        receipt = get_object_or_404(
            ReceiptPhoto.objects.filter(
                expense__trip__memberships__user=request.user
            ).distinct(),
            pk=pk,
        )   # non-member / unknown ⇒ 404 (existence never leaked — T-03-17)
        return FileResponse(receipt.file.open("rb"))
```

**The upload endpoint resolves the expense membership-scoped (cross-trip upload → 404 before any byte is read)** — the analog is `_scoped_trip()` (`views.py:112-132`), the `get_object_or_404` over a membership-filtered queryset. For receipts the target is an **expense**, so filter `Expense.objects.filter(trip__memberships__user=request.user)` (RESEARCH §Diagram lines 90-94, Pitfall 6):
```python
    def _scoped_trip(self):
        ...
        self._scoped_trip_cache = get_object_or_404(
            Trip.objects.filter(memberships__user=self.request.user).distinct(),
            pk=trip_id,
        )
        return self._scoped_trip_cache
```
The upload view adds `parser_classes = [MultiPartParser]` (REQUIRED for file fields — RESEARCH §Code Examples line 415) and documents the multipart body inline with `@extend_schema(request={"multipart/form-data": ReceiptUploadSerializer})` (RESEARCH A5 — do NOT flip the global `COMPONENT_SPLIT_REQUEST`). The thin view parses `request.FILES["file"]`, calls `services.attach_receipt(...)`, returns 201.

**409 carve-out on detach** (`views.py:79-93` + `views.py:403-416`, `_conflict_or_reraise` + `SettlementViewSet.destroy`) — `detach_receipt` raising `ALREADY_DISABLED` must map to 409, every other `DomainValidationError` (e.g. `REASON_REQUIRED` on blank reason) re-raises to the global 400 handler:
```python
def _conflict_or_reraise(exc):
    if exc.code in _CONFLICT_CODES:
        return Response({"code": exc.code, "detail": str(exc)}, status=http_status.HTTP_409_CONFLICT)
    raise exc
# ...
    def destroy(self, request, *args, **kwargs):
        settlement = self.get_object()
        reason = request.data.get("reason", "")
        try:
            disable_settlement(settlement=settlement, actor=request.user, reason=reason)
        except DomainValidationError as exc:
            return _conflict_or_reraise(exc)
        return Response(status=http_status.HTTP_204_NO_CONTENT)
```

> Imports to add to `views.py`: `from django.http import FileResponse` and `from rest_framework.parsers import MultiPartParser` (both verified present in the env — RESEARCH §Standard Stack). `get_object_or_404`, `APIView`, `IsAuthenticated`, `IsTripMember`, `_conflict_or_reraise`, `extend_schema` are already imported (`views.py:30-68`).

---

### `backend/apps/expenses/urls.py` — append two `path()`s (route, request-response)

**Analog:** the nested-singleton block (`urls.py:33-41`) — explicit `path()`s appended **after** `router.urls`. The receipt routes are `<int:...>`-converter single-namespace paths that do not collide with the existing literal routes (RESEARCH §Pattern 4, lines 272-283). No `config/urls.py` mount-order change is needed (the expenses urlconf is already mounted before `apps.trips.urls` — `config/urls.py:22-24`).

**Append pattern** (`urls.py:37-41`):
```python
urlpatterns = router.urls + [
    path("trips/setup/", TripSetupView.as_view(), name="trip-setup"),
    path("trips/<int:trip_id>/balances/", BalancesView.as_view(), name="trip-balances"),
    path("trips/<int:trip_id>/reports/", ReportsView.as_view(), name="trip-reports"),
    # Phase 4 — receipts (append here):
    path("expenses/<int:expense_id>/receipts/", ReceiptUploadView.as_view(), name="receipt-upload"),
    path("receipts/<int:pk>/", ReceiptDetailView.as_view(), name="receipt-detail"),
]
```
> The `name="receipt-detail"` is load-bearing — `ReceiptReadSerializer.get_url` does `reverse("receipt-detail", args=[obj.id])`. Add the two views to the existing `from .views import (...)` block at `urls.py:21-27`.

---

### `backend/config/settings/base.py` — extend `STORAGES`, add private `MEDIA_ROOT`/`RECEIPTS_ROOT`, raise `DATA_UPLOAD_MAX_MEMORY_SIZE` (config)

**Analog:** the existing `STORAGES` dict + `STATIC_ROOT` block (`base.py:196-206`). Extend the SAME dict with a `"receipts"` alias; add the private media roots next to `STATIC_ROOT`. `BASE_DIR` is already defined (`base.py:18`).

**Existing block to extend** (`base.py:199-204`):
```python
STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
}
```

**Add (RESEARCH §Pattern 1 lines 155-167 + Pitfall 2 line 336):**
```python
MEDIA_ROOT = BASE_DIR / "media"            # PRIVATE root — NOT mapped to any public URL
RECEIPTS_ROOT = MEDIA_ROOT / "receipts"
# NB: do NOT set a public MEDIA_URL route (no static(MEDIA_URL, ...)); whitenoise serves
# STATIC_ROOT only. The auth-gated ReceiptDetailView is the ONLY read path (Anti-Pattern, line 287).

STORAGES["receipts"] = {
    "BACKEND": "django.core.files.storage.FileSystemStorage",
    "OPTIONS": {"location": str(RECEIPTS_ROOT)},
    # v2: swap BACKEND to "storages.backends.s3.S3Storage" (django-storages) — model/endpoints unchanged.
}

# Raise so the SERVICE-level 10 MB cap is the binding limit (clean RECEIPT_TOO_LARGE 400, not an
# opaque Django RequestDataTooBig). Default is 2621440 (2.5 MB) — verified, Pitfall 2.
DATA_UPLOAD_MAX_MEMORY_SIZE = 11 * 1024 * 1024
```
> Env-config house style: `base.py` reads config via `environ.Env` (`base.py:20-29`). `MEDIA_ROOT`/`RECEIPTS_ROOT` are paths (not secrets), so a literal `BASE_DIR / ...` matches how `STATIC_ROOT` is set; no env var needed for v1 (RESEARCH §Runtime State line 318). Do NOT add this to `dev.py` — `dev.py` only overrides the DB + cookie-secure (`dev.py:13-30`); the base media config is inherited.

---

### `backend/apps/expenses/migrations/0004_receiptphoto.py` — additive CreateModel (migration)

**Analog:** `0002_idempotencykey.py` (`migrations/0002_idempotencykey.py:1-28`) — a purely additive `CreateModel` depending on the prior expenses migration (and `trips` if it FKs a trips model). The latest migration is `0003_idempotencykey_payload_hash` (RESEARCH §Runtime State line 315), so the new one depends on `0003`.

**Shape to follow** (`0002_idempotencykey.py:7-27`):
```python
class Migration(migrations.Migration):
    dependencies = [
        ('expenses', '0001_initial'),
        ('trips', '0002_category_supports_alcohol'),
    ]
    operations = [
        migrations.CreateModel(
            name='IdempotencyKey',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('key', models.CharField(max_length=255)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('expense', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='idempotency_keys', to='expenses.expense')),
                ('trip', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='idempotency_keys', to='trips.trip')),
            ],
            options={'constraints': [...]},
        ),
    ]
```
> For `ReceiptPhoto`, `dependencies = [('expenses', '0003_idempotencykey_payload_hash')]` (+ `('accounts', '__latest__')` only if the `uploaded_by` FK forces it — Django will resolve `settings.AUTH_USER_MODEL`). Best practice: **let `python manage.py makemigrations` generate this file** rather than hand-write it; the analog is for review/sanity only. The model includes `status` (from `SoftDeleteModel`), `file`, `expense` FK, `uploaded_by` FK, `created_at`, and the `idx_receiptphoto_expense` index.

---

### `tests/backend/factories.py` — add `ReceiptPhotoFactory` + `make_image`/`make_upload` helpers (test factory)

**Analog:** `SettlementFactory` (`factories.py:145-155`) and `PaymentFactory` (`factories.py:113-121`) — `SubFactory(ExpenseFactory)` + `created_by=SubFactory(UserFactory)`; child factories carry the trip via `SelfAttribute("expense.trip")`.

**Factory shape** (`factories.py:113-121`, `PaymentFactory` — FKs an Expense, derives trip):
```python
class PaymentFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = Payment

    expense = factory.SubFactory(ExpenseFactory)
    trip = factory.SelfAttribute("expense.trip")
    payer = factory.SubFactory(PersonFactory, trip=factory.SelfAttribute("..expense.trip"))
    amount = Decimal("30.00")
```
> `ReceiptPhotoFactory`: `expense = SubFactory(ExpenseFactory)`, `uploaded_by = SubFactory(UserFactory)` (mirror `Settlement.created_by` at `factories.py:152`), and a `file = factory.django.FileField(...)` or pass a `make_upload()` blob. **No `trip` field** on the factory (the model derives it). The `make_image()`/`make_upload()` helpers are RESEARCH §Code Examples lines 371-389 (Pillow-generated in-memory bytes + `SimpleUploadedFile`) — new helper code, but the existing factory file already imports `from decimal import Decimal` and `import datetime` at the top (`factories.py:13-15`); add `import io` + `from PIL import Image` + `from django.core.files.uploadedfile import SimpleUploadedFile`.

---

### `tests/backend/test_receipts_api.py` + `test_receipts_validation.py` (tests)

**Analog (lifecycle/audit/IDOR):** `tests/backend/test_settlements_api.py` (the full file) — same `pytestmark = pytest.mark.django_db`, same "helper builds a trip + persisted row, then `force_authenticate`, then assert status codes" structure, same soft-delete-then-409-on-re-delete + blank-reason-400 + restore patterns.

**Analog (IDOR / mass-assignment matrix):** `tests/backend/test_expenses_idor.py` — the canonical non-member-404 / unauth-401 / mass-assignment-ignored matrix the receipt SEC tests must mirror.

**Soft-delete → contributes/flag → re-delete 409 pattern** (`test_settlements_api.py:158-192`):
```python
def test_settlement_softdelete_contributes_zero_and_flagged_in_history(api_client):
    ...
    deleted = api_client.delete(f"/api/settlements/{sid}/", {"reason": "entered twice"}, format="json")
    assert deleted.status_code == 204
    ...
    # A re-DELETE of the already-disabled settlement is a 409 conflict (CC-71), not a 404.
    again = api_client.delete(f"/api/settlements/{sid}/", {"reason": "again"}, format="json")
    assert again.status_code == 409
    assert again.json()["code"] == "ALREADY_DISABLED"
```

**Blank-reason → 400 REASON_REQUIRED** (`test_settlements_api.py:195-208`):
```python
def test_settlement_delete_requires_reason(api_client):
    ...
    resp = api_client.delete(f"/api/settlements/{sid}/", {"reason": "   "}, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "REASON_REQUIRED"
```

**Non-member 404 on detail/write + nothing-mutated** (`test_expenses_idor.py:90-111`):
```python
def test_nonmember_404_on_detail_and_writes(api_client):
    owner = UserFactory(); outsider = UserFactory()
    trip, cat, a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=outsider)
    assert api_client.get(f"/api/expenses/{expense.id}/").status_code == 404
    ...
```

**Unauthenticated → 401 on every route** (`test_expenses_idor.py:168-177`):
```python
def test_unauthenticated_401(api_client):
    ...
    assert api_client.get(f"/api/expenses/{expense.id}/").status_code == 401
    assert api_client.post("/api/expenses/", {}, format="json").status_code == 401
```

**Mass-assignment ignored (forged `uploaded_by`/`status`)** (`test_expenses_idor.py:248-271`):
```python
def test_mass_assignment_ignored(api_client):
    ...
    body = {..., "created_by": other.id, "status": "disabled"}  # forged server-set fields
    resp = api_client.post("/api/expenses/", body, format="json")
    assert resp.status_code == 201, resp.content
    expense = Expense.objects.get(id=resp.json()["expense"]["id"])
    assert expense.created_by_id == owner.id   # server-set, not forged
    assert expense.status == "active"
```

**Create-audit assertion** (`test_audit.py:55-65`, `test_disable_flips_status_and_writes_audit` — the pattern for asserting a `write_audit` row exists for a target):
```python
    entry = AuditLogEntry.objects.get(target_type="trips.person", target_id=person.pk, action="disable")
    assert entry.actor_id == user.id
    assert entry.reason == "duplicate"
```
> For receipts: `AuditLogEntry.objects.get(target_type="expenses.receiptphoto", target_id=receipt.pk, action="create")`.

**EXIF-stripped assertion + storage override** are RESEARCH-specific (no codebase analog — first image tests):
- EXIF proof: RESEARCH §Code Examples lines 393-401 (`Image.open(io.BytesIO(stored)).getexif()` empty).
- Test storage: `@override_settings(STORAGES={..."receipts": {"BACKEND": "django.core.files.storage.InMemoryStorage"}})` so uploads never touch disk (relies on the callable-storage seam — Pitfall 3). `from django.test import override_settings`.

**Fixtures available** (`conftest.py:14-34`): `api_client` (bare), `user` (persisted), `authenticated_client` (force-authed as `user`). The settlements/idor tests prefer building their own users via `UserFactory()` + `api_client.force_authenticate(user=...)` for multi-user IDOR scenarios — mirror that. Both new files start with `pytestmark = pytest.mark.django_db` and are **unmarked** (sqlite-fast — every receipt SEC/IDOR/EXIF/audit assertion runs on the default `pytest`, per CLAUDE.md + RESEARCH §Validation Architecture line 491).

---

### `requirements.txt` — add `Pillow~=12.2` (config, deps)

**Analog:** the pinned `~=` runtime deps block (`requirements.txt:5-15`). Pillow is a **runtime** dep (not dev) — it is imported by `services.py` at request time. Add it to `requirements.txt`, NOT `requirements-dev.txt` (which is test-tooling-only — see its header at `requirements-dev.txt:1-4`). One line, `~=`-pinned to match the house style (RESEARCH §Installation line 57):
```
Pillow~=12.2
```
> Do NOT add `django-storages` or `python-magic` (RESEARCH A1 + §Alternatives — both absent and not needed for v1; the `STORAGES` alias + Pillow `Image.format` sniff replace them).

---

## Shared Patterns

### Authentication / Trip-membership IDOR (the spine — applies to BOTH receipt views)
**Source:** `apps/common/permissions.py:33-80` (`IsTripMember`, both `has_permission` for `trip_id`-kwarg views and `has_object_permission`) + `apps/common/mixins.py:13-25` (`TripScopedQuerysetMixin`).
**Apply to:** `ReceiptUploadView` (resolve expense via `Expense.objects.filter(trip__memberships__user=request.user)`) and `ReceiptDetailView` (resolve receipt via `ReceiptPhoto.objects.filter(expense__trip__memberships__user=request.user)`). A non-member / unknown id → **404, never 403** (no existence leak — T-03-17). `IsAuthenticated` runs first → **401** for unauth.
```python
# permissions.py:46-72 — has_permission resolves a trip_id kwarg, raises Http404 (not 403) for a stranger:
def has_permission(self, request, view):
    trip_id = getattr(view, "kwargs", {}).get("trip_id")
    if trip_id is None:
        return True
    Trip = apps.get_model("trips", "Trip")
    trip = Trip.objects.filter(pk=trip_id).first()
    if trip is None or not self._is_member(request, trip):
        raise Http404("trip not found")   # 404 — never confirm a foreign trip's existence
    return True
```
> Receipt routes use `expense_id`/`pk` kwargs (not `trip_id`), so `IsTripMember.has_permission` returns `True` (the no-`trip_id` branch) and the membership-scoped `get_object_or_404` in each view is the real guard — exactly how the flat `/api/expenses/` collection works. For `ReceiptDetailView` the RESEARCH (line 252) uses `permission_classes = [IsAuthenticated]` only, since `IsTripMember` would no-op without a `trip_id` and the scoped queryset is the enforcement.

### Error handling — `DomainValidationError` → HTTP 400 `{code, detail}`
**Source:** `apps/expenses/exceptions.py:22-28` (global handler, wired in `base.py:138`).
**Apply to:** All receipt validation (`RECEIPT_TOO_LARGE`, `RECEIPT_INVALID_IMAGE`, `RECEIPT_UNSUPPORTED_FORMAT`) raised in `services.sanitize_image`/`attach_receipt`, and `REASON_REQUIRED` on a blank detach reason. They surface as a uniform `{code, detail}` 400 with no `try/except` in the view (except the 409 carve-out for `ALREADY_DISABLED`).
```python
def custom_exception_handler(exc, context):
    if isinstance(exc, DomainValidationError):
        return Response({"code": exc.code, "detail": str(exc)}, status=http_status.HTTP_400_BAD_REQUEST)
    return drf_default_handler(exc, context)   # everything else -> DRF default (no stack-trace leak)
```

### 409-conflict carve-out (re-detach guard)
**Source:** `apps/expenses/views.py:74-93` (`_CONFLICT_CODES` + `_conflict_or_reraise`).
**Apply to:** `ReceiptDetailView`/upload-view detach path (or a `detach` action) — re-detaching an already-disabled receipt raises `ALREADY_DISABLED` → 409; every other `DomainValidationError` re-raises to the 400 handler. `_conflict_or_reraise` is already defined and shared; reuse it.

### Audit (create + disable) — append-only `AuditLogEntry` with actor + reason
**Source:** `apps/audit/services.py:62-114` (`write_audit` + `disable`); `serialize_snapshot` at `:44-59`.
**Apply to:** `attach_receipt` writes `action="create"` (reason `""` — create is not accountable, `services.py:624-633` analog); `detach_receipt` delegates to `disable()` which writes `action="disable"` (non-blank reason required). The receipt model needs a `trip` property (`return self.expense.trip`) so `_trip_of()` (`audit/services.py:31-41`) resolves correctly inside `disable()`.

### Money convention — N/A (state explicitly)
**Source:** `models.py:17-25` MONEY docstring.
**Apply to:** `ReceiptPhoto` carries **no money field** — note this in the model docstring (CLAUDE.md / RESEARCH §Project Constraints line 565: "Not applicable — receipts carry no money"). No `Decimal`, no minor-unit conversion, no `domain.money` import.

### Domain purity — receipts never touch `domain/`
**Source:** `.importlinter:29-66` (both contracts).
**Apply to:** All new receipt code lives under `apps.expenses.*`; it imports only `domain.errors.DomainValidationError` (the unrestricted shared seam) and `PIL`. It must NOT import the engine modules (`domain.split/rollup/orchestrators/netting/money`), and `domain/` must not import it. The single-engine-importer carve-out (`services.py` → `domain`) is unaffected because receipts use no engine math. Gate: `python -c "import sys; sys.path.insert(0,'backend'); from importlinter.cli import lint_imports; sys.exit(lint_imports())"` must stay KEPT.

---

## No Analog Found / Genuinely New (use RESEARCH patterns, not codebase analogs)

| File / Concern | Role | Reason | Source to use |
|----------------|------|--------|---------------|
| `sanitize_image()` (verify → sniff `Image.format` → `MAX_IMAGE_PIXELS` bomb guard → EXIF-strip) | service (image transform) | No image handling exists anywhere in the codebase yet (Pillow not previously used) | RESEARCH §Pattern 2 (lines 188-232), empirically verified in-env |
| `FileResponse` streaming + callable `storages["receipts"]` storage | view / model | First file-serving + first pluggable-storage seam in the project | RESEARCH §Pattern 1 (lines 152-179) + §Pattern 3 (lines 243-264) |
| `make_image()` / `make_upload()` test helpers + `InMemoryStorage` override + EXIF-stripped assertion | test | No image fixtures or storage-override tests exist | RESEARCH §Code Examples (lines 369-401), Pitfall 3 |
| `MultiPartParser` + inline `@extend_schema(request={"multipart/form-data": ...})` | view | First multipart endpoint (all existing writes are JSON) | RESEARCH §Code Examples (lines 403-420), A5 |
| `docker-compose.yml` named `media` volume on `web` | config (infra) | The compose file has only a `pgdata` volume (`docker-compose.yml:61-62`); `web` has no volumes block; Docker daemon is absent on the dev host so real volume persistence is **deferred manual UAT** (CLAUDE.md + RESEARCH §Validation Architecture line 527) | Add a named `media` volume mounting `RECEIPTS_ROOT`; pattern-match the `pgdata` named-volume idiom (`docker-compose.yml:26-27,61-62`). The persistence smoke goes in the phase HUMAN-UAT doc, not an automated test. |

---

## Metadata

**Analog search scope:** `backend/apps/{common,expenses,trips,audit,accounts}/`, `backend/config/settings/`, `backend/config/urls.py`, `tests/backend/`, repo-root deps/infra (`requirements*.txt`, `docker-compose.yml`, `.importlinter`, `pyproject.toml`).
**Files scanned (read in full):** 22 — `common/{models,mixins,permissions,managers}.py`, `expenses/{models,services,serializers,views,urls,exceptions}.py`, `expenses/migrations/{0002,0003}*.py`, `audit/{models,services}.py`, `trips/models.py`, `config/settings/{base,dev}.py`, `config/urls.py`, `tests/backend/{factories,conftest,test_expenses_idor,test_settlements_api,test_audit}.py`, `requirements.txt`, `requirements-dev.txt`, `docker-compose.yml`, `.importlinter`, `pyproject.toml`.
**Pattern extraction date:** 2026-05-31
**Key divergence flagged for planner (RESEARCH A1):** CONTEXT says "`django-storages` FileField"; RESEARCH recommends deferring `django-storages` and using the Django-native `STORAGES` alias seam (zero new dependency; identical model/endpoint code; one-line swap when S3 lands). The analog patterns above assume the RESEARCH approach (plain `FileField` + callable `storages["receipts"]`).
