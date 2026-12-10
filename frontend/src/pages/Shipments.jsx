import { useEffect, useState } from "react";
import { Plus, X, MapPin, User, Truck, Play, Map, Link2, FileSignature, MessageCircle, Wallet, Star } from "lucide-react";
import client from "../api/client";
import StatusBadge from "../components/StatusBadge";
import ManifestTag from "../components/ManifestTag";
import LocationPicker from "../components/LocationPicker";
import DriverTracking from "../components/DriverTracking";
import QuoteBreakdown from "../components/QuoteBreakdown";
import PayWithMpesa from "../components/PayWithMpesa";
import RateDelivery from "../components/RateDelivery";
import ShipmentChat from "../components/ShipmentChat";
import DriverSuggestions from "../components/DriverSuggestions";
import { useAuth } from "../context/AuthContext";
import { apiError, canDispatch, roleOf } from "../utils/role";

const money = (amount) => (amount != null ? `KES ${Math.round(Number(amount)).toLocaleString()}` : "—");

const STATUS_OPTIONS = ["pending", "confirmed", "assigned", "in_transit", "delivered", "cancelled", "failed"];

// Mirrors MANUAL_TRANSITIONS in backend/orders/views.py. Assigning and starting have their own buttons.
const MANUAL_TRANSITIONS = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["pending", "cancelled"],
  assigned: ["cancelled"],
  in_transit: ["delivered", "failed"],
  failed: ["pending"],
  delivered: [],
  cancelled: ["pending"],
};

