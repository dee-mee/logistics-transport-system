from rest_framework import viewsets, filters, status
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from django_filters.rest_framework import DjangoFilterBackend
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from .models import Customer, Shipment
from .serializers import CustomerSerializer, ShipmentSerializer
from dispatch import lifecycle
from permissions.permissions import HasModuleAccess, get_org_role
from permissions.models import PermissionGroup, RolePermission

# Status changes a dispatcher may make by hand from the shipment drawer. Assigning and
# starting go through their own endpoints so trips, drivers and vehicles stay in sync.
MANUAL_TRANSITIONS = {
    Shipment.Status.PENDING: {Shipment.Status.CONFIRMED, Shipment.Status.CANCELLED},
    Shipment.Status.CONFIRMED: {Shipment.Status.PENDING, Shipment.Status.CANCELLED},
    Shipment.Status.ASSIGNED: {Shipment.Status.CANCELLED},
    Shipment.Status.IN_TRANSIT: {Shipment.Status.DELIVERED, Shipment.Status.FAILED},
    Shipment.Status.FAILED: {Shipment.Status.PENDING},
    Shipment.Status.DELIVERED: set(),
    Shipment.Status.CANCELLED: {Shipment.Status.PENDING},
}


class CustomerViewSet(viewsets.ModelViewSet):
    module = PermissionGroup.Module.ORDERS
    permission_classes = [HasModuleAccess]
    serializer_class = CustomerSerializer
    queryset = Customer.objects.all()
    filter_backends = [filters.SearchFilter]
    search_fields = ["company_name", "contact_name", "contact_phone", "contact_email"]

    def get_queryset(self):
        queryset = Customer.objects.filter(
            organization=self.request.user.current_organization
        ).order_by("-created_at")
        if get_org_role(self.request.user) == 'customer':
            queryset = queryset.filter(user=self.request.user)
        return queryset

    def perform_create(self, serializer):
        customer = serializer.save(organization=self.request.user.current_organization)

        # If this customer has a user and that user's role is not 'customer', update it
        if customer.user and customer.user.role != 'customer':
            customer.user.role = 'customer'
            customer.user.save()


