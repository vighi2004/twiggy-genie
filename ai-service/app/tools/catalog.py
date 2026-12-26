import re
from typing import Literal
from pydantic import BaseModel, ConfigDict

from app.backend_client.errors import BackendApiError
from app.mcp_server.auth import get_current_principal
from app.mcp_server.server import mcp_server
from app.tools.backend import backend_request

RESTAURANT_ID_PATTERN = re.compile(r"^R\d{3}$")
SUPPORTED_CITIES = {"Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"}
SUPPORTED_CUISINES = {
    "South Indian", "Chinese", "Biryani", "Street Food", "Healthy", "Desserts", "North Indian", "Seafood"
}
SUPPORTED_ALLERGENS = {"gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"}


class ToolError(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str
    message: str


class RestaurantResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    restaurant_id: str
    name: str
    city: str
    cuisine: str
    rating: float
    is_open: bool
    price_band: int
    distance_km: float | None
    travel_minutes: int | None
    prep_minutes: int | None
    eta_minutes: int | None


class SearchRestaurantsOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    restaurants: list[RestaurantResult]
    page: int
    limit: int
    total: int
    pages: int
    message: str | None = None
    error: ToolError | None = None


class MenuRestaurant(BaseModel):
    model_config = ConfigDict(extra="forbid")

    restaurant_id: str
    name: str
    city: str
    cuisine: str
    rating: float
    is_open: bool
    price_band: int


class MenuDish(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dish_id: str
    restaurant_id: str
    name: str
    dietary_type: str
    jain_friendly: bool
    spice_level: int
    allergens: list[str]
    price: int
    prep_minutes: int
    rating: float
    distance_km: float | None
    travel_minutes: int | None
    eta_minutes: int | None


class GetMenuOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    restaurant: MenuRestaurant | None
    dishes: list[MenuDish]
    page: int
    limit: int
    total: int
    pages: int
    message: str | None = None
    error: ToolError | None = None


class DishSearchResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dish_id: str
    restaurant_id: str
    name: str
    restaurant_name: str
    city: str
    cuisine: str
    dietary_type: str
    jain_friendly: bool
    allergens: list[str]
    price: int
    rating: float
    eta_minutes: int | None


class SearchDishesOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str
    city: str
    max_price: int
    matches: list[DishSearchResult]
    alternatives: list[DishSearchResult]
    total: int
    complete: bool
    offset: int = 0
    message: str | None = None
    error: ToolError | None = None


def _restaurant_result(item: dict) -> RestaurantResult:
    return RestaurantResult(
        restaurant_id=item["id"],
        name=item["name"],
        city=item["city"],
        cuisine=item["cuisine"],
        rating=item["rating"],
        is_open=item["is_open"],
        price_band=item["price_band"],
        distance_km=item.get("distanceKm"),
        travel_minutes=item.get("travelMinutes"),
        prep_minutes=item.get("prepMinutes"),
        eta_minutes=item.get("etaMinutes"),
    )


def _menu_restaurant(item: dict) -> MenuRestaurant:
    return MenuRestaurant(
        restaurant_id=item["id"],
        name=item["name"],
        city=item["city"],
        cuisine=item["cuisine"],
        rating=item["rating"],
        is_open=item["is_open"],
        price_band=item["price_band"],
    )


def _menu_dish(item: dict) -> MenuDish:
    return MenuDish(
        dish_id=item["id"],
        restaurant_id=item["restaurant_id"],
        name=item["name"],
        dietary_type=item["veg_type"],
        jain_friendly=item["jain_friendly"],
        spice_level=item["spice_level"],
        allergens=item.get("allergens", []),
        price=item["price"],
        prep_minutes=item["prep_minutes"],
        rating=item["rating"],
        distance_km=item.get("distanceKm"),
        travel_minutes=item.get("travelMinutes"),
        eta_minutes=item.get("etaMinutes"),
    )


def _dish_search_result(item: dict) -> DishSearchResult:
    return DishSearchResult(
        dish_id=item["id"], restaurant_id=item["restaurant_id"], name=item["name"],
        restaurant_name=item["restaurant_name"], city=item["city"], cuisine=item["cuisine"],
        dietary_type=item["veg_type"], jain_friendly=item["jain_friendly"],
        allergens=item.get("allergens", []), price=item["price"], rating=item["rating"],
        eta_minutes=item["eta_minutes"],
    )


@mcp_server.tool(
    name="search_dishes",
    description=(
        "Search current eligible dishes by food name or meal period across the authenticated user's saved city. "
        "The backend enforces saved dietary, allergen, budget, city, restaurant-open and current-price rules. "
        "Use for a clear dish request or meal recommendation, especially with a price limit; preserve meal_period when supplied. "
        "Dinner results prioritize current eligible main-course dishes and exclude dessert-only matches. Results include canonical IDs, restaurant, price and ETA. "
        "A complete zero-result response is authoritative; alternatives are suggestions only and never change the cart."
    ),
    structured_output=True,
)
async def search_dishes(
    query: str,
    original_query: str | None = None,
    city: str | None = None,
    max_price: int | None = None,
    meal_period: Literal["breakfast", "lunch", "evening_snack", "dinner", "late_night", "main_course", "dessert", "beverage"] | None = None,
    limit: int = 10,
    offset: int = 0,
    sort: Literal["price", "rating", "eta"] = "rating",
) -> SearchDishesOutput:
    if not query.strip() or len(query.strip()) > 100:
        return _dish_search_error(query[:100], "INVALID_FILTER", "query must contain 1 to 100 characters.")
    if city is not None and city not in SUPPORTED_CITIES:
        return _dish_search_error(query.strip(), "INVALID_FILTER", "city is unsupported.")
    if max_price is not None and max_price < 1:
        return _dish_search_error(query.strip(), "INVALID_FILTER", "max_price must be a positive integer.")
    if not 1 <= limit <= 20:
        return _dish_search_error(query.strip(), "INVALID_PAGINATION", "limit must be between 1 and 20.")
    if not 0 <= offset <= 3000:
        return _dish_search_error(query.strip(), "INVALID_PAGINATION", "offset must be between 0 and 3000.")
    if original_query is not None and (not original_query.strip() or len(original_query.strip()) > 100):
        return _dish_search_error(query.strip(), "INVALID_FILTER", "original_query must contain 1 to 100 characters.")
    principal = get_current_principal()
    params = {"query": query.strip(), "limit": limit, "offset": offset, "sort": sort}
    if original_query is not None:
        params["original_query"] = original_query.strip()
    if city is not None:
        params["city"] = city
    if max_price is not None:
        params["max_price"] = max_price
    if meal_period is not None:
        params["meal_period"] = meal_period
    try:
        result = await backend_request("GET", "/api/dishes/search", params=params)
        return SearchDishesOutput(
            query=result["query"], city=result["city"], max_price=result["max_price"],
            matches=[_dish_search_result(item) for item in result.get("matches", [])],
            alternatives=[_dish_search_result(item) for item in result.get("alternatives", [])],
            total=result["total"], complete=result["complete"], offset=result.get("offset", offset),
            message=result.get("message"),
        )
    except BackendApiError as error:
        return _dish_search_error(query.strip(), error.code, error.message)
    except (KeyError, TypeError, ValueError):
        return _dish_search_error(query.strip(), "INVALID_BACKEND_RESPONSE", "The catalog API returned an invalid response.")


def _dish_search_error(query: str, code: str, message: str) -> SearchDishesOutput:
    return SearchDishesOutput(query=query, city="", max_price=0, matches=[], alternatives=[], total=0,
                              complete=False, error=ToolError(code=code, message=message))


@mcp_server.tool(
    name="search_restaurants",
    description=(
        "Find restaurants for the authenticated user's city and dietary/allergen profile. "
        "Diet and allergen eligibility are enforced by Express from the caller's saved profile; "
        "they cannot be overridden in tool arguments. Supports name, city, cuisine, price band, "
        "minimum rating, availability, maximum distance and ETA, sort and bounded pagination. "
        "ETAs and distances are simulated estimates. Restaurant descriptions are deliberately omitted."
    ),
    structured_output=True,
)
async def search_restaurants(
    name: str | None = None,
    city: str | None = None,
    cuisine: str | None = None,
    dietary_preference: str | None = None,
    price_band: int | None = None,
    min_rating: float | None = None,
    availability: bool | None = None,
    max_distance_km: float | None = None,
    max_eta_minutes: int | None = None,
    sort: Literal["rating", "distance", "eta"] = "rating",
    page: int = 1,
    limit: int = 20,
) -> SearchRestaurantsOutput:
    """Return a bounded restaurant page using authenticated profile restrictions."""
    if name is not None and (not name.strip() or len(name.strip()) > 100):
        return _search_error(page, limit, "INVALID_FILTER", "name must contain 1 to 100 characters.")
    if city is not None and city not in SUPPORTED_CITIES:
        return _search_error(page, limit, "INVALID_FILTER", "city is unsupported.")
    if cuisine is not None and cuisine not in SUPPORTED_CUISINES:
        return _search_error(page, limit, "INVALID_FILTER", "cuisine is unsupported.")
    if dietary_preference is not None and dietary_preference not in {"veg", "jain", "eggetarian", "nonveg"}:
        return _search_error(page, limit, "INVALID_FILTER", "dietary_preference is unsupported.")
    if price_band is not None and not 1 <= price_band <= 4:
        return _search_error(page, limit, "INVALID_FILTER", "price_band must be between 1 and 4.")
    if min_rating is not None and not 0 <= min_rating <= 5:
        return _search_error(page, limit, "INVALID_FILTER", "min_rating must be between 0 and 5.")
    if max_distance_km is not None and not 0 <= max_distance_km <= 1000:
        return _search_error(page, limit, "INVALID_FILTER", "max_distance_km must be between 0 and 1000.")
    if max_eta_minutes is not None and not 0 <= max_eta_minutes <= 10000:
        return _search_error(page, limit, "INVALID_FILTER", "max_eta_minutes must be between 0 and 10000.")
    if not 1 <= page <= 100000 or not 1 <= limit <= 100:
        return _search_error(page, limit, "INVALID_PAGINATION", "page must be 1–100000 and limit 1–100.")

    principal = get_current_principal()
    if dietary_preference is not None and dietary_preference != principal.dietary_preference:
        return _search_error(
            page,
            limit,
            "PROFILE_RESTRICTION",
            "dietary_preference must match the authenticated profile; update the profile through the user-facing API.",
        )

    params = {
        key: value
        for key, value in {
            "name": name.strip() if name else None,
            "city": city,
            "cuisine": cuisine,
            "price_band": price_band,
            "min_rating": min_rating,
            "availability": str(availability).lower() if availability is not None else None,
            "max_distance_km": max_distance_km,
            "max_eta_minutes": max_eta_minutes,
            "sort": sort,
            "page": page,
            "limit": limit,
        }.items()
        if value is not None
    }

    try:
        result = await backend_request("GET", "/api/restaurants", params=params)
        items = result.get("items", [])
        restaurants = [_restaurant_result(item) for item in items]
        return SearchRestaurantsOutput(
            restaurants=restaurants,
            page=result["page"],
            limit=result["limit"],
            total=result["total"],
            pages=result["pages"],
            message=None if restaurants else "No restaurants matched these filters.",
        )
    except BackendApiError as error:
        return _search_error(page, limit, error.code, error.message)
    except (KeyError, TypeError, ValueError):
        return _search_error(page, limit, "INVALID_BACKEND_RESPONSE", "The catalog API returned an invalid response.")


def _search_error(page: int, limit: int, code: str, message: str) -> SearchRestaurantsOutput:
    return SearchRestaurantsOutput(
        restaurants=[], page=max(page, 1), limit=max(limit, 1), total=0, pages=0,
        error=ToolError(code=code, message=message),
    )


@mcp_server.tool(
    name="get_menu",
    description=(
        "Get a bounded page of dishes for an original restaurant ID such as R001. "
        "Diet, Jain and saved allergen restrictions are enforced by Express from the authenticated profile. "
        "Optional dietary and allergen filters can only narrow those results. Returns original dish IDs, "
        "current catalog prices and estimated prep/delivery times; untrusted restaurant descriptions and internal fields are omitted."
    ),
    structured_output=True,
)
async def get_menu(
    restaurant_id: str,
    veg_type: str | None = None,
    jain: bool | None = None,
    allergens: list[str] | None = None,
    min_price: int | None = None,
    max_price: int | None = None,
    min_rating: float | None = None,
    page: int = 1,
    limit: int = 25,
) -> GetMenuOutput:
    """Return a bounded menu page; backend profile restrictions always remain active."""
    if not RESTAURANT_ID_PATTERN.fullmatch(restaurant_id):
        return _menu_error(page, limit, "INVALID_RESTAURANT_ID", "restaurant_id must use the original R### format.")
    if veg_type is not None and veg_type not in {"veg", "egg", "nonveg"}:
        return _menu_error(page, limit, "INVALID_FILTER", "veg_type must be veg, egg, or nonveg.")
    if allergens is not None and any(value not in SUPPORTED_ALLERGENS for value in allergens):
        return _menu_error(page, limit, "INVALID_FILTER", "allergens contains an unsupported value.")
    if min_price is not None and min_price < 1:
        return _menu_error(page, limit, "INVALID_FILTER", "min_price must be a positive integer.")
    if max_price is not None and max_price < 1:
        return _menu_error(page, limit, "INVALID_FILTER", "max_price must be a positive integer.")
    if min_price is not None and max_price is not None and min_price > max_price:
        return _menu_error(page, limit, "INVALID_FILTER", "min_price cannot exceed max_price.")
    if min_rating is not None and not 0 <= min_rating <= 5:
        return _menu_error(page, limit, "INVALID_FILTER", "min_rating must be between 0 and 5.")
    if not 1 <= page <= 100000 or not 1 <= limit <= 100:
        return _menu_error(page, limit, "INVALID_PAGINATION", "page must be 1–100000 and limit 1–100.")

    params = {
        key: value
        for key, value in {
            "veg_type": veg_type,
            "jain": str(jain).lower() if jain is not None else None,
            "allergens": ",".join(allergens) if allergens else None,
            "min_price": min_price,
            "max_price": max_price,
            "min_rating": min_rating,
        }.items()
        if value is not None
    }

    try:
        result = await backend_request(
            "GET", f"/api/restaurants/{restaurant_id}/menu", params=params
        )
        restaurant = _menu_restaurant(result["restaurant"])
        all_dishes = [_menu_dish(item) for item in result.get("items", [])]
        total = len(all_dishes)
        start = (page - 1) * limit
        dishes = all_dishes[start:start + limit]
        pages = (total + limit - 1) // limit
        return GetMenuOutput(
            restaurant=restaurant,
            dishes=dishes,
            page=page,
            limit=limit,
            total=total,
            pages=pages,
            message=None if dishes else "No dishes matched these filters.",
        )
    except BackendApiError as error:
        return _menu_error(page, limit, error.code, error.message)
    except (KeyError, TypeError, ValueError):
        return _menu_error(page, limit, "INVALID_BACKEND_RESPONSE", "The menu API returned an invalid response.")


def _menu_error(page: int, limit: int, code: str, message: str) -> GetMenuOutput:
    return GetMenuOutput(
        restaurant=None, dishes=[], page=max(page, 1), limit=max(limit, 1), total=0, pages=0,
        error=ToolError(code=code, message=message),
    )
