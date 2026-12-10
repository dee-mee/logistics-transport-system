import json

from rest_framework import viewsets, permissions, status
from rest_framework.permissions import IsAuthenticated
from rest_framework.views import APIView
from rest_framework.decorators import action
from rest_framework.response import Response
from django_filters.rest_framework import DjangoFilterBackend
from .models import Notification, NotificationPreference
from .serializers import NotificationSerializer, NotificationPreferenceSerializer


class NotificationViewSet(viewsets.ModelViewSet):
    """ViewSet for managing user notifications."""
    permission_classes = [permissions.IsAuthenticated]
    serializer_class = NotificationSerializer
    queryset = Notification.objects.all()
    
    def get_queryset(self):
        qs = Notification.objects.filter(user=self.request.user).order_by('-created_at')
        # One alert is stored once per channel it went out on (in-app, email, SMS). The
        # email/SMS rows are delivery records; the bell shows each alert once, as in-app.
        if 'channel' not in self.request.query_params:
            qs = qs.filter(channel=Notification.Channel.IN_APP)
        return qs
    
    def perform_create(self, serializer):
        serializer.save(user=self.request.user)
    
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["type", "read", "delivery_status", "channel"]
    
    @action(detail=False, methods=['post'])
    def mark_all_read(self, request):
        """Mark all notifications as read for the current user."""
        count = self.get_queryset().update(read=True)
        return Response({'message': f'Marked {count} notifications as read'})
    
    @action(detail=True, methods=['post'])
    def mark_read(self, request, pk=None):
        """Mark a specific notification as read."""
        notification = self.get_object()
        notification.read = True
        notification.save()
        return Response(NotificationSerializer(notification).data)
    
    @action(detail=False, methods=['get'])
    def unread_count(self, request):
        """Get count of unread notifications."""
        count = self.get_queryset().filter(read=False).count()
        return Response({'unread_count': count})


class NotificationPreferenceViewSet(viewsets.ModelViewSet):
    """ViewSet for managing user notification preferences."""
    permission_classes = [permissions.IsAuthenticated]
    serializer_class = NotificationPreferenceSerializer
    
    def get_queryset(self):
        return NotificationPreference.objects.filter(user=self.request.user)
    
    def perform_create(self, serializer):
        serializer.save(user=self.request.user)
    
    @action(detail=False, methods=['get', 'put'])
    def my_preferences(self, request):
        """Get or update current user's notification preferences."""
        if request.method == 'GET':
            preferences, created = NotificationPreference.objects.get_or_create(
                user=request.user
            )
            serializer = self.get_serializer(preferences)
            return Response(serializer.data)
        else:
            preferences, created = NotificationPreference.objects.get_or_create(
                user=request.user
            )
            serializer = self.get_serializer(preferences, data=request.data, partial=True)
            if serializer.is_valid():
                serializer.save()
                return Response(serializer.data)
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class PushDeviceView(APIView):
    """Register (POST) or forget (DELETE) this browser/phone for push notifications.

    POST {"platform": "web"|"android"|"ios", "token": "<FCM token or Web Push subscription JSON>"}
    DELETE {"token": "..."}
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from . import push
        from django.conf import settings
        return Response({
            'web_push_public_key': settings.WEB_PUSH_VAPID_PUBLIC_KEY if push.web_push_enabled() else None,
            'fcm_enabled': push.fcm_enabled(),
        })

    def post(self, request):
        from . import push
        from .models import PushDevice

        platform = request.data.get('platform')
        token = request.data.get('token')
        if isinstance(token, dict):
            token = json.dumps(token)
        if platform not in PushDevice.Platform.values or not isinstance(token, str) or not 10 <= len(token) <= 4096:
            return Response({'error': 'platform and token are required'}, status=status.HTTP_400_BAD_REQUEST)
        if platform == PushDevice.Platform.WEB:
            try:
                subscription = json.loads(token)
                assert subscription['endpoint'].startswith('https://') and subscription['keys']['p256dh']
            except (ValueError, KeyError, TypeError, AssertionError):
                return Response({'error': 'token must be a Web Push subscription'}, status=status.HTTP_400_BAD_REQUEST)

        # A device belongs to whoever signed in on it last
        device, created = PushDevice.objects.update_or_create(
            token_hash=push.token_hash(token),
            defaults={
                'user': request.user, 'platform': platform, 'token': token,
                'user_agent': request.META.get('HTTP_USER_AGENT', '')[:255],
            },
        )
        return Response({'id': device.id, 'created': created},
                        status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    def delete(self, request):
        from . import push
        from .models import PushDevice

        token = request.data.get('token')
        if isinstance(token, dict):
            token = json.dumps(token)
        if not isinstance(token, str):
            return Response({'error': 'token is required'}, status=status.HTTP_400_BAD_REQUEST)
        PushDevice.objects.filter(user=request.user, token_hash=push.token_hash(token)).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
