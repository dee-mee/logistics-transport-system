from datetime import timedelta
from rest_framework import viewsets, filters, status
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.views import APIView
from django_filters.rest_framework import DjangoFilterBackend
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from .models import Customer, PriceList, Shipment, ShipmentMessage
from .serializers import CustomerSerializer, PriceListSerializer, ShipmentMessageSerializer, ShipmentSerializer
from . import pricing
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
    # Drivers may start their own shipment; customers book, rate and chat about their own.
    # (Object permissions and the actions themselves limit each to their own shipments.)
    action_access = {
        'start_tracking': RolePermission.AccessLevel.VIEW,
        'quote': RolePermission.AccessLevel.VIEW,
        'book': RolePermission.AccessLevel.VIEW,
        'rate': RolePermission.AccessLevel.VIEW,
        'messages': RolePermission.AccessLevel.VIEW,
        'nearby_trucks': RolePermission.AccessLevel.VIEW,
    }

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
        elif customer is None:
            raise ValidationError({'customer': 'Choose the customer for this shipment'})
        elif customer.organization_id != org.id:
            raise ValidationError({'customer': 'Customer does not belong to your organization'})
        extra = _priced(org, serializer.validated_data, keep_price=get_org_role(user) != 'customer')
        shipment = serializer.save(organization=org, customer=customer, status=Shipment.Status.PENDING, **extra)
        lifecycle.record_event(shipment, shipment.status, "Order created", shipment.pickup_lat, shipment.pickup_lng)

    def perform_update(self, serializer):
        if get_org_role(self.request.user) == 'customer':
            serializer.validated_data.pop('price', None)  # the price comes from the quote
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

    # ---- nearby trucks (customer home map) --------------------------------------

    NEARBY_FRESH = timedelta(minutes=15)
    NEARBY_LIMIT = 25

    @action(detail=False, methods=['get'])
    def nearby_trucks(self, request):
        """Free trucks of this company that reported recently, for the booking map.

        Positions are rounded to ~100 m and carry nothing that identifies the truck or
        driver, so customers see that trucks are around, not where a particular one is.
        """
        from fleet.models import Vehicle
        from tracking.models import VehicleLocationPing

        org = request.user.current_organization
        busy = Shipment.objects.filter(
            organization=org, status__in=[Shipment.Status.ASSIGNED, Shipment.Status.IN_TRANSIT],
            vehicle__isnull=False,
        ).values('vehicle_id')
        vehicles = (
            Vehicle.objects.filter(organization=org, status=Vehicle.Status.AVAILABLE)
            .exclude(id__in=busy)
        )
        since = timezone.now() - self.NEARBY_FRESH
        trucks = []
        for vehicle in vehicles:
            ping = (
                VehicleLocationPing.objects.filter(vehicle=vehicle, recorded_at__gte=since, lat__isnull=False, lng__isnull=False)
                .order_by('-recorded_at').first()
            )
            if ping is None or (ping.accuracy_m or 0) > 2000:  # city-level guesses would mislead
                continue
            trucks.append({
                'lat': round(float(ping.lat), 3),
                'lng': round(float(ping.lng), 3),
                'heading': round(float(ping.heading_deg) / 15) * 15 if ping.heading_deg is not None else None,
            })
            if len(trucks) >= self.NEARBY_LIMIT:
                break
        return Response({'trucks': trucks})

    # ---- quotes and booking ------------------------------------------------------

    @action(detail=False, methods=['post'])
    def quote(self, request):
        """Instant price: {pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, weight_kg, priority}."""
        try:
            pickup, dropoff, weight, priority = _quote_input(request.data)
        except ValueError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(pricing.quote(request.user.current_organization, pickup, dropoff, weight, priority))

    @action(detail=False, methods=['post'])
    def book(self, request):
        """A customer books a delivery at the quoted price (staff with order edit rights may too)."""
        if get_org_role(request.user) not in ('customer', 'owner', 'admin', 'dispatcher'):
            return Response({'error': 'Only customers and dispatch can book deliveries'}, status=status.HTTP_403_FORBIDDEN)
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            _quote_input(request.data)
        except ValueError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
        self.perform_create(serializer)
        return Response(serializer.data, status=status.HTTP_201_CREATED)

    # ---- dispatch ------------------------------------------------------------------

    @action(detail=True, methods=['get'])
    def suggest_drivers(self, request, pk=None):
        """Drivers who could take this shipment now, quickest to the pickup first."""
        from .assignment import suggest_drivers
        shipment = self.get_object()
        if get_org_role(request.user) in ('customer', 'driver'):
            return Response({'error': 'Not available for your role'}, status=status.HTTP_403_FORBIDDEN)
        return Response(suggest_drivers(shipment))

    # ---- after delivery --------------------------------------------------------------

    @action(detail=True, methods=['post'])
    def rate(self, request, pk=None):
        """The customer rates a delivered shipment once: {rating: 1-5, comment}."""
        shipment = self.get_object()
        if shipment.customer.user_id != request.user.id:
            return Response({'error': 'Only the customer can rate this delivery'}, status=status.HTTP_403_FORBIDDEN)
        if shipment.status != Shipment.Status.DELIVERED:
            return Response({'error': 'You can rate a delivery once it has arrived'}, status=status.HTTP_400_BAD_REQUEST)
        if shipment.rating is not None:
            return Response({'error': 'You have already rated this delivery'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            rating = int(request.data.get('rating'))
        except (TypeError, ValueError):
            rating = 0
        if not 1 <= rating <= 5:
            return Response({'error': 'rating must be 1 to 5'}, status=status.HTTP_400_BAD_REQUEST)
        shipment.rating = rating
        shipment.rating_comment = (request.data.get('comment') or '')[:500]
        shipment.rated_at = timezone.now()
        shipment.save(update_fields=['rating', 'rating_comment', 'rated_at', 'updated_at'])
        return Response(ShipmentSerializer(shipment, context={'request': request}).data)

    # ---- chat ----------------------------------------------------------------------

    @action(detail=True, methods=['get', 'post'])
    def messages(self, request, pk=None):
        """Chat about one shipment between its customer, its driver and dispatch."""
        shipment = self.get_object()  # the queryset already limits drivers/customers to their own
        if request.method == 'GET':
            rows = shipment.messages.select_related('sender')
            return Response(ShipmentMessageSerializer(rows, many=True, context={'request': request}).data)

        body = (request.data.get('body') or '').strip()
        if not body:
            return Response({'error': 'Message is empty'}, status=status.HTTP_400_BAD_REQUEST)
        if shipment.status in (Shipment.Status.CANCELLED,) or (
            shipment.status == Shipment.Status.DELIVERED and shipment.delivered_at
            and timezone.now() - shipment.delivered_at > timezone.timedelta(days=7)
        ):
            return Response({'error': 'This conversation is closed'}, status=status.HTTP_400_BAD_REQUEST)
        message = ShipmentMessage.objects.create(
            shipment=shipment, sender=request.user, sender_role=get_org_role(request.user) or '', body=body[:2000],
        )
        from .chat import message_sent
        message_sent(message)
        return Response(ShipmentMessageSerializer(message, context={'request': request}).data, status=status.HTTP_201_CREATED)


def _quote_input(data):
    """Validate quote/booking fields; raises ValueError with a readable message."""
    try:
        pickup = (float(data.get('pickup_lat')), float(data.get('pickup_lng')))
        dropoff = (float(data.get('dropoff_lat')), float(data.get('dropoff_lng')))
    except (TypeError, ValueError):
        raise ValueError('Pick both the pickup and drop-off locations')
    for lat, lng in (pickup, dropoff):
        if not (-90 <= lat <= 90 and -180 <= lng <= 180):
            raise ValueError('Coordinates are out of range')
    try:
        weight = float(data.get('weight_kg') or 0)
    except (TypeError, ValueError):
        raise ValueError('weight_kg must be a number')
    if weight < 0 or weight > float(pricing.MAX_WEIGHT_KG):
        raise ValueError(f'Weight must be between 0 and {pricing.MAX_WEIGHT_KG:.0f} kg')
    priority = data.get('priority') or 'standard'
    if priority not in Shipment.Priority.values:
        raise ValueError('Unknown priority')
    return pickup, dropoff, weight, priority


def _priced(organization, data, keep_price):
    """Quote fields for a new shipment. Staff may set their own price; customers get the quote."""
    if data.get('pickup_lat') is None or data.get('dropoff_lat') is None:
        return {}
    q = pricing.quote(
        organization,
        (float(data['pickup_lat']), float(data['pickup_lng'])),
        (float(data['dropoff_lat']), float(data['dropoff_lng'])),
        data.get('weight_kg') or 0,
        data.get('priority') or 'standard',
    )
    extra = {'quote': q, 'distance_km': q['distance_km']}
    if not (keep_price and data.get('price') is not None):
        extra['price'] = q['total']
    return extra


class PriceListView(APIView):
    """GET the organization's price list (anyone in it); PATCH it (owners and admins)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(PriceListSerializer(pricing.price_list_for(request.user.current_organization)).data)

    def patch(self, request):
        if get_org_role(request.user) not in ('owner', 'admin'):
            return Response({'error': 'Only owners and admins can change prices'}, status=status.HTTP_403_FORBIDDEN)
        price_list = pricing.price_list_for(request.user.current_organization)
        serializer = PriceListSerializer(price_list, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)