function CreateShipmentModal({ onClose, onCreated }) {
  const { user } = useAuth();
  const isCustomer = roleOf(user) === "customer";
  const [quote, setQuote] = useState(null);
  const [quoteError, setQuoteError] = useState("");
  const [customers, setCustomers] = useState([]);
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [form, setForm] = useState({
    customer: "", pickup_address: "", dropoff_address: "", weight_kg: "", priority: "standard", price: "",
    pickup_lat: null, pickup_lng: null, dropoff_lat: null, dropoff_lng: null,
  });
  const [newCustomer, setNewCustomer] = useState({ contact_name: "", contact_phone: "", company_name: "" });
  const [useNewCustomer, setUseNewCustomer] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Live price as soon as both places and the load are known
  useEffect(() => {
    if (form.pickup_lat == null || form.dropoff_lat == null) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      client.post("/orders/shipments/quote/", {
        pickup_lat: form.pickup_lat, pickup_lng: form.pickup_lng,
        dropoff_lat: form.dropoff_lat, dropoff_lng: form.dropoff_lng,
        weight_kg: parseFloat(form.weight_kg) || 0, priority: form.priority,
      }).then((res) => {
        if (!cancelled) { setQuote(res.data); setQuoteError(""); }
      }).catch((err) => {
        if (!cancelled) { setQuote(null); setQuoteError(apiError(err, "Couldn't price this trip")); }
      });
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [form.pickup_lat, form.pickup_lng, form.dropoff_lat, form.dropoff_lng, form.weight_kg, form.priority]);

  useEffect(() => {
    if (isCustomer) return; // customers book for themselves
    setLoadingCustomers(true);
    client.get("/orders/customers/").then((res) => {
      setCustomers(res.data.results ?? res.data);
    }).catch((err) => {
      console.error('Error loading customers:', err);
      setCustomers([]);
    }).finally(() => {
      setLoadingCustomers(false);
    });
  }, [isCustomer]);

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      let customerId = form.customer;
      if (isCustomer && (form.pickup_lat == null || form.dropoff_lat == null)) {
        setError("Pick the pickup and drop-off from the suggestions or the map so we can price the trip");
        setBusy(false);
        return;
      }
      if (!isCustomer && useNewCustomer) {
        const res = await client.post("/orders/customers/", newCustomer);
        customerId = res.data.id;
      }
      
      // Debug logging
      
      // Validate required fields
      if (!form.pickup_address || form.pickup_address.trim() === '') {
        setError("Pickup address is required");
        setBusy(false);
        return;
      }
      if (!form.dropoff_address || form.dropoff_address.trim() === '') {
        setError("Dropoff address is required");
        setBusy(false);
        return;
      }
      
      // Round coordinates to 6 decimal places
      const roundTo6Decimals = (value) => {
        if (value === null || value === undefined || value === '') return null;
        const num = parseFloat(value);
        if (isNaN(num)) return null;
        return Math.round(num * 1000000) / 1000000;
      };
      
      const shipmentData = {
        customer: customerId,
        pickup_address: form.pickup_address.trim(),
        dropoff_address: form.dropoff_address.trim(),
        weight_kg: parseFloat(form.weight_kg) || 0,
        priority: form.priority || 'standard',
        price: form.price !== "" ? parseFloat(form.price) : null,
        pickup_lat: roundTo6Decimals(form.pickup_lat),
        pickup_lng: roundTo6Decimals(form.pickup_lng),
        dropoff_lat: roundTo6Decimals(form.dropoff_lat),
        dropoff_lng: roundTo6Decimals(form.dropoff_lng)
      };
      
      
      if (isCustomer) {
        delete shipmentData.customer;
        delete shipmentData.price; // set from the quote on the server
        await client.post("/orders/shipments/book/", shipmentData);
      } else {
        await client.post("/orders/shipments/", shipmentData);
      }
      onCreated();
    } catch (err) {
      console.error('Error creating shipment:', err);
      const errorMessage = err.response?.data?.detail || err.response?.data?.error || 
                          Object.values(err.response?.data || {}).flat().join(', ') ||
                          "Couldn't create that shipment — check the fields and try again.";
      setError(errorMessage);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-ink/40 flex items-center justify-center z-50 px-4">
      <div className="bg-white rounded-xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
        <div className="px-6 py-4 border-b border-line flex items-center justify-between sticky top-0 bg-white">
          <h2 className="font-display font-semibold text-lg text-ink">{isCustomer ? "Book a delivery" : "New shipment"}</h2>
          <button onClick={onClose} className="text-ink-700/50 hover:text-ink"><X size={20} /></button>
        </div>
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && <div className="text-sm text-rust bg-rust-light rounded-lg px-3 py-2">{error}</div>}

          {!isCustomer && <div>
            <div className="flex items-center gap-3 mb-2">
              <button type="button" onClick={() => setUseNewCustomer(true)}
                className={`text-xs font-medium px-2.5 py-1 rounded-full ${useNewCustomer ? "bg-teal-light text-teal" : "bg-line/40 text-ink-700"}`}>
                New customer
              </button>
              <button type="button" onClick={() => setUseNewCustomer(false)}
                className={`text-xs font-medium px-2.5 py-1 rounded-full ${!useNewCustomer ? "bg-teal-light text-teal" : "bg-line/40 text-ink-700"}`}>
                Existing customer
              </button>
            </div>
            {useNewCustomer ? (
              <div className="grid grid-cols-2 gap-3">
                <input placeholder="Contact name" required
                  value={newCustomer.contact_name}
                  onChange={(e) => setNewCustomer({ ...newCustomer, contact_name: e.target.value })}
                  className="border border-line rounded-lg px-3 py-2 text-sm col-span-2" />
                <input placeholder="Phone" required
                  value={newCustomer.contact_phone}
                  onChange={(e) => setNewCustomer({ ...newCustomer, contact_phone: e.target.value })}
                  className="border border-line rounded-lg px-3 py-2 text-sm" />
                <input placeholder="Company (optional)"
                  value={newCustomer.company_name}
                  onChange={(e) => setNewCustomer({ ...newCustomer, company_name: e.target.value })}
                  className="border border-line rounded-lg px-3 py-2 text-sm" />
              </div>
            ) : (
              <select required value={form.customer} onChange={(e) => setForm({ ...form, customer: e.target.value })}
                className="w-full border border-line rounded-lg px-3 py-2 text-sm" disabled={loadingCustomers}>
                <option value="">Select a customer…</option>
                {loadingCustomers ? (
                  <option value="" disabled>Loading customers…</option>
                ) : customers.length === 0 ? (
                  <option value="" disabled>No customers available</option>
                ) : (
                  customers.map((c) => (
                    <option key={c.id} value={c.id}>{c.company_name || c.contact_name}</option>
                  ))
                )}
              </select>
            )}
          </div>}

          <div>
            <LocationPicker
              label="Pickup address"
              value={form.pickup_address}
              onChange={(value) => {
                setForm((prev) => ({ ...prev, pickup_address: value }));
              }}
              onCoordinatesChange={(coords) => {
                setForm((prev) => ({ ...prev, pickup_lat: coords.lat, pickup_lng: coords.lng }));
              }}
            />
          </div>
          <div>
            <LocationPicker
              label="Dropoff address"
              value={form.dropoff_address}
              onChange={(value) => {
                setForm((prev) => ({ ...prev, dropoff_address: value }));
              }}
              onCoordinatesChange={(coords) => {
                setForm((prev) => ({ ...prev, dropoff_lat: coords.lat, dropoff_lng: coords.lng }));
              }}
            />
          </div>
          <div className={`grid ${isCustomer ? "grid-cols-2" : "grid-cols-3"} gap-3`}>
            <div>
              <label className="block text-sm font-medium text-ink-700 mb-1.5">Weight (kg)</label>
              <input type="number" step="0.01" value={form.weight_kg}
                onChange={(e) => setForm({ ...form, weight_kg: e.target.value })}
                className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="block text-sm font-medium text-ink-700 mb-1.5">Priority</label>
              <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}
                className="w-full border border-line rounded-lg px-3 py-2 text-sm">
                <option value="standard">Standard</option>
                <option value="express">Express</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
            {!isCustomer && (
            <div>
              <label className="block text-sm font-medium text-ink-700 mb-1.5">Price (KES)</label>
              <input type="number" step="1" min="0" value={form.price}
                onChange={(e) => setForm({ ...form, price: e.target.value })}
                placeholder={quote ? `Quote: ${Math.round(quote.total)}` : "From quote"}
                className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
            </div>
            )}
          </div>

          {quote && <QuoteBreakdown quote={quote} compact={!isCustomer} />}
          {!isCustomer && quote && (
            <p className="text-xs text-ink-700/60 -mt-2">Leave the price empty to charge the quote, or type your own.</p>
          )}
          {quoteError && <p className="text-xs text-rust">{quoteError}</p>}

          <button type="submit" disabled={busy}
            className="w-full bg-brand text-white rounded-lg py-2.5 text-sm font-medium hover:bg-brand-600 transition-colors disabled:opacity-50">
            {busy ? (isCustomer ? "Booking…" : "Creating…") : isCustomer ? (quote ? `Book for ${money(quote.total)}` : "Book delivery") : "Create shipment"}
          </button>
        </form>
      </div>
    </div>
  );
}

