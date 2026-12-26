from datetime import datetime, timedelta, timezone

from app.agent.cart_operation import (
    CartCandidate, PendingCartOperation, new_pending_operation,
    normalize_cart_text, parse_cart_add_request, parse_cart_operation_request,
    parse_selection_reply, validate_pending_operation,
)


def test_cart_add_parser_separates_quantity_dish_restaurant_and_price() -> None:
    request = parse_cart_add_request("Add two Pani Puri at Spice Point 50 under ₹300 to my cart")
    assert request is not None
    assert request.dish_query == "Pani Puri"
    assert request.restaurant_query == "Spice Point 50"
    assert request.quantity == 2
    assert request.max_price == 300


def test_speech_card_correction_is_scoped_to_explicit_cart_add_phrase() -> None:
    request = parse_cart_add_request("Add Jeera Rice to my card")
    assert request is not None and request.dish_query == "Jeera Rice"
    contextual = parse_cart_operation_request("Add to my card")
    assert contextual is not None and contextual.operation == "add_to_cart"
    assert contextual.dish_query is None
    assert normalize_cart_text("my bank card") == "my bank card", "unrelated card references are never globally replaced"
    assert parse_cart_operation_request("Show my card").operation == "view_cart"
    assert parse_cart_operation_request("Remove this item from my card").operation == "remove_item"
    assert parse_cart_operation_request("What is on my payment card?") is None


def test_pending_selection_resolves_only_numbered_candidates_and_keeps_quantity_distinct() -> None:
    now = datetime.now(timezone.utc)
    operation = PendingCartOperation.model_validate(new_pending_operation(
        parse_cart_add_request("Add Dum Biryani to my cart"), now=now
    ))
    candidates = [
        CartCandidate(option=1, dish_id="D1001", restaurant_id="R001", name="Dum Biryani", restaurant="Kitchen", price=250),
        CartCandidate(option=2, dish_id="D1002", restaurant_id="R001", name="Dum Biryani Special", restaurant="Kitchen", price=272),
    ]
    operation = operation.model_copy(update={"status": "awaiting_selection", "candidates": candidates,
                                            "clarification_type": "dish_or_variant"})
    selected, quantity, recognized = parse_selection_reply("Add two of the first one", operation)
    assert selected and selected.dish_id == "D1001"
    assert quantity == 2 and recognized
    selected, quantity, recognized = parse_selection_reply("₹272 one", operation)
    assert selected and selected.dish_id == "D1002"
    assert quantity == 1 and recognized
    selected, _, recognized = parse_selection_reply("एक चाहिए", operation)
    assert selected is None and recognized


def test_pending_selection_expires_and_legacy_context_without_field_is_compatible() -> None:
    now = datetime.now(timezone.utc)
    request = parse_cart_add_request("Add a dosa to my cart")
    operation = new_pending_operation(request, now=now)
    assert validate_pending_operation(operation, now=now) is not None
    assert validate_pending_operation(operation, now=now + timedelta(minutes=11)) is None
    assert validate_pending_operation(None, now=now) is None


def test_english_hindi_and_hinglish_option_references_use_only_displayed_candidates() -> None:
    now = datetime.now(timezone.utc)
    operation = PendingCartOperation.model_validate(new_pending_operation(
        parse_cart_add_request("Add Veg Thali to my cart"), now=now
    )).model_copy(update={
        "status": "awaiting_selection",
        "candidates": [
            CartCandidate(option=1, dish_id="D1998", restaurant_id="R001", name="Veg Thali", restaurant="Kitchen", price=272),
            CartCandidate(option=2, dish_id="D1992", restaurant_id="R001", name="Veg Thali", restaurant="Kitchen", price=290),
        ],
    })
    for reply, expected_id in (("Add the first one", "D1998"), ("D1992", "D1992"),
                               ("पहला वाला जोड़ दो।", "D1998"), ("Pehla wala add karo", "D1998"),
                               ("Add two of the first one", "D1998")):
        candidate, quantity, recognized = parse_selection_reply(reply, operation)
        assert recognized and candidate and candidate.dish_id == expected_id
        assert quantity == (2 if reply.startswith("Add two") else 1)
    assert parse_cart_add_request("Add one Pani Puri at Spice Point 50") == parse_cart_add_request(
        "Add Pani Puri at Spice Point 50"
    ).model_copy(update={"quantity": 1})


def test_shared_cart_normalizer_maps_equivalent_english_hindi_and_hinglish_operations() -> None:
    equivalent = [
        "Add the first one to my cart",
        "\u092a\u0939\u0932\u093e \u0935\u093e\u0932\u093e \u0915\u093e\u0930\u094d\u091f \u092e\u0947\u0902 \u091c\u094b\u0921\u093c \u0926\u094b\u0964",
        "Pehla wala cart mein add karo",
    ]
    normalized = [parse_cart_operation_request(text) for text in equivalent]
    assert all(request and request.operation == "add_to_cart" and request.selection_reference == "first" and request.quantity == 1
               for request in normalized)
    assert parse_cart_operation_request("Make its quantity 2").model_dump() == parse_cart_operation_request(
        "Iski quantity 2 karo"
    ).model_dump()
    assert parse_cart_operation_request("\u0907\u0938\u0915\u0940 \u092e\u093e\u0924\u094d\u0930\u093e \u0926\u094b \u0915\u0930 \u0926\u094b").quantity == 2
    assert parse_cart_operation_request("\u092e\u0947\u0930\u093e \u0915\u093e\u0930\u094d\u091f \u0926\u093f\u0916\u093e\u0913").operation == "view_cart"
    assert parse_cart_operation_request("\u0907\u0938\u0947 \u0915\u093e\u0930\u094d\u091f \u0938\u0947 \u0939\u091f\u093e \u0926\u094b").operation == "remove_item"


def test_increment_parser_keeps_quantity_action_and_displayed_reference_together() -> None:
    request = parse_cart_operation_request("Add one more quantity of third option Rava Upama")
    assert request is not None
    assert request.operation == "increment_quantity"
    assert request.quantity_delta == 1
    assert request.selection_reference == "third"
    assert request.item_reference == "rava upama"
    named = parse_cart_operation_request("Increase Jeera Rice quantity by one")
    assert named and named.operation == "increment_quantity"
    assert named.item_reference == "jeera rice"

