"""Safaricom Daraja: M-Pesa Express (STK Push).

Settings (backend/.env):
  MPESA_ENVIRONMENT      sandbox | production
  MPESA_CONSUMER_KEY / MPESA_CONSUMER_SECRET   from the Daraja app
  MPESA_SHORTCODE        paybill (or the store number for a till)
  MPESA_PASSKEY          the Lipa na M-Pesa Online passkey
  MPESA_TRANSACTION_TYPE CustomerPayBillOnline (paybill) | CustomerBuyGoodsOnline (till)
  MPESA_PARTY_B          the till number when using a till; defaults to the shortcode
  MPESA_CALLBACK_BASE_URL  public https address of this backend, e.g. https://api.example.co.ke
  MPESA_CALLBACK_TOKEN   a long random secret that makes the callback URL unguessable
"""
import base64
import re
from datetime import datetime
from zoneinfo import ZoneInfo

import requests
from django.conf import settings
from django.core.cache import cache

URLS = {
    'sandbox': 'https://sandbox.safaricom.co.ke',
    'production': 'https://api.safaricom.co.ke',
}
NAIROBI = ZoneInfo('Africa/Nairobi')
TIMEOUT = 20


class MpesaError(Exception):
    pass


def configured():
    return all(getattr(settings, name, '') for name in (
        'MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET', 'MPESA_SHORTCODE', 'MPESA_PASSKEY',
        'MPESA_CALLBACK_BASE_URL', 'MPESA_CALLBACK_TOKEN',
    ))


def normalize_phone(raw):
    """07XX / 01XX / +2547XX / 2547XX -> 2547XXXXXXXX. Raises ValueError for anything else."""
    digits = re.sub(r'\D', '', str(raw or ''))
    if digits.startswith('0') and len(digits) == 10:
        digits = '254' + digits[1:]
    elif len(digits) == 9 and digits[0] in '17':
        digits = '254' + digits
    if not re.fullmatch(r'254[17]\d{8}', digits):
        raise ValueError('Enter a Safaricom number like 0712 345 678')
    return digits


def _base():
    return URLS.get(settings.MPESA_ENVIRONMENT, URLS['sandbox'])


def _token():
    key = f"mpesa:token:{settings.MPESA_ENVIRONMENT}:{settings.MPESA_CONSUMER_KEY[:6]}"
    token = cache.get(key)
    if token:
        return token
    response = requests.get(
        f"{_base()}/oauth/v1/generate?grant_type=client_credentials",
        auth=(settings.MPESA_CONSUMER_KEY, settings.MPESA_CONSUMER_SECRET), timeout=TIMEOUT,
    )
    if not response.ok:
        raise MpesaError(f"M-Pesa login failed ({response.status_code})")
    data = response.json()
    cache.set(key, data['access_token'], int(data.get('expires_in', 3599)) - 60)
    return data['access_token']


def _password(timestamp):
    raw = f"{settings.MPESA_SHORTCODE}{settings.MPESA_PASSKEY}{timestamp}"
    return base64.b64encode(raw.encode()).decode()


def _post(path, body):
    response = requests.post(
        f"{_base()}{path}", json=body, timeout=TIMEOUT,
        headers={'Authorization': f"Bearer {_token()}"},
    )
    try:
        data = response.json()
    except ValueError:
        data = {}
    if not response.ok:
        raise MpesaError(data.get('errorMessage') or f"M-Pesa request failed ({response.status_code})")
    return data


def callback_url():
    return f"{settings.MPESA_CALLBACK_BASE_URL.rstrip('/')}/api/payments/mpesa/callback/{settings.MPESA_CALLBACK_TOKEN}/"


def stk_push(phone, amount, reference, description):
    """Send the PIN prompt to the customer's phone. Returns Daraja's response."""
    timestamp = datetime.now(NAIROBI).strftime('%Y%m%d%H%M%S')
    data = _post('/mpesa/stkpush/v1/processrequest', {
        'BusinessShortCode': settings.MPESA_SHORTCODE,
        'Password': _password(timestamp),
        'Timestamp': timestamp,
        'TransactionType': settings.MPESA_TRANSACTION_TYPE,
        'Amount': int(amount),
        'PartyA': phone,
        'PartyB': settings.MPESA_PARTY_B or settings.MPESA_SHORTCODE,
        'PhoneNumber': phone,
        'CallBackURL': callback_url(),
        'AccountReference': reference[:12],
        'TransactionDesc': description[:13],
    })
    if str(data.get('ResponseCode')) != '0':
        raise MpesaError(data.get('CustomerMessage') or data.get('ResponseDescription') or 'M-Pesa refused the request')
    return data


def stk_query(checkout_request_id):
    """Ask Safaricom how an STK Push ended (for when the callback never arrives)."""
    timestamp = datetime.now(NAIROBI).strftime('%Y%m%d%H%M%S')
    return _post('/mpesa/stkpushquery/v1/query', {
        'BusinessShortCode': settings.MPESA_SHORTCODE,
        'Password': _password(timestamp),
        'Timestamp': timestamp,
        'CheckoutRequestID': checkout_request_id,
    })
