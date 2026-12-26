import asyncio

from app.tools import ordering

def test_cancelled_order_history_preserves_null_eta_and_canonical_timestamp(monkeypatch):
    async def backend_request(method, path):
        assert (method, path) == ("GET", "/api/orders")
        return {"orders": [{
            "order_id": "0123456789abcdef01234567",
            "restaurant": {"id": "R001", "name": "Masala Kitchen"},
            "items": [{"dish_id": "D0404", "name": "Jeera Rice", "quantity": 1, "unit_price": 286, "line_total": 286}],
            "total": 286, "currency": "INR", "status": "CANCELLED",
            "eta_minutes": None, "estimated_delivery_at": None,
            "placed_at": "2026-12-24T09:30:00+00:00",
            "status_history": [{"status": "PLACED", "at": "2026-12-24T09:30:00+00:00"},
                               {"status": "CANCELLED", "at": "2026-12-24T09:31:00+00:00"}],
            "cancellation_eligible": False, "simulated_delivery": True,
            "delivery_notice": "Delivery cancelled."
        }]}

    monkeypatch.setattr(ordering, "backend_request", backend_request)
    result = asyncio.run(ordering.list_orders())
    assert result.error is None
    assert len(result.orders) == 1
    assert result.orders[0].status == "CANCELLED"
    assert result.orders[0].eta_minutes is None
    assert result.orders[0].estimated_delivery_at is None
    assert result.orders[0].placed_at == "2026-12-24T09:30:00+00:00"
