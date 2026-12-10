from django.urls import path
from rest_framework.routers import DefaultRouter
from .views import CustomerViewSet, PriceListView, ShipmentViewSet

router = DefaultRouter()
router.register("customers", CustomerViewSet)
router.register("shipments", ShipmentViewSet)

urlpatterns = [
    path("price-list/", PriceListView.as_view(), name="price-list"),
] + router.urls