function ShipmentDrawer({ shipment: initialShipment, onClose, onUpdated }) {
  const { user } = useAuth();
  const isCustomer = roleOf(user) === "customer";
  const [shipment, setShipment] = useState(initialShipment);
  const [events, setEvents] = useState([]);
  const [copied, setCopied] = useState(false);
  const [newStatus, setNewStatus] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [showAssignDriver, setShowAssignDriver] = useState(false);
  const [drivers, setDrivers] = useState([]);
  const [vehicles, setVehicles] = useState([]);
  const [selectedDriver, setSelectedDriver] = useState("");
  const [selectedVehicle, setSelectedVehicle] = useState("");
  const [scheduledTime, setScheduledTime] = useState("");
  const [activeShipments, setActiveShipments] = useState([]);

  function loadEvents() {
    client.get(`/tracking/status-events/?shipment=${shipment.id}`)
      .then((res) => setEvents(res.data.results ?? res.data))
      .catch(() => setEvents([]));
  }

  async function refreshShipment() {
    const res = await client.get(`/orders/shipments/${shipment.id}/`);
    setShipment(res.data);
    loadEvents();
    onUpdated();
  }

  useEffect(() => {
    setEvents([]);
    loadEvents();
    if (!canDispatch(user)) return;

    // Load drivers and vehicles for assignment
    client.get("/fleet/drivers/").then((res) => setDrivers(res.data.results ?? res.data)).catch(() => {});
    client.get("/fleet/vehicles/").then((res) => setVehicles(res.data.results ?? res.data)).catch(() => {});
    
    // Load active shipments to check driver availability
    client.get("/orders/shipments/").then((res) => {
      const allShipments = res.data.results ?? res.data;
      const active = allShipments.filter(s => 
        s.status === 'assigned' || s.status === 'in_transit'
      );
      setActiveShipments(active);
    });
  }, [shipment.id]);

  // Helper to check if a driver is busy
  const isDriverBusy = (driverId) => {
    return activeShipments.some(s => s.driver === driverId && s.id !== shipment.id);
  };

  // Helper to get the busy driver's active shipment
  const getDriverActiveShipment = (driverId) => {
    return activeShipments.find(s => s.driver === driverId && s.id !== shipment.id);
  };

  // Helper to check if a vehicle is busy
  const isVehicleBusy = (vehicleId) => {
    return activeShipments.some(s => s.vehicle === vehicleId && s.id !== shipment.id);
  };

  // Helper to get the busy vehicle's active shipment
  const getVehicleActiveShipment = (vehicleId) => {
    return activeShipments.find(s => s.vehicle === vehicleId && s.id !== shipment.id);
  };

  async function addEvent(e) {
    e.preventDefault();
    if (!newStatus) return;
    setBusy(true);
    try {
      // The backend records the status event (with the note) itself
      await client.patch(`/orders/shipments/${shipment.id}/`, { status: newStatus, note });
      setNote("");
      setNewStatus("");
      await refreshShipment();
    } catch (err) {
      alert(apiError(err, "Failed to update shipment status"));
    } finally {
      setBusy(false);
    }
  }

  async function assignDriver() {
    if (!selectedDriver) return;
    setBusy(true);
    try {
      const payload = {
        driver_id: selectedDriver,
        vehicle_id: selectedVehicle || null
      };
      
      // Add scheduled time if provided
      if (scheduledTime) {
        // datetime-local has no zone; send it as the browser's local time
        payload.scheduled_start = new Date(scheduledTime).toISOString();
      }
      
      const response = await client.post(`/orders/shipments/${shipment.id}/assign_driver/`, payload);
      setShowAssignDriver(false);
      setSelectedDriver("");
      setSelectedVehicle("");
      setScheduledTime("");
      await refreshShipment();
    } catch (err) {
      console.error(err);
      // Handle busy driver/vehicle error specifically
      if (err.response?.data?.driver_status === 'busy') {
        const activeShipments = err.response.data.active_shipments?.join(', ') || '';
        alert(`Driver is busy with active shipment(s): ${activeShipments}`);
      } else if (err.response?.data?.vehicle_status === 'busy') {
        const activeShipments = err.response.data.active_shipments?.join(', ') || '';
        alert(`Vehicle is busy with active shipment(s): ${activeShipments}`);
      } else {
        alert(apiError(err, "Failed to assign driver"));
      }
    } finally {
      setBusy(false);
    }
  }

  async function startTracking() {
    setBusy(true);
    try {
      
      // If already in_transit, just show a message
      if (shipment.status === 'in_transit') {
        alert('Tracking is already active for this shipment');
        setBusy(false);
        return;
      }
      
      await client.post(`/orders/shipments/${shipment.id}/start_tracking/`);
      await refreshShipment();
    } catch (err) {
      console.error('Error starting tracking:', err);
      const errorMessage = err.response?.data?.error || err.response?.data?.detail || 
                          "Failed to start tracking. Please ensure the shipment has a driver assigned and is in 'assigned' status.";
      alert(errorMessage);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-ink/40 flex justify-end z-50">
      <div className="bg-white w-full max-w-md h-full overflow-y-auto shadow-2xl">
        <div className="px-6 py-4 border-b border-line flex items-center justify-between sticky top-0 bg-white z-10">
          <ManifestTag>{shipment.tracking_code}</ManifestTag>
          <button onClick={onClose} className="text-ink-700/50 hover:text-ink"><X size={20} /></button>
        </div>
        <div className="p-6 space-y-6">
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-medium text-ink">Details</h3>
              <StatusBadge status={shipment.status} />
            </div>
            <dl className="text-sm space-y-2">
              <div className="flex justify-between"><dt className="text-ink-700/60">Pickup</dt><dd className="text-right">{shipment.pickup_address}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-700/60">Dropoff</dt><dd className="text-right">{shipment.dropoff_address}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-700/60">Weight</dt><dd>{shipment.weight_kg} kg</dd></div>
              <div className="flex justify-between"><dt className="text-ink-700/60">Priority</dt><dd className="capitalize">{shipment.priority}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-700/60">Price</dt><dd>{money(shipment.price)}{shipment.distance_km ? <span className="text-ink-700/50"> · {shipment.distance_km} km</span> : null}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-700/60">Payment</dt><dd className={`capitalize ${shipment.payment_status === "paid" ? "text-green-700" : ""}`}>{shipment.payment_status || "unpaid"}</dd></div>
              {shipment.driver_name && (
                <div className="flex justify-between"><dt className="text-ink-700/60">Driver</dt><dd className="text-right">{shipment.driver_name}</dd></div>
              )}
              {shipment.driver_details && (
                <div className="flex justify-between"><dt className="text-ink-700/60">Driver</dt><dd className="text-right">{shipment.driver_details.user_first_name} {shipment.driver_details.user_last_name}</dd></div>
              )}
              {shipment.vehicle_plate && (
                <div className="flex justify-between"><dt className="text-ink-700/60">Vehicle</dt><dd className="text-right">{shipment.vehicle_plate}</dd></div>
              )}
            </dl>
            <button
              onClick={() => {
                navigator.clipboard?.writeText(`${window.location.origin}/track/${shipment.tracking_code}`);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
              className="mt-3 inline-flex items-center gap-1.5 text-xs text-teal hover:underline">
              <Link2 size={14} /> {copied ? "Tracking link copied" : "Copy customer tracking link"}
            </button>
          </div>

          {(shipment.recipient_name || shipment.failure_reason) && (
            <div className="border-t border-line pt-4">
              <h3 className="font-medium text-ink mb-3 flex items-center gap-2">
                <FileSignature size={16} /> {shipment.status === "failed" ? "Failed delivery" : "Proof of delivery"}
              </h3>
              <dl className="text-sm space-y-2">
                {shipment.recipient_name && (
                  <div className="flex justify-between"><dt className="text-ink-700/60">Received by</dt><dd>{shipment.recipient_name}</dd></div>
                )}
                {shipment.delivered_at && (
                  <div className="flex justify-between"><dt className="text-ink-700/60">Delivered</dt><dd>{new Date(shipment.delivered_at).toLocaleString()}</dd></div>
                )}
                {shipment.failure_reason && (
                  <div className="flex justify-between"><dt className="text-ink-700/60">Reason</dt><dd className="text-right text-rust">{shipment.failure_reason}</dd></div>
                )}
                {shipment.delivery_notes && (
                  <div><dt className="text-ink-700/60">Driver notes</dt><dd className="mt-1">{shipment.delivery_notes}</dd></div>
                )}
              </dl>
              {shipment.pod_signature && (
                <img src={shipment.pod_signature} alt="Recipient signature" className="mt-3 border border-line rounded-lg bg-white w-full h-28 object-contain" />
              )}
              {shipment.pod_photo && (
                <a href={shipment.pod_photo} target="_blank" rel="noreferrer" className="mt-2 inline-block text-xs text-teal hover:underline">View delivery photo</a>
              )}
            </div>
          )}

          {canDispatch(user) && ["pending", "confirmed", "assigned", "in_transit"].includes(shipment.status) && (
          <div className="border-t border-line pt-4">
            <h3 className="font-medium text-ink mb-3">Driver Assignment</h3>
            {!shipment.driver || showAssignDriver ? (
              <div className="space-y-3">
                {!showAssignDriver ? (
                  <button
                    onClick={() => setShowAssignDriver(true)}
                    className="w-full flex items-center justify-center gap-2 bg-teal text-white rounded-lg py-2.5 text-sm font-medium hover:bg-teal-700 transition-colors"
                  >
                    <User size={16} />
                    Assign Driver
                  </button>
                ) : (
                  <div className="space-y-3">
                    <DriverSuggestions
                      shipmentId={shipment.id}
                      selectedDriverId={selectedDriver}
                      onPick={(c) => { setSelectedDriver(c.driver_id); setSelectedVehicle(c.vehicle_id); }}
                    />
                    <div className="text-xs text-ink-700/50">or choose yourself</div>
                    <select
                      value={selectedDriver}
                      onChange={(e) => setSelectedDriver(e.target.value)}
                      className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                    >
                      <option value="">Select driver…</option>
                      {drivers.map((driver) => {
                        const busy = isDriverBusy(driver.id);
                        const displayName = driver.user_first_name && driver.user_last_name 
                          ? `${driver.user_first_name} ${driver.user_last_name}`
                          : driver.user_username || driver.user_name || 'Unknown';
                        return (
                          <option 
                            key={driver.id} 
                            value={driver.id}
                            disabled={busy}
                          >
                            {displayName} ({driver.license_number})
                            {busy ? ' - Busy' : ''}
                          </option>
                        );
                      })}
                    </select>
                    {selectedDriver && isDriverBusy(selectedDriver) && (
                      <div className="text-xs text-rust bg-rust-light rounded-lg px-3 py-2">
                        This driver is currently busy with shipment: {getDriverActiveShipment(selectedDriver)?.tracking_code}
                      </div>
                    )}
                    <select
                      value={selectedVehicle}
                      onChange={(e) => setSelectedVehicle(e.target.value)}
                      className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                    >
                      <option value="">Select vehicle (optional)…</option>
                      {vehicles.map((vehicle) => {
                        const busy = isVehicleBusy(vehicle.id);
                        return (
                          <option 
                            key={vehicle.id} 
                            value={vehicle.id}
                            disabled={busy}
                          >
                            {vehicle.plate_number} - {vehicle.make} {vehicle.model}
                            {busy ? ' - Busy' : ''}
                          </option>
                        );
                      })}
                    </select>
                    {selectedVehicle && isVehicleBusy(selectedVehicle) && (
                      <div className="text-xs text-rust bg-rust-light rounded-lg px-3 py-2">
                        This vehicle is currently busy with shipment: {getVehicleActiveShipment(selectedVehicle)?.tracking_code}
                      </div>
                    )}
                    <div>
                      <label className="block text-sm font-medium text-ink-700 mb-1.5">Scheduled Start Time (optional)</label>
                      <input 
                        type="datetime-local" 
                        value={scheduledTime}
                        onChange={(e) => setScheduledTime(e.target.value)}
                        className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                      />
                      <p className="text-xs text-ink-700/50 mt-1">Leave empty for default (1 hour from now)</p>
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={assignDriver}
                        disabled={busy || !selectedDriver}
                        className="flex-1 bg-brand text-white rounded-lg py-2 text-sm font-medium hover:bg-brand-600 transition-colors disabled:opacity-50"
                      >
                        {busy ? "Assigning…" : "Assign"}
                      </button>
                      <button
                        onClick={() => setShowAssignDriver(false)}
                        className="px-4 py-2 border border-line rounded-lg text-sm hover:bg-gray-50"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-sm">
                  <User size={16} className="text-teal" />
                  <span className="font-medium">{shipment.driver_name}</span>
                  {shipment.vehicle_plate && (
                    <>
                      <Truck size={16} className="text-ink-700/50" />
                      <span>{shipment.vehicle_plate}</span>
                    </>
                  )}
                </div>
                {shipment.driver_details && (
                  <div className="text-xs text-gray-500">
                    License: {shipment.driver_details.license_number}
                  </div>
                )}
                {shipment.status === 'assigned' && (
                  <button
                    onClick={startTracking}
                    disabled={busy}
                    className="w-full flex items-center justify-center gap-2 bg-green-600 text-white rounded-lg py-2.5 text-sm font-medium hover:bg-green-700 transition-colors disabled:opacity-50"
                  >
                    <Play size={16} />
                    {busy ? "Starting…" : "Start Tracking"}
                  </button>
                )}
                {shipment.status === 'assigned' && (
                  <button onClick={() => setShowAssignDriver(true)}
                    className="w-full border border-line rounded-lg py-2 text-sm hover:bg-gray-50">
                    Reassign driver / vehicle
                  </button>
                )}
                {shipment.status === 'in_transit' && (
                  <div className="w-full flex items-center justify-center gap-2 bg-blue-600 text-white rounded-lg py-2.5 text-sm font-medium">
                    <Map size={16} />
                    Tracking Active
                  </div>
                )}
              </div>
            )}
          </div>
          )}

          {shipment.status === 'in_transit' && shipment.driver && (
            <DriverTracking shipment={shipment} />
          )}

          {shipment.status !== "cancelled" && shipment.price != null && (isCustomer || canDispatch(user)) && (
            <div className="border-t border-line pt-4">
              <h3 className="font-medium text-ink mb-3 flex items-center gap-2"><Wallet size={16} /> Payment</h3>
              <PayWithMpesa
                shipment={shipment}
                defaultPhone={isCustomer ? user?.phone_number || "" : shipment.customer_phone || ""}
                onPaid={() => refreshShipment()}
              />
              {shipment.payment_status !== "paid" && !isCustomer && (
                <p className="text-xs text-ink-700/50 mt-2">Sends an M-Pesa prompt to the customer's phone.</p>
              )}
            </div>
          )}

          {shipment.status === "delivered" && (isCustomer || shipment.rating) && (
            <div className="border-t border-line pt-4">
              <h3 className="font-medium text-ink mb-3 flex items-center gap-2"><Star size={16} /> {isCustomer && !shipment.rating ? "How was this delivery?" : "Customer rating"}</h3>
              <RateDelivery shipment={shipment} onRated={(s) => { setShipment(s); onUpdated(); }} />
            </div>
          )}

          {shipment.status !== "cancelled" && (shipment.driver || isCustomer || canDispatch(user)) && (
            <div className="border-t border-line pt-4">
              <h3 className="font-medium text-ink mb-3 flex items-center gap-2"><MessageCircle size={16} /> Messages</h3>
              <ShipmentChat shipmentId={shipment.id} height="h-56" />
            </div>
          )}

          <div>
            <h3 className="font-medium text-ink mb-3">Status timeline</h3>
            <div className="space-y-3">
              {events.length === 0 && <p className="text-sm text-ink-700/50">No status events logged yet.</p>}
              {events.map((ev) => (
                <div key={ev.id} className="flex gap-3">
                  <div className="w-2 h-2 rounded-full bg-teal mt-1.5 shrink-0" />
                  <div className="flex-1 text-sm">
                    <div className="flex items-center gap-2">
                      <StatusBadge status={ev.status} />
                      <span className="text-xs text-ink-700/50">{new Date(ev.created_at).toLocaleString()}</span>
                    </div>
                    {ev.location_description && <p className="text-ink-700/70 mt-1">{ev.location_description}</p>}
                    {ev.note && ev.note !== ev.location_description && <p className="text-ink-700/50 text-xs mt-0.5">{ev.note}</p>}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {canDispatch(user) && (MANUAL_TRANSITIONS[shipment.status] || []).length > 0 && (
          <form onSubmit={addEvent} className="border-t border-line pt-4 space-y-3">
            <h3 className="font-medium text-ink text-sm">Log a status update</h3>
            <select value={newStatus} onChange={(e) => setNewStatus(e.target.value)}
              className="w-full border border-line rounded-lg px-3 py-2 text-sm">
              <option value="">Select status…</option>
              {(MANUAL_TRANSITIONS[shipment.status] || []).map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
            </select>
            <input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)}
              className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
            <button type="submit" disabled={busy || !newStatus}
              className="w-full bg-brand text-white rounded-lg py-2 text-sm font-medium hover:bg-brand-600 transition-colors disabled:opacity-50">
              Add update
            </button>
          </form>
          )}
        </div>
      </div>
    </div>
  );
}

export default function Shipments() {
  const { user } = useAuth();
  const [shipments, setShipments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [selected, setSelected] = useState(null);
  const [statusFilter, setStatusFilter] = useState("");

  function load() {
    setLoading(true);
    
    // Build query parameters based on user role and filter
    let queryParams = [];
    
    // Include delivered shipments when filtering by status or when explicitly requested
    if (statusFilter) {
      queryParams.push(`status=${statusFilter}`);
      queryParams.push('include_delivered=true');
    } else {
      // Default view: only show non-delivered shipments (active view)
      queryParams.push('exclude_delivered=true');
    }
    
    const q = queryParams.length > 0 ? `?${queryParams.join('&')}` : '';
    
    client.get(`/orders/shipments/${q}`)
      .then((res) => {
        // Backend now scopes shipments per-user automatically
        const shipments = res.data.results ?? res.data;
        setShipments(shipments);
      })
      .finally(() => setLoading(false));
  }

  useEffect(load, [statusFilter, user]);

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="font-display text-2xl font-semibold text-ink mb-1">Shipments</h1>
          <p className="text-sm text-ink-700/60">Every order moving through the network.</p>
        </div>
        {/* Dispatch creates shipments; customers book their own at the quoted price */}
        {(canDispatch(user) || roleOf(user) === "customer") && (
          <button onClick={() => setShowCreate(true)}
            className="flex items-center gap-2 bg-brand text-white rounded-lg px-4 py-2.5 text-sm font-medium hover:bg-brand-600 transition-colors">
            <Plus size={16} /> {roleOf(user) === "customer" ? "Book a delivery" : "New shipment"}
          </button>
        )}
      </div>

      <div className="flex gap-2 mb-4">
        <button onClick={() => setStatusFilter("")}
          className={`text-xs font-medium px-2.5 py-1 rounded-full ${!statusFilter ? "bg-brand text-white" : "bg-line/40 text-ink-700"}`}>
          Active
        </button>
        {STATUS_OPTIONS.map((s) => (
          <button key={s} onClick={() => setStatusFilter(s)}
            className={`text-xs font-medium px-2.5 py-1 rounded-full capitalize ${statusFilter === s ? "bg-brand text-white" : "bg-line/40 text-ink-700"}`}>
            {s.replace(/_/g, " ")}
          </button>
        ))}
      </div>

      <div className="bg-white border border-line rounded-xl overflow-hidden">
        {loading ? (
          <div className="px-5 py-8 text-center text-sm text-ink-700/50">Loading…</div>
        ) : shipments.length === 0 ? (
          <div className="px-5 py-8 text-center text-sm text-ink-700/50">No shipments match this filter.</div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-ink-700/50">
                <th className="px-5 py-3 font-medium">Tracking</th>
                <th className="px-5 py-3 font-medium">Route</th>
                <th className="px-5 py-3 font-medium">Customer</th>
                <th className="px-5 py-3 font-medium">Priority</th>
                <th className="px-5 py-3 font-medium">Price</th>
                <th className="px-5 py-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {shipments.map((s) => (
                <tr key={s.id} onClick={() => setSelected(s)}
                  className="border-b border-line last:border-0 cursor-pointer hover:bg-paper/60">
                  <td className="px-5 py-3"><ManifestTag>{s.tracking_code}</ManifestTag></td>
                  <td className="px-5 py-3 text-ink-700">{s.pickup_address} → {s.dropoff_address}</td>
                  <td className="px-5 py-3 text-ink-700">{s.customer_name}</td>
                  <td className="px-5 py-3 text-ink-700 capitalize">{s.priority}</td>
                  <td className="px-5 py-3 text-ink-700">{money(s.price)}{s.payment_status === "paid" && <span className="ml-1.5 text-[10px] font-semibold text-green-700">PAID</span>}</td>
                  <td className="px-5 py-3"><StatusBadge status={s.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {showCreate && (
        <CreateShipmentModal onClose={() => setShowCreate(false)} onCreated={() => { setShowCreate(false); load(); }} />
      )}
      {selected && (
        <ShipmentDrawer key={selected.id} shipment={selected} onClose={() => setSelected(null)} onUpdated={load} />
      )}
    </div>
  );
}