class ShipmentViewSet(viewsets.ModelViewSet):
    module = PermissionGroup.Module.ORDERS
    permission_classes = [HasModuleAccess]
    serializer_class = ShipmentSerializer
    queryset = Shipment.objects.all()
    # Drivers may start their own shipment (object permissions limit them to it)
    action_access = {'start_tracking': RolePermission.AccessLevel.VIEW}

    def get_serializer_context(self):
        context = super().get_serializer_context()
        context['include_eta'] = self.action == 'retrieve'
        return context
    filter_backends = [DjangoFilterBackend, filters.SearchFilter]
    filterset_fields = ["status", "priority", "customer", "driver", "vehicle"]
    search_fields = ["tracking_code", "pickup_address", "dropoff_address", "customer__contact_name", "customer__company_name"]

    def get_queryset(self):
        user = self.request.user
        queryset = (
            Shipment.objects.filter(organization=user.current_organization)
            .select_related("customer", "driver", "driver__user", "vehicle")
            .order_by("-created_at")
        )

        role = get_org_role(user)
        if role == 'driver':
            queryset = queryset.filter(driver__user=user)
        elif role == 'customer':
            queryset = queryset.filter(customer__user=user)

        # Default list view hides delivered shipments; ?include_delivered=true shows them
        if self.action == 'list':
            if self.request.query_params.get('exclude_delivered'):
                queryset = queryset.exclude(status=Shipment.Status.DELIVERED)
            elif not self.request.query_params.get('include_delivered'):
                queryset = queryset.exclude(status=Shipment.Status.DELIVERED)

        return queryset

    def perform_create(self, serializer):
        user = self.request.user
        org = user.current_organization
        customer = serializer.validated_data.get('customer')
        if get_org_role(user) == 'customer':
            customer = Customer.objects.filter(user=user, organization=org).first()
            if customer is None:
                raise ValidationError({'customer': 'Your account has no customer profile in this organization'})
        elif customer is not None and customer.organization_id != org.id:
            raise ValidationError({'customer': 'Customer does not belong to your organization'})
        shipment = serializer.save(organization=org, customer=customer, status=Shipment.Status.PENDING)
        lifecycle.record_event(shipment, shipment.status, "Order created", shipment.pickup_lat, shipment.pickup_lng)

    def perform_update(self, serializer):
        shipment = serializer.instance
        old_status = shipment.status
        new_status = serializer.validated_data.get('status', old_status)
        note = (self.request.data.get('note') or '').strip()

        if new_status == old_status:
            serializer.save()
            return

        if new_status not in MANUAL_TRANSITIONS.get(old_status, set()):
            hint = ''
            if new_status == Shipment.Status.ASSIGNED:
                hint = ' Use "Assign driver" instead.'
            elif new_status == Shipment.Status.IN_TRANSIT:
                hint = ' Start the trip or use "Start tracking" instead.'
            raise ValidationError({'status': f"Can't change a {old_status} shipment to {new_status}.{hint}"})

        try:
            if new_status == Shipment.Status.CANCELLED:
                serializer.save(status=old_status)
                lifecycle.cancel_shipment(shipment, reason=note)
            elif new_status == Shipment.Status.DELIVERED:
                serializer.save()
                lifecycle.mark_delivered_manually(shipment, recipient_name=self.request.data.get('recipient_name', ''))
            else:
                if new_status == Shipment.Status.FAILED and note:
                    serializer.save(failure_reason=note[:255])
                elif new_status == Shipment.Status.PENDING:
                    serializer.save(driver=None, vehicle=None)
                else:
                    serializer.save()
                lifecycle.record_event(shipment, new_status, note or f"Status set to {new_status.replace('_', ' ')}")
        except lifecycle.DispatchError as e:
            raise ValidationError({'status': e.message})

    def perform_destroy(self, instance):
        if instance.status not in (Shipment.Status.PENDING, Shipment.Status.CONFIRMED, Shipment.Status.CANCELLED):
            raise ValidationError({'error': 'Only pending or cancelled shipments can be deleted; cancel it first.'})
        instance.delete()

    @action(detail=True, methods=['post'])
    def assign_driver(self, request, pk=None):
        """Assign a driver and vehicle to a shipment and plan its trip."""
        from fleet.models import Driver, Vehicle

        shipment = self.get_object()
        driver_id = request.data.get('driver_id')
        vehicle_id = request.data.get('vehicle_id')
        scheduled_start = request.data.get('scheduled_start')
        org = request.user.current_organization

        if not driver_id:
            return Response({'error': 'Driver ID is required'}, status=status.HTTP_400_BAD_REQUEST)

        driver = Driver.objects.select_related('user').filter(id=driver_id).first()
        if driver is None:
            return Response({'error': 'Driver not found'}, status=status.HTTP_404_NOT_FOUND)
        if driver.organization_id != org.id:
            return Response({'error': 'Driver does not belong to your organization'}, status=status.HTTP_403_FORBIDDEN)

        vehicle = None
        if vehicle_id:
            vehicle = Vehicle.objects.filter(id=vehicle_id).first()
            if vehicle is None:
                return Response({'error': 'Vehicle not found'}, status=status.HTTP_404_NOT_FOUND)
            if vehicle.organization_id != org.id:
                return Response({'error': 'Vehicle does not belong to your organization'}, status=status.HTTP_403_FORBIDDEN)

        start_at = None
        if scheduled_start:
            start_at = parse_datetime(scheduled_start)
            if start_at is None:
                return Response({'error': 'scheduled_start must be an ISO datetime'}, status=status.HTTP_400_BAD_REQUEST)
            if timezone.is_naive(start_at):
                start_at = timezone.make_aware(start_at)

        try:
            lifecycle.assign_shipment(shipment, driver, vehicle, start_at)
        except lifecycle.DispatchError as e:
            return Response(e.as_response_data(), status=status.HTTP_400_BAD_REQUEST)
        shipment.refresh_from_db()
        return Response(ShipmentSerializer(shipment, context={'request': request}).data)

    @action(detail=True, methods=['post'])
    def start_tracking(self, request, pk=None):
        """Start an assigned shipment's trip (marks it in transit)."""
        shipment = self.get_object()
        try:
            shipment = lifecycle.start_shipment(shipment)
        except lifecycle.DispatchError as e:
            return Response(e.as_response_data(), status=status.HTTP_400_BAD_REQUEST)
        return Response(ShipmentSerializer(shipment, context={'request': request}).data)

    @action(detail=True, methods=['post'])
    def cancel(self, request, pk=None):
        shipment = self.get_object()
        try:
            shipment = lifecycle.cancel_shipment(shipment, reason=request.data.get('reason', ''))
        except lifecycle.DispatchError as e:
            return Response(e.as_response_data(), status=status.HTTP_400_BAD_REQUEST)
        return Response(ShipmentSerializer(shipment, context={'request': request}).data)
