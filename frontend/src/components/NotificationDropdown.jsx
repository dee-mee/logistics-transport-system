import { useState, useEffect } from 'react';
import { Bell, X, Check, AlertCircle, Info, CheckCircle } from 'lucide-react';
import client from '../api/client';
import LocationMapModal, { LocationLink } from './LocationMapModal';
import { useLiveEvent } from '../realtime/socket';
import { enableBrowserPush, useBrowserPushOffer } from '../native/push';

function NotificationDropdown() {
  const [isOpen, setIsOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [mapLocation, setMapLocation] = useState(null);
  const [offerPush, setOfferPush] = useBrowserPushOffer();

  useEffect(() => {
    loadNotifications();
    // New notifications arrive over the live socket; this only catches anything missed
    const interval = setInterval(loadNotifications, 120000);
    return () => clearInterval(interval);
  }, []);

  useLiveEvent('notification', () => loadNotifications());

  async function loadNotifications() {
    try {
      const response = await client.get('/notifications/').catch(() => ({ data: [] }));
      const notificationsData = response.data.results ?? response.data;
      setNotifications(notificationsData);
      setUnreadCount(notificationsData.filter(n => !n.read).length);
    } catch (error) {
      console.error('Error loading notifications:', error);
    }
  }

  async function markAsRead(notificationId) {
    try {
      await client.patch(`/notifications/${notificationId}/`, { read: true });
      loadNotifications();
    } catch (error) {
      console.error('Error marking notification as read:', error);
    }
  }

  async function markAllAsRead() {
    try {
      await client.post('/notifications/mark_all_read/');
      loadNotifications();
    } catch (error) {
      console.error('Error marking all notifications as read:', error);
    }
  }

  function getNotificationIcon(type) {
    switch (type) {
      case 'alert':
        return <AlertCircle size={16} className="text-red-500" />;
      case 'success':
        return <CheckCircle size={16} className="text-green-500" />;
      case 'info':
      default:
        return <Info size={16} className="text-blue-500" />;
    }
  }

  return (
    <div className="relative">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="relative p-2 hover:bg-white/10 rounded-lg transition-colors"
      >
        <Bell size={20} />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 bg-red-500 text-white text-xs rounded-full w-5 h-5 flex items-center justify-center">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <>
          <div 
            className="fixed inset-0 z-40" 
            onClick={() => setIsOpen(false)}
          />
          <div className="absolute right-0 top-12 w-80 bg-white rounded-lg shadow-xl z-50 max-h-96 overflow-hidden">
            <div className="p-4 border-b flex items-center justify-between">
              <h3 className="font-semibold text-gray-900">Notifications</h3>
              {unreadCount > 0 && (
                <button
                  onClick={markAllAsRead}
                  className="text-sm text-blue-600 hover:text-blue-700"
                >
                  Mark all as read
                </button>
              )}
            </div>
            
            {offerPush && (
              <div className="px-4 py-3 bg-blue-50 border-b text-sm flex items-center justify-between gap-3">
                <span className="text-gray-700">Get alerts like SOS even when this tab is closed.</span>
                <button
                  onClick={async () => {
                    await enableBrowserPush().catch(() => false);
                    setOfferPush(false);
                  }}
                  className="shrink-0 bg-[#1e3a8a] text-white text-xs font-medium px-3 py-1.5 rounded-lg"
                >
                  Turn on
                </button>
              </div>
            )}

            <div className="overflow-y-auto max-h-72">
              {notifications.length === 0 ? (
                <div className="p-8 text-center text-gray-500">
                  <Bell size={32} className="mx-auto mb-2 text-gray-300" />
                  <p>No notifications</p>
                </div>
              ) : (
                notifications.map((notification) => (
                  <div
                    key={notification.id}
                    className={`p-4 border-b hover:bg-gray-50 cursor-pointer ${
                      !notification.read ? 'bg-blue-50' : ''
                    }`}
                    onClick={() => markAsRead(notification.id)}
                  >
                    <div className="flex items-start gap-3">
                      <div className="mt-0.5">
                        {getNotificationIcon(notification.type)}
                      </div>
                      <div className="flex-1">
                        {notification.title && (
                          <p className="text-sm font-semibold text-gray-900">{notification.title}</p>
                        )}
                        <p className="text-sm text-gray-900">{notification.message}</p>
                        {notification.location && (
                          <LocationLink
                            {...notification.location}
                            className="mt-1"
                            onClick={() => {
                              markAsRead(notification.id);
                              setIsOpen(false);
                              setMapLocation({ ...notification.location, title: notification.title });
                            }}
                          />
                        )}
                        <p className="text-xs text-gray-500 mt-1">
                          {new Date(notification.created_at).toLocaleString()}
                        </p>
                      </div>
                      {!notification.read && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            markAsRead(notification.id);
                          }}
                          className="text-gray-400 hover:text-gray-600"
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </>
      )}
      <LocationMapModal location={mapLocation} onClose={() => setMapLocation(null)} />
    </div>
  );
}

export default NotificationDropdown;