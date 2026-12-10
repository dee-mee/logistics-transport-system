"""Instant delivery quotes.

The price is worked out from the truck road distance (routes.road_network, which keeps
trucks off restricted roads), the weight and the priority, using the organization's
PriceList. Every quote carries its breakdown so customers can see what they pay for, and
the same breakdown is stored on the shipment when it's booked.
"""
from decimal import ROUND_HALF_UP, Decimal
from types import SimpleNamespace

from routes import planning, road_network

MAX_WEIGHT_KG = Decimal('40000')  # a fully loaded articulated truck


def price_list_for(organization):
    from .models import PriceList
    price_list, _ = PriceList.objects.get_or_create(organization=organization)
    return price_list


def _money(value):
    # Round to whole shillings: nobody quotes freight in cents
    return Decimal(value).quantize(Decimal('1'), rounding=ROUND_HALF_UP)


def quote(organization, pickup, dropoff, weight_kg, priority='standard'):
    """Price for moving `weight_kg` from pickup (lat, lng) to dropoff (lat, lng).

    Returns a dict with the breakdown; 'total' is what the customer pays (VAT included).
    """
    price_list = price_list_for(organization)
    # A just-created price list still holds its defaults as plain ints/floats
    prices = SimpleNamespace(
        currency=price_list.currency,
        **{field: Decimal(str(getattr(price_list, field)))
           for field in ('base_fee', 'per_km', 'per_tonne_km', 'minimum_charge',
                         'express_multiplier', 'urgent_multiplier', 'vat_percent')},
    )
    weight_kg = max(Decimal(str(weight_kg or 0)), Decimal('0'))

    route = road_network.truck_route([pickup, dropoff])
    if route:
        km, minutes, on_roads = Decimal(str(route['km'])), route['minutes'], True
    else:
        estimate = planning.haversine_km(*pickup, *dropoff) * planning.ROAD_FACTOR
        km, minutes, on_roads = Decimal(str(round(estimate, 1))), planning.estimate_minutes(estimate), False

    tonnes = weight_kg / 1000
    distance_charge = prices.per_km * km
    weight_charge = prices.per_tonne_km * tonnes * km
    base = prices.base_fee + distance_charge + weight_charge
    minimum_applied = base < prices.minimum_charge
    base = max(base, prices.minimum_charge)

    multiplier = {
        'express': prices.express_multiplier,
        'urgent': prices.urgent_multiplier,
    }.get(priority, Decimal('1'))
    priority_charge = base * (multiplier - 1)
    subtotal = base + priority_charge
    vat = subtotal * prices.vat_percent / 100
    total = subtotal + vat

    return {
        'currency': prices.currency,
        'distance_km': float(round(km, 1)),
        'duration_minutes': minutes,
        'on_roads': on_roads,
        'weight_kg': float(weight_kg),
        'priority': priority,
        'lines': [
            {'label': 'Booking fee', 'amount': float(_money(prices.base_fee))},
            {'label': f'Distance ({km:.1f} km)', 'amount': float(_money(distance_charge))},
            {'label': f'Weight ({tonnes:.2f} t over {km:.1f} km)', 'amount': float(_money(weight_charge))},
            *([{'label': 'Minimum charge top-up', 'amount': float(_money(prices.minimum_charge - (prices.base_fee + distance_charge + weight_charge)))}] if minimum_applied else []),
            *([{'label': f'{priority.title()} delivery', 'amount': float(_money(priority_charge))}] if priority_charge else []),
            {'label': f'VAT ({prices.vat_percent.normalize()}%)', 'amount': float(_money(vat))},
        ],
        'subtotal': float(_money(subtotal)),
        'vat': float(_money(vat)),
        'total': float(_money(total)),
    }
