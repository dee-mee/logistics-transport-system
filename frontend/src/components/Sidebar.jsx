import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { roleOf } from '../utils/role';
import BrandLogo from './BrandLogo';
import { 
  LayoutDashboard, 
  Package, 
  Truck, 
  Route, 
  Map, 
  AlertTriangle, 
  Fuel,
  Wrench,
  Bell,
  Users,
  Building2,
  FileText,
  Settings,
  LogOut,
  Waypoints,
  Smartphone,
  Wallet,
} from 'lucide-react';

function Sidebar({ open = false, onClose }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const isActive = (path) => location.pathname === path;

  // Role-based menu access (mirrors the default role permissions on the backend)
  const ROLE_MENUS = {
    manager: ['/dashboard', '/shipments', '/trips', '/routes', '/live-map', '/alerts', '/fleet', '/reports', '/revenue', '/documents', '/notifications', '/profile'],
    dispatcher: ['/dashboard', '/shipments', '/trips', '/routes', '/live-map', '/alerts', '/fleet', '/fuel', '/maintenance', '/reports', '/documents', '/notifications', '/profile'],
    driver: ['/driver', '/dashboard', '/trips', '/routes', '/live-map', '/alerts', '/fuel', '/documents', '/notifications', '/profile'],
    customer: ['/dashboard', '/shipments', '/notifications', '/profile'],
    viewer: ['/dashboard', '/shipments', '/trips', '/routes', '/live-map', '/fleet', '/reports', '/notifications', '/profile'],
  };

  const hasMenuAccess = (item) => {
    const role = roleOf(user);
    if (!role) return false;
    if (role === 'admin' || role === 'owner') return true;
    return (ROLE_MENUS[role] || []).includes(item.path);
  };

  const menuSections = [
    {
      id: 'main',
      title: 'Main',
      items: [
        { path: '/driver', icon: Smartphone, label: 'Driver mode' },
        { path: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
      ]
    },
    {
      id: 'operations',
      title: 'Operations',
      items: [
        { path: '/shipments', icon: Package, label: 'Shipments' },
        { path: '/trips', icon: Route, label: 'Trips' },
        { path: '/routes', icon: Waypoints, label: 'Route Planner' },
        { path: '/live-map', icon: Map, label: 'Live Map' },
        { path: '/alerts', icon: AlertTriangle, label: 'Alerts' },
      ]
    },
    {
      id: 'fleet',
      title: 'Fleet Management',
      items: [
        { path: '/fleet', icon: Truck, label: 'Fleet Overview' },
        { path: '/fuel', icon: Fuel, label: 'Fuel Management' },
        { path: '/maintenance', icon: Wrench, label: 'Maintenance' },
      ]
    },
    {
      id: 'management',
      title: 'Management',
      items: [
        { path: '/users', icon: Users, label: 'Users' },
        { path: '/organization', icon: Building2, label: 'Organization' },
        { path: '/documents', icon: FileText, label: 'Documents' },
        { path: '/notifications', icon: Bell, label: 'Notifications' },
      ]
    },
    {
      id: 'reports',
      title: 'Reports & Analytics',
      items: [
        { path: '/reports', icon: FileText, label: 'Reports' },
        // owners and admins see everything; managers have it in ROLE_MENUS
        { path: '/revenue', icon: Wallet, label: 'Revenue' },
      ]
    },
  ];
  // Profile and Settings live in the footer row, next to Log out

  // Filter menu items based on user role
  const filteredMenuSections = menuSections.map(section => ({
    ...section,
    items: section.items.filter(hasMenuAccess)
  })).filter(section => section.items.length > 0);

  return (
    <div className={`w-64 bg-brand dark:bg-brand-900 flex flex-col h-[100dvh] fixed left-0 top-0 z-[1100] transition-transform duration-300 ease-out lg:translate-x-0 ${open ? "translate-x-0 shadow-2xl" : "-translate-x-full"}`}
      style={{ transitionTimingFunction: "cubic-bezier(0.32, 0.72, 0, 1)" }}
      onClick={(e) => { if (e.target.closest("a")) onClose?.(); }}>
      {/* Logo */}
      <div className="px-4 py-3 border-b border-white/10 shrink-0">
        <BrandLogo />
      </div>

      {/* Compact enough to fit one screen; scrolls (without a visible bar) only on very short windows */}
      <nav className="flex-1 min-h-0 overflow-y-auto no-scrollbar py-2">
        {filteredMenuSections.map((section, index) => (
          <div key={section.id} className={index ? "mt-2" : ""}>
            {index > 0 && (
              <div className="px-5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-white/45">{section.title}</div>
            )}
            {section.items.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  className={`flex items-center gap-3 px-3 py-1.5 mx-2 rounded-lg text-[13px] transition-colors ${
                    isActive(item.path)
                      ? 'bg-white text-brand font-medium dark:!bg-teal dark:!text-white'
                      : 'text-white/80 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <Icon size={16} />
                  {item.label}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="shrink-0 border-t border-white/10 px-3 py-2.5 flex items-center gap-2">
        <Link to="/profile" title="Your profile" className="flex items-center gap-2 min-w-0 flex-1 rounded-lg hover:bg-white/5 p-1">
          <div className="w-8 h-8 shrink-0 rounded-full bg-white/20 flex items-center justify-center text-white text-sm font-medium">
            {user?.first_name?.[0] || user?.username?.[0] || 'U'}
          </div>
          <div className="min-w-0">
            <div className="text-white text-sm font-medium truncate">
              {user?.first_name && user?.last_name
                ? `${user.first_name} ${user.last_name}`
                : user?.username || 'User'}
            </div>
            <div className="text-white/60 text-[11px] capitalize truncate">
              {user?.is_superuser ? 'Superuser' : user?.is_staff ? 'Staff' : roleOf(user) || 'Member'}
            </div>
          </div>
        </Link>
        {hasMenuAccess({ path: '/settings' }) && (
          <Link to="/settings" title="Settings"
            className={`p-2 rounded-lg transition-colors ${isActive('/settings') ? 'bg-white text-brand' : 'text-white/70 hover:text-white hover:bg-white/10'}`}>
            <Settings size={16} />
          </Link>
        )}
        <button onClick={handleLogout} title="Log out" className="p-2 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors">
          <LogOut size={16} />
        </button>
      </div>
    </div>
  );
}

export default Sidebar;