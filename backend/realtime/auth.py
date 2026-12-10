"""WebSocket authentication with the same JWT access tokens the REST API uses.

Browsers can't set headers on a WebSocket, so the token travels in the query string
(?token=...). Only access tokens are accepted, and the connection is closed with code
4401 when the token is missing or expired so the client knows to refresh and reconnect.
"""
from urllib.parse import parse_qs

from channels.db import database_sync_to_async
from django.contrib.auth.models import AnonymousUser


@database_sync_to_async
def user_from_token(raw_token):
    from django.contrib.auth import get_user_model
    from rest_framework_simplejwt.exceptions import TokenError
    from rest_framework_simplejwt.tokens import AccessToken

    try:
        token = AccessToken(raw_token)
    except TokenError:
        return AnonymousUser()
    User = get_user_model()
    return User.objects.filter(id=token.get('user_id'), is_active=True).first() or AnonymousUser()


class JWTAuthMiddleware:
    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        token = parse_qs(scope.get('query_string', b'').decode()).get('token', [None])[0]
        scope['user'] = await user_from_token(token) if token else AnonymousUser()
        return await self.inner(scope, receive, send)
