from django.urls import path
from rest_framework.routers import DefaultRouter
from .views import NotificationViewSet, NotificationPreferenceViewSet, PushDeviceView

router = DefaultRouter()
router.register("", NotificationViewSet, basename='notification')
router.register("preferences", NotificationPreferenceViewSet, basename='notification-preference')

# The push path goes first: the notification router is mounted at the root of this prefix
urlpatterns = [
    path('push/devices/', PushDeviceView.as_view(), name='push-devices'),
] + router.urls
