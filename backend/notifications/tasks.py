"""Celery task module for autodiscovery; the tasks themselves live in services.py."""
from .services import (  # noqa: F401
    cleanup_old_notifications,
    retry_failed_notifications,
    send_daily_digest,
    send_email_notification,
    send_sms_notification,
)
