from rest_framework import viewsets, status
from rest_framework.decorators import action
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from django_filters.rest_framework import DjangoFilterBackend
from .models import Trip, TripStop
from .serializers import TripSerializer, TripStopSerializer
from . import lifecycle
from permissions.permissions import HasModuleAccess, get_org_role, STAFF_ROLES
from permissions.models import PermissionGroup, RolePermission


def _error(exc):
    return Response(exc.as_response_data(), status=status.HTTP_400_BAD_REQUEST)


class TripViewSet(viewsets.ModelViewSet):
    module = PermissionGroup.Module.DISPATCH
    permission_classes = [HasModuleAccess]
    # Driver actions; each one checks the caller is the trip's driver
    action_access = {'start_trip': RolePermission.AccessLevel.VIEW, 'finish_trip': RolePermission.AccessLevel.VIEW, 'complete_stop': RolePermission.AccessLevel.VIEW}
    serializer_class = TripSerializer
    queryset = Trip.objects.all()
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["status", "vehicle", "driver"]

    def get_queryset(self):
        queryset = Trip.objects.filter(
            organization=self.request.user.current_organization
        ).select_related("vehicle", "driver__user", "organization").prefetch_related(
            "stops__shipment"
        ).order_by("-created_at")

        role = get_org_role(self.request.user)
        if role == 'driver':
            queryset = queryset.filter(driver__user=self.request.user)
        elif role == 'manager':
            # Managers only follow trips that are on the road
            queryset = queryset.filter(status=Trip.Status.IN_PROGRESS)
        return queryset

    def perform_create(self, serializer):
        serializer.save(organization=self.request.user.current_organization)

    def _require_assigned_driver(self, trip, verb):
        if trip.driver.user_id != self.request.user.id:
            return Response(
                {'error': f'Only the assigned driver can {verb} this trip'},
                status=status.HTTP_403_FORBIDDEN,
            )
        return None

    @action(detail=True, methods=['post'], url_path='start')
    def start_trip(self, request, pk=None):
        """Start a trip (driver action)."""
        trip = self.get_object()
        denied = self._require_assigned_driver(trip, 'start')
        if denied:
            return denied
        try:
            trip = lifecycle.start_trip(trip)
        except lifecycle.DispatchError as e:
            return _error(e)
        return Response(TripSerializer(trip).data)

    @action(detail=True, methods=['post'], url_path='finish')
    def finish_trip(self, request, pk=None):
        """Finish a trip (driver action). Remaining in-transit shipments are marked delivered."""
        trip = self.get_object()
        denied = self._require_assigned_driver(trip, 'finish')
        if denied:
            return denied
        try:
            trip = lifecycle.finish_trip(trip)
        except lifecycle.DispatchError as e:
            return _error(e)
        return Response(TripSerializer(trip).data)

    @action(detail=True, methods=['post'], url_path='cancel')
    def cancel_trip(self, request, pk=None):
        """Cancel a trip (dispatch action). Un-delivered shipments go back to pending."""
        trip = self.get_object()
        if not request.user.is_superuser and get_org_role(request.user) not in STAFF_ROLES:
            return Response({'error': 'Only dispatch staff can cancel trips'}, status=status.HTTP_403_FORBIDDEN)
        try:
            trip = lifecycle.cancel_trip(trip, reason=request.data.get('reason', ''))
        except lifecycle.DispatchError as e:
            return _error(e)
        return Response(TripSerializer(trip).data)

    @action(
        detail=True, methods=['post'], url_path=r'stops/(?P<stop_id>[^/.]+)/complete',
        parser_classes=[JSONParser, MultiPartParser, FormParser],
    )
    def complete_stop(self, request, pk=None, stop_id=None):
        """Driver completes a pickup/dropoff. Dropoffs take proof of delivery:
        recipient_name (required), signature (PNG data URL), photo (file), notes —
        or failed=true with failure_reason."""
        trip = self.get_object()
        denied = self._require_assigned_driver(trip, 'update')
        if denied:
            return denied
        stop = trip.stops.filter(pk=stop_id).first()
        if stop is None:
            return Response({'error': 'Stop not found on this trip'}, status=status.HTTP_404_NOT_FOUND)

        data = request.data
        failed = str(data.get('failed', '')).lower() in ('1', 'true', 'yes')
        try:
            lifecycle.complete_stop(
                stop,
                lat=data.get('lat') or None,
                lng=data.get('lng') or None,
                recipient_name=(data.get('recipient_name') or '').strip(),
                signature=data.get('signature') or '',
                photo=request.FILES.get('photo'),
                notes=data.get('notes') or '',
                failed=failed,
                failure_reason=(data.get('failure_reason') or '').strip(),
            )
        except lifecycle.DispatchError as e:
            return _error(e)
        trip.refresh_from_db()
        return Response(TripSerializer(trip, context={'request': request}).data)


class TripStopViewSet(viewsets.ModelViewSet):
    module = PermissionGroup.Module.DISPATCH
    permission_classes = [HasModuleAccess]
    serializer_class = TripStopSerializer
    queryset = TripStop.objects.all()
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["trip", "stop_type"]

    def get_queryset(self):
        queryset = TripStop.objects.filter(
            trip__organization=self.request.user.current_organization
        ).select_related("trip", "shipment")
        if get_org_role(self.request.user) == 'driver':
            queryset = queryset.filter(trip__driver__user=self.request.user)
        return queryset
