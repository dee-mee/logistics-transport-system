"""Revenue figures: the organization's money, so only for owners, admins and managers."""
from datetime import timedelta
from decimal import Decimal

from django.db.models import Count, Q, Sum
from django.db.models.functions import TruncMonth
from django.utils import timezone

FINANCE_ROLES = ('owner', 'admin', 'manager')


def can_see_revenue(user):
    from permissions.permissions import get_org_role
    return bool(user and user.is_authenticated and get_org_role(user) in FINANCE_ROLES)


def _total(qs, field='price'):
    return float(qs.aggregate(t=Sum(field))['t'] or Decimal('0'))


def _month_start(dt):
    return dt.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def _months_back(start, n):
    """The first day of the month n months before `start` (a month start)."""
    for _ in range(n):
        start = _month_start(start - timedelta(days=1))
    return start


def revenue_summary(organization, months=6):
    """
    billed      = price of shipments delivered in the period (earned)
    collected   = money received (M-Pesa) in the period
    outstanding = delivered but not yet paid, all time
    pipeline    = price of active shipments not yet delivered
    """
    from orders.models import Shipment
    from payments.models import Payment

    now = timezone.localtime()
    this_month = _month_start(now)
    last_month = _months_back(this_month, 1)
    first = _months_back(this_month, months - 1)

    shipments = Shipment.objects.filter(organization=organization)
    delivered = shipments.filter(status=Shipment.Status.DELIVERED, delivered_at__isnull=False)
    paid = shipments.filter(payment_status=Shipment.PaymentStatus.PAID, paid_at__isnull=False)

    def period(start, end=None):
        d = delivered.filter(delivered_at__gte=start)
        p = paid.filter(paid_at__gte=start)
        if end:
            d, p = d.filter(delivered_at__lt=end), p.filter(paid_at__lt=end)
        return {'billed': _total(d), 'collected': _total(p), 'deliveries': d.count()}

    current = period(this_month)
    previous = period(last_month, this_month)

    def change(key):
        before = previous[key]
        return None if not before else round((current[key] - before) / before * 100, 1)

    billed_by_month = {
        row['m'].date().isoformat(): row
        for row in delivered.filter(delivered_at__gte=first).annotate(m=TruncMonth('delivered_at'))
        .values('m').annotate(total=Sum('price'), n=Count('id'))
    }
    collected_by_month = {
        row['m'].date().isoformat(): row
        for row in paid.filter(paid_at__gte=first).annotate(m=TruncMonth('paid_at'))
        .values('m').annotate(total=Sum('price'))
    }
    series = []
    month = first
    for _ in range(months):
        key = month.date().isoformat()
        b, c = billed_by_month.get(key), collected_by_month.get(key)
        series.append({
            'month': key,
            'label': month.strftime('%b %Y'),
            'billed': float(b['total'] or 0) if b else 0.0,
            'collected': float(c['total'] or 0) if c else 0.0,
            'deliveries': b['n'] if b else 0,
        })
        month = _month_start(month + timedelta(days=32))

    unpaid = delivered.exclude(payment_status=Shipment.PaymentStatus.PAID)
    active = shipments.filter(status__in=[
        Shipment.Status.PENDING, Shipment.Status.CONFIRMED, Shipment.Status.ASSIGNED, Shipment.Status.IN_TRANSIT,
    ])

    top_customers = [
        {
            'customer': row['customer__company_name'] or row['customer__contact_name'] or 'Unknown',
            'billed': float(row['billed'] or 0),
            'deliveries': row['n'],
            'unpaid': float(row['unpaid'] or 0),
        }
        for row in delivered.filter(delivered_at__gte=first)
        .values('customer', 'customer__company_name', 'customer__contact_name')
        .annotate(billed=Sum('price'), n=Count('id'),
                  unpaid=Sum('price', filter=~Q(payment_status=Shipment.PaymentStatus.PAID)))
        .order_by('-billed')[:5]
    ]

    recent_payments = [
        {
            'tracking_code': p.shipment.tracking_code,
            'amount': p.amount,
            'receipt': p.mpesa_receipt,
            'paid_at': p.completed_at.isoformat() if p.completed_at else None,
            'customer': (p.shipment.customer.company_name or p.shipment.customer.contact_name) if p.shipment.customer_id else '',
        }
        for p in Payment.objects.filter(organization=organization, status=Payment.Status.PAID)
        .select_related('shipment__customer').order_by('-completed_at')[:8]
    ]

    largest_unpaid = [
        {
            'id': str(s.id),
            'tracking_code': s.tracking_code,
            'customer': (s.customer.company_name or s.customer.contact_name) if s.customer_id else '',
            'amount': float(s.price or 0),
            'delivered_at': s.delivered_at.isoformat() if s.delivered_at else None,
        }
        for s in unpaid.select_related('customer').order_by('delivered_at')[:8]
    ]

    return {
        'currency': 'KES',
        'this_month': {**current, 'billed_change': change('billed'), 'collected_change': change('collected')},
        'last_month': previous,
        'outstanding': {'amount': _total(unpaid), 'shipments': unpaid.count()},
        'pipeline': {'amount': _total(active), 'shipments': active.count()},
        'months': series,
        'top_customers': top_customers,
        'recent_payments': recent_payments,
        'oldest_unpaid': largest_unpaid,
    }
