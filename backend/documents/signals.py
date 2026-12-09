from django.db.models.signals import post_save, post_delete
from django.dispatch import receiver
from django.utils import timezone
from django.core.exceptions import ValidationError
from django.db.models import Q
from datetime import timedelta
import logging

from .models import Document, DocumentVerificationLog
from notifications.services import NotificationService
from notifications.models import Notification

logger = logging.getLogger(__name__)


@receiver(post_save, sender=Document)
def document_created_or_updated(sender, instance, created, **kwargs):
    """Handle document creation and updates."""
    if created:
        # Log document upload
        DocumentVerificationLog.objects.create(
            document=instance,
            action=DocumentVerificationLog.Action.UPLOADED,
            notes='Document uploaded successfully'
        )
        
        # Check if document is already expired
        if instance.expiry_date and instance.is_expired():
            DocumentVerificationLog.objects.create(
                document=instance,
                action=DocumentVerificationLog.Action.EXPIRED,
                notes='Document was already expired at upload time'
            )


@receiver(post_delete, sender=Document)
def document_deleted(sender, instance, **kwargs):
    """Log document deletion."""
    try:
        DocumentVerificationLog.objects.create(
            document_id=instance.id,  # Use ID since instance is being deleted
            action='deleted',
            notes=f'Document deleted: {instance.title}'
        )
    except Exception as e:
        logger.error(f"Failed to log document deletion: {e}")


def check_and_send_expiry_notifications():
    """Check for expiring and expired documents and send notifications."""
    today = timezone.now().date()
    
    # Check for documents expiring in the next 30 days
    thirty_days_from_now = today + timedelta(days=30)
    
    expiring_documents = Document.objects.filter(
        expiry_date__lte=thirty_days_from_now,
        expiry_date__gte=today,
        last_reminder_sent__isnull=True
    )
    
    for document in expiring_documents:
        try:
            # Send notification to relevant users
            send_document_expiry_notification(document, 'expiring_soon')
            
            # Update last reminder sent
            document.last_reminder_sent = timezone.now()
            document.save(update_fields=['last_reminder_sent'])
            
            # Log the reminder
            DocumentVerificationLog.objects.create(
                document=document,
                action=DocumentVerificationLog.Action.REMINDER_SENT,
                notes=f'Expiry reminder sent for document expiring on {document.expiry_date}'
            )
            
        except Exception as e:
            logger.error(f"Failed to send expiry notification for document {document.id}: {e}")
    
    # Check for expired documents
    expired_documents = Document.objects.filter(
        expiry_date__lt=today,
        status=Document.Status.VALID
    )
    
    for document in expired_documents:
        try:
            # Update status to expired
            document.status = Document.Status.EXPIRED
            document.save(update_fields=['status'])
            
            # Send notification
            send_document_expiry_notification(document, 'expired')
            
            # Log the expiry
            DocumentVerificationLog.objects.create(
                document=document,
                action=DocumentVerificationLog.Action.EXPIRED,
                notes=f'Document expired on {document.expiry_date}'
            )
            
        except Exception as e:
            logger.error(f"Failed to process expired document {document.id}: {e}")


def send_document_expiry_notification(document, expiry_type):
    """Tell the people who have to act on an expiring or expired document.

    Recipients: whoever the document belongs to (the user, or the drivers of the vehicle)
    plus the organization's owners, admins and managers. Returns how many people were notified.
    """
    from accounts.models import User
    from fleet.models import Vehicle
    from organizations.models import Organization, OrganizationUser

    today = timezone.now().date()
    doc_name = document.get_document_type_display()
    if document.expiry_date is None:
        when = "has no expiry date"
    elif document.expiry_date < today:
        when = f"expired on {document.expiry_date:%d %b %Y}"
    else:
        days = (document.expiry_date - today).days
        when = "expires today" if days == 0 else f"expires on {document.expiry_date:%d %b %Y} ({days} day{'s' if days != 1 else ''} left)"
    heading = 'Expired' if expiry_type == 'expired' else 'Expiring Soon'

    owners = []  # users the document belongs to
    organization = document.organization
    owner_text = staff_text = None  # what the document is, worded for each audience
    try:
        if document.entity_type == Document.EntityType.USER:
            user = User.objects.filter(id=document.entity_id).first()
            if user:
                owners.append(user)
                owner_text = f"Your {doc_name}"
                staff_text = f"{user.get_full_name() or user.username}'s {doc_name}"
                organization = organization or user.current_organization
        elif document.entity_type == Document.EntityType.VEHICLE:
            vehicle = Vehicle.objects.filter(id=document.entity_id).first()
            if vehicle:
                owners.extend(d.user for d in vehicle.drivers.select_related('user') if d.user_id)
                owner_text = staff_text = f"The {doc_name} for vehicle {vehicle.plate_number}"
                organization = organization or vehicle.organization
        elif document.entity_type == Document.EntityType.ORGANIZATION:
            org = Organization.objects.filter(id=document.entity_id).first()
            if org:
                owner_text = staff_text = f"The {doc_name} for {org.name}"
                organization = organization or org
    except (ValueError, TypeError, ValidationError):  # malformed entity_id
        pass

    if staff_text is None:
        logger.error(f"Could not find what document {document.id} belongs to ({document.entity_type} {document.entity_id})")
        return 0

    recipients = {u.id: u for u in owners}
    if organization is not None:
        staff = OrganizationUser.objects.filter(
            organization=organization, is_active=True,
            role__in=[OrganizationUser.Role.OWNER, OrganizationUser.Role.ADMIN, OrganizationUser.Role.MANAGER],
        ).select_related('user')
        for member in staff:
            recipients.setdefault(member.user_id, member.user)

    sent = 0
    owner_ids = {u.id for u in owners}
    for user in recipients.values():
        text = owner_text if user.id in owner_ids else staff_text
        message = f"{text} {when}. Please renew it and upload the new copy."
        try:
            NotificationService.send_notification(
                user=user,
                notification_type=Notification.NotificationType.DOCUMENT_EXPIRY,
                title=f"Document {heading}",
                message=message,
                related_object_type='Document',
                related_object_id=document.id,
            )
            sent += 1
        except Exception as e:
            logger.error(f"Failed to send expiry notification for document {document.id} to user {user.id}: {e}")
    return sent
