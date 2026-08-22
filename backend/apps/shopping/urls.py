"""Shopping API router (mounted at ``api/shopping/`` by config/urls.py).

    /api/shopping/lists/                  -> list (?trip=) / create
    /api/shopping/lists/{id}/             -> retrieve (ETag, polled) / patch / soft-delete
    /api/shopping/lists/{id}/items/       -> bulk quick-add
    /api/shopping/lists/{id}/presence/    -> heartbeat
    /api/shopping/lists/{id}/checkout/    -> «Мы на кассе» (one transaction)
    /api/shopping/items/{id}/             -> patch (tick / text) / soft-delete

FLAT routes under their own prefix, mirroring the expense router: ``trip`` is resolved from the
payload/query, every route is membership-scoped, and the prefix is a namespace no other app
registers — so nothing here can collide with the ``trips``/``expenses`` routers mounted at
``api/``.
"""

from rest_framework.routers import DefaultRouter

from .views import ListItemViewSet, ShoppingListViewSet

router = DefaultRouter()
router.register("lists", ShoppingListViewSet, basename="shopping-list")
router.register("items", ListItemViewSet, basename="shopping-item")

urlpatterns = router.urls
