from django.urls import path, re_path

from .consumers import LiveConsumer, TrackingConsumer

websocket_urlpatterns = [
    path('ws/live/', LiveConsumer.as_asgi()),
    re_path(r'^ws/track/(?P<code>[A-Za-z0-9-]{4,40})/$', TrackingConsumer.as_asgi()),
]
